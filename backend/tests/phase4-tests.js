// Phase 4 checks: task comments, attachments, activity history and due-date reminders.
//
// Run from the backend folder (it reads backend/.env):
//   node tests\phase4-tests.js
// Starts its own API on port 5071 (background jobs off), creates throwaway data,
// and removes it at the end. The reminder job is run directly.
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

const BACKEND = path.join(__dirname, "..");
const PORT = 5071;
const API = `http://localhost:${PORT}/api`;
const SUFFIX = Date.now().toString(36);
const PASSWORD = "Phase4-Test-Pass!";

const db = require(path.join(BACKEND, "config", "db"));
const env = require(path.join(BACKEND, "config", "env"));
const TaskReminder = require(path.join(BACKEND, "models", "TaskReminder"));

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail !== undefined ? `  -> ${JSON.stringify(detail).slice(0, 300)}` : ""}`);
  }
}

async function call(method, route, { token, body } = {}) {
  const res = await fetch(`${API}${route}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

async function upload(token, taskId, bytes, name = "file.pdf") {
  const res = await fetch(`${API}/tasks/${taskId}/attachments`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(name) },
    body: bytes,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

const login = async (email) => (await call("POST", "/auth/login", { body: { email, password: PASSWORD } })).data.token;
const notes = async (token) => {
  const res = await call("GET", "/notifications", { token });
  return ((res.data && (res.data.notifications || res.data)) || []).map((n) => n.message);
};
const storagePath = async (attachmentId) => {
  const { rows } = await db.query("SELECT storage_key FROM task_attachments WHERE id = $1", [attachmentId]);
  return rows[0] ? path.join(env.STORAGE_DIR, rows[0].storage_key) : null;
};

async function waitForApi() {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${API}/health`)).ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("API did not start");
}

const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n", "ascii");

function eventBody(label, offsetDays) {
  const start = new Date(Date.now() + offsetDays * 86400000);
  return {
    title: `Phase4 ${label} ${SUFFIX}`,
    venue: `Phase4 Venue ${label} ${SUFFIX}`,
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + 3 * 3600000).toISOString(),
    capacity: 20,
  };
}

async function main() {
  const server = spawn(process.execPath, ["app.js"], {
    cwd: BACKEND,
    env: { ...process.env, PORT: String(PORT), JOBS_ENABLED: "false" },
    stdio: "ignore",
  });
  const emails = {
    owner: `p4-owner-${SUFFIX}@example.test`,
    admin: `p4-admin-${SUFFIX}@example.test`,
    emp1: `p4-emp1-${SUFFIX}@example.test`,
    emp2: `p4-emp2-${SUFFIX}@example.test`,
    other: `p4-other-${SUFFIX}@example.test`,
    member: `p4-member-${SUFFIX}@example.test`,
  };
  const orgIds = [];

  try {
    await waitForApi();

    const reg = await call("POST", "/auth/register-organization", {
      body: { organizationName: `Phase4 Org ${SUFFIX}`, fullName: "Phase4 Owner", email: emails.owner, password: PASSWORD },
    });
    orgIds.push(reg.data.organization.id);
    const ownerToken = reg.data.token;
    const other = await call("POST", "/auth/register-organization", {
      body: { organizationName: `Phase4 Other ${SUFFIX}`, fullName: "Phase4 Other", email: emails.other, password: PASSWORD },
    });
    orgIds.push(other.data.organization.id);
    const otherToken = other.data.token;

    await call("POST", "/users", { token: ownerToken, body: { fullName: "Phase4 Admin", email: emails.admin, password: PASSWORD, role: "ADMIN" } });
    const emp1 = (await call("POST", "/users", { token: ownerToken, body: { fullName: "Phase4 Emp One", email: emails.emp1, password: PASSWORD } })).data.user;
    const emp2 = (await call("POST", "/users", { token: ownerToken, body: { fullName: "Phase4 Emp Two", email: emails.emp2, password: PASSWORD } })).data.user;
    await call("POST", "/auth/signup", { body: { fullName: "Phase4 Member", email: emails.member, password: PASSWORD } });
    const adminToken = await login(emails.admin);
    const emp1Token = await login(emails.emp1);
    const emp2Token = await login(emails.emp2);
    const memberToken = await login(emails.member);

    const ev = (await call("POST", "/events", { token: adminToken, body: eventBody("Gala", 60) })).data.event;
    const task = (await call("POST", `/events/${ev.id}/tasks`, { token: adminToken, body: { title: "Write the press release", assignedTo: emp1.id } })).data.task;
    check("setup", Boolean(ev && task));

    // --- Who can see the thread ---------------------------------------------------------------
    const thread = (token) => call("GET", `/tasks/${task.id}/thread`, { token });
    check("assignee opens thread -> 200", (await thread(emp1Token)).status === 200);
    check("org admin opens thread -> 200", (await thread(ownerToken)).status === 200);
    check("other employee -> 404", (await thread(emp2Token)).status === 404);
    check("other organization's admin -> 404", (await thread(otherToken)).status === 404);
    check("attendee -> 403", (await thread(memberToken)).status === 403);
    check("no token -> 401", (await thread(null)).status === 401);
    check("bad task id -> 400", (await call("GET", "/tasks/nope/thread", { token: emp1Token })).status === 400);
    check("admin task list still admin-only (employee -> 403)", (await call("GET", "/tasks", { token: emp1Token })).status === 403);

    // --- Comments -----------------------------------------------------------------------------
    const comment = (token, body) => call("POST", `/tasks/${task.id}/comments`, { token, body: { body } });
    check("empty comment -> 400", (await comment(emp1Token, "   ")).status === 400);
    check("comment over 2000 chars -> 400", (await comment(emp1Token, "x".repeat(2001))).status === 400);
    const c1 = await comment(emp1Token, "  First draft is in the shared folder.  ");
    check("assignee comments -> 201 trimmed with author", c1.status === 201 && c1.data.comment.body === "First draft is in the shared folder." && c1.data.comment.authorName === "Phase4 Emp One", c1.data);
    check("creator (admin) notified of the comment", (await notes(adminToken)).some((m) => m.includes("commented on") && m.includes("shared folder")));
    const c2 = await comment(ownerToken, "Looks good, add a quote from the chief guest.");
    check("admin comments -> 201", c2.status === 201);
    check("assignee notified of admin comment", (await notes(emp1Token)).some((m) => m.includes("chief guest")));
    check("employee cannot delete admin's comment -> 403", (await call("DELETE", `/tasks/${task.id}/comments/${c2.data.comment.id}`, { token: emp1Token })).status === 403);
    check("comment id from another task -> 404", (await call("DELETE", `/tasks/${task.id}/comments/00000000-0000-4000-8000-000000000000`, { token: ownerToken })).status === 404);
    const c3 = await comment(emp1Token, "Typo, ignore this.");
    check("author deletes own comment -> 204", (await call("DELETE", `/tasks/${task.id}/comments/${c3.data.comment.id}`, { token: emp1Token })).status === 204);
    const c4 = await comment(emp1Token, "Off-topic note.");
    check("admin deletes an employee's comment -> 204", (await call("DELETE", `/tasks/${task.id}/comments/${c4.data.comment.id}`, { token: adminToken })).status === 204);
    check("thread lists the remaining 2 comments in order", (await thread(emp1Token)).data.comments.map((c) => c.id).join() === [c1.data.comment.id, c2.data.comment.id].join());

    // --- Attachments ---------------------------------------------------------------------------
    check("fake file -> 400", (await upload(emp1Token, task.id, Buffer.from("MZ executable"), "virus.pdf")).status === 400);
    check("over 5 MB -> 413", (await upload(emp1Token, task.id, Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]))).status === 413);
    check("other employee cannot upload -> 404", (await upload(emp2Token, task.id, PDF)).status === 404);
    const a1 = await upload(emp1Token, task.id, PDF, "Press release v1.pdf");
    check("assignee uploads -> 201", a1.status === 201 && a1.data.attachment.originalName === "Press release v1.pdf", a1.data);
    check("storage key not exposed", !JSON.stringify(a1.data).includes("task-attachments"), a1.data);
    const dl = await fetch(`${API}/tasks/${task.id}/attachments/${a1.data.attachment.id}/file`, { headers: { Authorization: `Bearer ${adminToken}` } });
    check("admin downloads same bytes as private attachment",
      dl.status === 200 && Buffer.from(await dl.arrayBuffer()).equals(PDF) && /attachment/.test(dl.headers.get("content-disposition") || ""), dl.status);
    check("other employee cannot download -> 404",
      (await fetch(`${API}/tasks/${task.id}/attachments/${a1.data.attachment.id}/file`, { headers: { Authorization: `Bearer ${emp2Token}` } })).status === 404);
    const a2 = await upload(ownerToken, task.id, PDF, "Brand guide.pdf");
    check("employee cannot remove admin's file -> 403", (await call("DELETE", `/tasks/${task.id}/attachments/${a2.data.attachment.id}`, { token: emp1Token })).status === 403);
    const a2Path = await storagePath(a2.data.attachment.id);
    check("admin removes a file -> 204 and file deleted from disk",
      (await call("DELETE", `/tasks/${task.id}/attachments/${a2.data.attachment.id}`, { token: adminToken })).status === 204 && !fs.existsSync(a2Path));
    for (let i = 0; i < 9; i++) await upload(emp1Token, task.id, PDF, `extra-${i}.pdf`);
    check("11th attachment -> 409 (limit 10)", (await upload(emp1Token, task.id, PDF, "too-many.pdf")).status === 409);

    // --- Activity history ----------------------------------------------------------------------------
    await call("PATCH", `/events/${ev.id}/tasks/${task.id}`, { token: adminToken, body: { title: "Write and send the press release", priority: "HIGH" } });
    await call("PATCH", `/my-tasks/${task.id}/status`, { token: emp1Token, body: { status: "IN_PROGRESS" } });
    await call("PATCH", `/my-tasks/${task.id}/status`, { token: emp1Token, body: { status: "UNDER_REVIEW" } });
    await call("POST", `/events/${ev.id}/tasks/${task.id}/review`, { token: ownerToken, body: { decision: "REQUEST_CHANGES", note: "Add the venue map link." } });
    await call("PATCH", `/my-tasks/${task.id}/status`, { token: emp1Token, body: { status: "UNDER_REVIEW" } });
    await call("POST", `/events/${ev.id}/tasks/${task.id}/review`, { token: ownerToken, body: { decision: "APPROVE" } });
    await call("PATCH", `/events/${ev.id}/tasks/${task.id}`, { token: adminToken, body: { assignedTo: emp2.id } });

    const activity = (await thread(ownerToken)).data.activity;
    const actions = activity.map((a) => a.action);
    check("history starts with CREATED", actions[0] === "CREATED" && activity[0].actorName === "Phase4 Admin", activity[0]);
    check("history records attachments added and removed", actions.includes("ATTACHMENT_ADDED") && actions.includes("ATTACHMENT_REMOVED"));
    const updated = activity.find((a) => a.action === "UPDATED");
    check("edit recorded with changed fields only", updated && updated.details.fields.sort().join() === "priority,title", updated);
    check("status moves recorded with from/to", activity.filter((a) => a.action === "STATUS_CHANGED").some((a) => a.details.from === "BACKLOG" && a.details.to === "IN_PROGRESS"));
    const changes = activity.find((a) => a.action === "CHANGES_REQUESTED");
    check("changes requested recorded with the note", changes && changes.details.note === "Add the venue map link.", changes);
    check("approval recorded", actions.includes("REVIEW_APPROVED"));
    const assigned = activity.find((a) => a.action === "ASSIGNED");
    check("reassignment recorded with names", assigned && assigned.details.from === "Phase4 Emp One" && assigned.details.to === "Phase4 Emp Two", assigned);
    check("history is in time order", activity.every((a, i) => i === 0 || new Date(a.createdAt) >= new Date(activity[i - 1].createdAt)));
    check("old assignee loses access after reassignment -> 404", (await thread(emp1Token)).status === 404);
    check("new assignee sees the full thread", (await thread(emp2Token)).data.comments.length === 2);

    // --- Cancelled events are read-only ---------------------------------------------------------------
    const ev2 = (await call("POST", "/events", { token: ownerToken, body: eventBody("Fair", 70) })).data.event;
    const t2 = (await call("POST", `/events/${ev2.id}/tasks`, { token: ownerToken, body: { title: "Arrange chairs", assignedTo: emp2.id } })).data.task;
    const t2File = await upload(emp2Token, t2.id, PDF, "layout.pdf");
    await call("PATCH", `/events/${ev2.id}`, { token: ownerToken, body: { status: "CANCELLED" } });
    check("cancelled event: thread still readable", (await call("GET", `/tasks/${t2.id}/thread`, { token: ownerToken })).status === 200);
    check("cancelled event: comment -> 409", (await call("POST", `/tasks/${t2.id}/comments`, { token: emp2Token, body: { body: "Hello?" } })).status === 409);
    check("cancelled event: upload -> 409", (await upload(emp2Token, t2.id, PDF)).status === 409);
    check("cancelled event: remove file -> 409", (await call("DELETE", `/tasks/${t2.id}/attachments/${t2File.data.attachment.id}`, { token: ownerToken })).status === 409);

    // --- Deleting removes files --------------------------------------------------------------------------
    const ev3 = (await call("POST", "/events", { token: ownerToken, body: { ...eventBody("Draft", 80), status: "DRAFT" } })).data.event;
    const t3 = (await call("POST", `/events/${ev3.id}/tasks`, { token: ownerToken, body: { title: "Temporary", assignedTo: emp1.id } })).data.task;
    const t4 = (await call("POST", `/events/${ev3.id}/tasks`, { token: ownerToken, body: { title: "Temporary two", assignedTo: emp1.id } })).data.task;
    const f3 = await upload(emp1Token, t3.id, PDF);
    const f4 = await upload(emp1Token, t4.id, PDF);
    const p3 = await storagePath(f3.data.attachment.id);
    const p4 = await storagePath(f4.data.attachment.id);
    check("deleting a task -> 204 and its files leave the disk",
      (await call("DELETE", `/events/${ev3.id}/tasks/${t3.id}`, { token: ownerToken })).status === 204 && !fs.existsSync(p3));
    check("deleting a draft event -> 204 and its tasks' files leave the disk",
      (await call("DELETE", `/events/${ev3.id}`, { token: ownerToken })).status === 204 && !fs.existsSync(p4));

    // --- Due-date reminders ----------------------------------------------------------------------------------
    const ev4 = (await call("POST", "/events", { token: ownerToken, body: eventBody("Reminders", 90) })).data.event;
    const mk = async (title, dueOffset, assignee = emp1.id) => {
      const t = (await call("POST", `/events/${ev4.id}/tasks`, { token: ownerToken, body: { title: `${title} ${SUFFIX}`, assignedTo: assignee } })).data.task;
      if (dueOffset !== null) await db.query("UPDATE event_tasks SET due_date = CURRENT_DATE + $2::int WHERE id = $1", [t.id, dueOffset]);
      return t;
    };
    const today = await mk("R-today", 0);
    await mk("R-tomorrow", 1);
    await mk("R-overdue", -3);
    await mk("R-ancient", -30);
    await mk("R-future", 5);
    const done = await mk("R-done", 0);
    await db.query("UPDATE event_tasks SET status = 'COMPLETED' WHERE id = $1", [done.id]);
    await mk("R-suspended", 0, emp2.id);
    await call("PATCH", `/users/${emp2.id}/status`, { token: ownerToken, body: { status: "SUSPENDED" } });

    await TaskReminder.sendDueReminders();
    const reminderNotes = (await notes(emp1Token)).filter((m) => m.includes(SUFFIX) && /^(Due|Overdue)/.test(m));
    check("due today reminded", reminderNotes.some((m) => m.startsWith("Due today") && m.includes("R-today")), reminderNotes);
    check("due tomorrow reminded", reminderNotes.some((m) => m.startsWith("Due tomorrow") && m.includes("R-tomorrow")), reminderNotes);
    check("recently overdue reminded", reminderNotes.some((m) => m.startsWith("Overdue") && m.includes("R-overdue")), reminderNotes);
    check("long-overdue, future and completed tasks not reminded",
      !reminderNotes.some((m) => /R-ancient|R-future|R-done/.test(m)), reminderNotes);
    const { rows: suspendedRows } = await db.query(
      "SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND message LIKE $2 AND message ~ '^(Due|Overdue)'", [emp2.id, `%R-suspended ${SUFFIX}%`]);
    check("suspended assignee not reminded", suspendedRows[0].n === 0);

    await TaskReminder.sendDueReminders();
    const afterSecondRun = (await notes(emp1Token)).filter((m) => m.includes(SUFFIX) && /^(Due|Overdue)/.test(m));
    check("running the job again sends nothing new", afterSecondRun.length === reminderNotes.length, [afterSecondRun.length, reminderNotes.length]);

    await db.query("UPDATE event_tasks SET due_date = CURRENT_DATE + 1 WHERE id = $1", [today.id]);
    await TaskReminder.sendDueReminders();
    const afterNewDate = (await notes(emp1Token)).filter((m) => m.includes(`R-today ${SUFFIX}`) && /^(Due|Overdue)/.test(m));
    check("a new due date earns a new reminder", afterNewDate.length === 2, afterNewDate);
  } finally {
    server.kill();
    const { rows } = await db.query("SELECT id FROM users WHERE email = ANY($1)", [Object.values(emails)]);
    await db.query("DELETE FROM email_outbox WHERE to_email = ANY($1)", [Object.values(emails)]);
    const ids = rows.map((r) => r.id);
    const { rows: keyRows } = await db.query(
      `SELECT a.storage_key FROM task_attachments a JOIN event_tasks t ON t.id = a.task_id
       JOIN events e ON e.id = t.event_id WHERE e.organization_id = ANY($1)`, [orgIds]);
    await db.query("DELETE FROM audit_log WHERE actor_id = ANY($1) OR target_id = ANY($2)", [ids, [...orgIds, ...ids]]);
    await db.query("DELETE FROM users WHERE id = ANY($1)", [ids]);
    await db.query("DELETE FROM organizations WHERE id = ANY($1)", [orgIds]);
    for (const { storage_key: key } of keyRows) fs.rmSync(path.join(env.STORAGE_DIR, key), { force: true });
    for (const orgId of orgIds) fs.rmSync(path.join(env.STORAGE_DIR, "task-attachments", orgId), { recursive: true, force: true });
    await db.end();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
