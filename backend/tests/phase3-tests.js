// Phase 3 checks: the employee task board and the admin review workflow.
//
// Run from the backend folder (it reads backend/.env):
//   node tests\phase3-tests.js
// Starts its own API on port 5070, creates throwaway data, and removes it at the end.
const path = require("path");
const { spawn } = require("child_process");

const BACKEND = path.join(__dirname, "..");
const PORT = 5070; // 5060 is on fetch's blocked-port list
const API = `http://localhost:${PORT}/api`;
const SUFFIX = Date.now().toString(36);
const PASSWORD = "Phase3-Test-Pass!";

const db = require(path.join(BACKEND, "config", "db"));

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

const login = async (email) => (await call("POST", "/auth/login", { body: { email, password: PASSWORD } })).data.token;
const notes = async (token) => {
  const res = await call("GET", "/notifications", { token });
  return ((res.data && (res.data.notifications || res.data)) || []).map((n) => n.message);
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

function eventBody(label, offsetDays) {
  const start = new Date(Date.now() + offsetDays * 86400000);
  return {
    title: `Phase3 ${label} ${SUFFIX}`,
    venue: `Phase3 Venue ${label} ${SUFFIX}`,
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + 3 * 3600000).toISOString(),
    capacity: 20,
  };
}

async function main() {
  const server = spawn(process.execPath, ["app.js"], { cwd: BACKEND, env: { ...process.env, PORT: String(PORT) }, stdio: "ignore" });
  const emails = {
    owner: `p3-owner-${SUFFIX}@example.test`,
    admin: `p3-admin-${SUFFIX}@example.test`,
    emp1: `p3-emp1-${SUFFIX}@example.test`,
    emp2: `p3-emp2-${SUFFIX}@example.test`,
    otherOwner: `p3-other-${SUFFIX}@example.test`,
    member: `p3-member-${SUFFIX}@example.test`,
  };
  const orgIds = [];

  try {
    await waitForApi();

    const reg = await call("POST", "/auth/register-organization", {
      body: { organizationName: `Phase3 Org ${SUFFIX}`, fullName: "Phase3 Owner", email: emails.owner, password: PASSWORD },
    });
    orgIds.push(reg.data.organization.id);
    const ownerToken = reg.data.token;
    const other = await call("POST", "/auth/register-organization", {
      body: { organizationName: `Phase3 Other ${SUFFIX}`, fullName: "Phase3 Other", email: emails.otherOwner, password: PASSWORD },
    });
    orgIds.push(other.data.organization.id);
    const otherToken = other.data.token;

    const addAdmin = await call("POST", "/users", { token: ownerToken, body: { fullName: "Phase3 Admin", email: emails.admin, password: PASSWORD, role: "ADMIN" } });
    const emp1 = (await call("POST", "/users", { token: ownerToken, body: { fullName: "Phase3 Emp One", email: emails.emp1, password: PASSWORD } })).data.user;
    const emp2 = (await call("POST", "/users", { token: ownerToken, body: { fullName: "Phase3 Emp Two", email: emails.emp2, password: PASSWORD } })).data.user;
    await call("POST", "/auth/signup", { body: { fullName: "Phase3 Member", email: emails.member, password: PASSWORD } });
    const adminToken = await login(emails.admin);
    const emp1Token = await login(emails.emp1);
    const emp2Token = await login(emails.emp2);
    const memberToken = await login(emails.member);
    check("setup: staff created", addAdmin.status === 201 && Boolean(emp1 && emp2 && emp1Token && emp2Token));

    const ev = (await call("POST", "/events", { token: adminToken, body: eventBody("Gala", 60) })).data.event;
    const ev2 = (await call("POST", "/events", { token: ownerToken, body: eventBody("Fair", 70) })).data.event;

    // Admin creates the tickets; emp1 is notified.
    const mk = (eventId, body, token = adminToken) => call("POST", `/events/${eventId}/tasks`, { token, body });
    const t1 = (await mk(ev.id, { title: "Design the poster", priority: "HIGH", assignedTo: emp1.id, dueDate: "2020-01-01" })).data.task;
    const t2 = (await mk(ev.id, { title: "Book the stage", assignedTo: emp1.id })).data.task;
    const t3 = (await mk(ev2.id, { title: "Print tickets", assignedTo: emp2.id }, ownerToken)).data.task;
    check("tickets created", Boolean(t1 && t2 && t3));
    check("assignee notified on creation", (await notes(emp1Token)).some((m) => m.includes("Design the poster")));

    // --- Access -------------------------------------------------------------------
    check("no token -> 401", (await call("GET", "/my-tasks")).status === 401);
    check("attendee -> 403", (await call("GET", "/my-tasks", { token: memberToken })).status === 403);

    const board1 = await call("GET", "/my-tasks", { token: emp1Token });
    check("employee sees only own tasks", board1.status === 200 && board1.data.tasks.length === 2 && board1.data.tasks.every((t) => t.assignedTo === emp1.id), board1.data);
    check("board includes event title and creator", board1.data.tasks[0].eventTitle && board1.data.tasks[0].creatorName === "Phase3 Admin", board1.data.tasks[0]);
    check("overdue task flagged and sorted first", board1.data.tasks[0].id === t1.id && board1.data.tasks[0].isOverdue === true, board1.data.tasks.map((t) => t.title));
    check("filter by event", (await call("GET", `/my-tasks?eventId=${ev2.id}`, { token: emp1Token })).data.tasks.length === 0);
    check("bad eventId -> 400", (await call("GET", "/my-tasks?eventId=nope", { token: emp1Token })).status === 400);
    check("detail of own task -> 200", (await call("GET", `/my-tasks/${t1.id}`, { token: emp1Token })).status === 200);
    check("someone else's task -> 404", (await call("GET", `/my-tasks/${t3.id}`, { token: emp1Token })).status === 404);
    check("moving someone else's task -> 404", (await call("PATCH", `/my-tasks/${t3.id}/status`, { token: emp1Token, body: { status: "IN_PROGRESS" } })).status === 404);
    check("employee cannot use admin task routes -> 403", (await call("PATCH", `/events/${ev.id}/tasks/${t1.id}`, { token: emp1Token, body: { status: "COMPLETED" } })).status === 403);

    // --- Workflow rules ------------------------------------------------------------------
    const move = (id, status, token = emp1Token) => call("PATCH", `/my-tasks/${id}/status`, { token, body: { status } });
    check("bad status -> 400", (await move(t1.id, "DONE")).status === 400);
    check("BACKLOG -> UNDER_REVIEW skipped -> 409", (await move(t1.id, "UNDER_REVIEW")).status === 409);
    const selfComplete = await move(t1.id, "COMPLETED");
    check("employee cannot mark done -> 409 with guidance", selfComplete.status === 409 && /review/.test(selfComplete.data.message), selfComplete.data);
    const start = await move(t1.id, "IN_PROGRESS");
    check("start work -> IN_PROGRESS", start.status === 200 && start.data.task.status === "IN_PROGRESS", start);
    check("same status again is a no-op -> 200", (await move(t1.id, "IN_PROGRESS")).status === 200);
    check("move back to BACKLOG -> 200", (await move(t1.id, "BACKLOG")).data.task.status === "BACKLOG");
    await move(t1.id, "IN_PROGRESS");
    const submit = await move(t1.id, "UNDER_REVIEW");
    check("submit for review -> UNDER_REVIEW", submit.status === 200 && submit.data.task.status === "UNDER_REVIEW", submit);
    check("creator (admin) notified of submission", (await notes(adminToken)).some((m) => m.includes('submitted "Design the poster" for review')));
    check("withdraw submission -> IN_PROGRESS", (await move(t1.id, "IN_PROGRESS")).data.task.status === "IN_PROGRESS");
    await move(t1.id, "UNDER_REVIEW");

    // Stale move: someone else changed the task in between.
    await db.query("UPDATE event_tasks SET status = 'BACKLOG' WHERE id = $1", [t2.id]);
    const found = await call("GET", `/my-tasks/${t2.id}`, { token: emp1Token });
    await db.query("UPDATE event_tasks SET status = 'IN_PROGRESS' WHERE id = $1", [t2.id]);
    const stale = await move(t2.id, "UNDER_REVIEW");
    check("task state is re-read, so a valid move from the new state works", found.data.task.status === "BACKLOG" && stale.status === 200, stale);

    // --- Review -----------------------------------------------------------------------------
    const review = (taskId, body, token = adminToken, eventId = ev.id) => call("POST", `/events/${eventId}/tasks/${taskId}/review`, { token, body });
    check("bad decision -> 400", (await review(t1.id, { decision: "MAYBE" })).status === 400);
    check("request changes without note -> 400", (await review(t1.id, { decision: "REQUEST_CHANGES" })).status === 400);
    check("employee cannot review -> 403", (await review(t1.id, { decision: "APPROVE" }, emp1Token)).status === 403);
    check("other organization cannot review -> 403", (await review(t1.id, { decision: "APPROVE" }, otherToken)).status === 403);
    const changes = await review(t1.id, { decision: "REQUEST_CHANGES", note: "Use the new logo and a larger date." });
    check("request changes -> back to IN_PROGRESS with note",
      changes.status === 200 && changes.data.task.status === "IN_PROGRESS" && changes.data.task.reviewNote === "Use the new logo and a larger date.", changes.data);
    check("assignee told what to change", (await notes(emp1Token)).some((m) => m.includes("Changes requested") && m.includes("new logo")));
    check("review of a task not waiting for review -> 409", (await review(t1.id, { decision: "APPROVE" })).status === 409);
    const boardFeedback = (await call("GET", `/my-tasks/${t1.id}`, { token: emp1Token })).data.task;
    check("assignee sees the feedback on the ticket", boardFeedback.reviewNote === "Use the new logo and a larger date." && Boolean(boardFeedback.reviewedAt), boardFeedback);

    await move(t1.id, "UNDER_REVIEW");
    const approve = await review(t1.id, { decision: "APPROVE" }, ownerToken);
    check("owner approves -> COMPLETED with completedAt", approve.status === 200 && approve.data.task.status === "COMPLETED" && Boolean(approve.data.task.completedAt), approve.data);
    check("assignee told it was approved", (await notes(emp1Token)).some((m) => m.includes("approved")));
    check("done tasks cannot be reopened by the assignee -> 409", (await move(t1.id, "IN_PROGRESS")).status === 409);
    check("approved task no longer overdue", (await call("GET", `/my-tasks/${t1.id}`, { token: emp1Token })).data.task.isOverdue === false);

    // --- Reassignment ----------------------------------------------------------------------------
    const reassign = await call("PATCH", `/events/${ev.id}/tasks/${t2.id}`, { token: adminToken, body: { assignedTo: emp2.id } });
    check("admin reassigns -> 200", reassign.status === 200 && reassign.data.task.assignedTo === emp2.id, reassign.data);
    check("new assignee notified", (await notes(emp2Token)).some((m) => m.includes("Book the stage")));
    check("old assignee loses the task", (await call("GET", `/my-tasks/${t2.id}`, { token: emp1Token })).status === 404);

    // When the creator can no longer review, the owner is asked instead.
    await call("PATCH", `/users/${addAdmin.data.user.id}/status`, { token: ownerToken, body: { status: "SUSPENDED" } });
    await move(t2.id, "IN_PROGRESS", emp2Token);
    const back = await move(t2.id, "UNDER_REVIEW", emp2Token);
    check("submit after creator suspended -> 200", back.status === 200, back);
    check("owner notified instead of the suspended creator", (await notes(ownerToken)).some((m) => m.includes('submitted "Book the stage"')));

    // --- Cancelled events ----------------------------------------------------------------------------
    await call("PATCH", `/events/${ev2.id}`, { token: ownerToken, body: { status: "CANCELLED" } });
    check("cancelled event's tasks leave the board", (await call("GET", "/my-tasks", { token: emp2Token })).data.tasks.every((t) => t.eventId !== ev2.id));
    check("cancelled event's task cannot move -> 409", (await move(t3.id, "IN_PROGRESS", emp2Token)).status === 409);

    // --- Admins have a board too ------------------------------------------------------------------------
    const own = (await mk(ev.id, { title: "Owner's own job", assignedTo: reg.data.user.id }, ownerToken)).data.task;
    const ownerBoard = await call("GET", "/my-tasks", { token: ownerToken });
    check("admin sees tasks assigned to them", ownerBoard.data.tasks.some((t) => t.id === own.id), ownerBoard.data);
    check("self-assignment does not notify yourself", !(await notes(ownerToken)).some((m) => m.includes("Owner's own job")));
  } finally {
    server.kill();
    const { rows } = await db.query("SELECT id FROM users WHERE email = ANY($1)", [Object.values(emails)]);
    await db.query("DELETE FROM email_outbox WHERE to_email = ANY($1)", [Object.values(emails)]);
    const ids = rows.map((r) => r.id);
    await db.query("DELETE FROM audit_log WHERE actor_id = ANY($1) OR target_id = ANY($2)", [ids, [...orgIds, ...ids]]);
    await db.query("DELETE FROM users WHERE id = ANY($1)", [ids]);
    await db.query("DELETE FROM organizations WHERE id = ANY($1)", [orgIds]);
    await db.end();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
