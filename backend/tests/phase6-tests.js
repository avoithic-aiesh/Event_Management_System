// Phase 6 checks: email outbox, password reset, session sign-out on password
// change, email preference, and the emails sent by reminders, registrations
// and approvals.
//
// Run from the backend folder (it reads backend/.env):
//   node tests\phase6-tests.js
// Starts its own API on port 5073 (jobs off, MAIL_TRANSPORT=log so reset links
// can be read from its console). Nothing is emailed for real.
process.env.MAIL_TRANSPORT = "json"; // this process builds messages but never sends them
const path = require("path");
const { spawn } = require("child_process");

const BACKEND = path.join(__dirname, "..");
const PORT = 5073;
const API = `http://localhost:${PORT}/api`;
const SUFFIX = Date.now().toString(36);
const PASSWORD = "Phase6-Test-Pass!";
const NEW_PASSWORD = "Phase6-New-Pass!";

const db = require(path.join(BACKEND, "config", "db"));
const mailer = require(path.join(BACKEND, "services", "mailer"));
const { sendDueEventReminders } = require(path.join(BACKEND, "services", "eventReminders"));
const { sendTaskReminders } = require(path.join(BACKEND, "services", "taskReminders"));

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const outbox = async (email, kind) =>
  (await db.query("SELECT * FROM email_outbox WHERE to_email = $1 AND ($2::text IS NULL OR kind = $2) ORDER BY created_at", [email, kind || null])).rows;
async function waitFor(fn, ms = 4000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const value = await fn();
    if (value) return value;
    await sleep(100);
  }
  return fn();
}

// ---- API server with captured console output -------------------------------------
let server = null;
let serverLog = "";
async function startServer() {
  serverLog = "";
  server = spawn(process.execPath, ["app.js"], {
    cwd: BACKEND,
    env: { ...process.env, PORT: String(PORT), JOBS_ENABLED: "false", MAIL_TRANSPORT: "log", NODE_ENV: "development" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => { serverLog += d.toString(); });
  server.stderr.on("data", (d) => { serverLog += d.toString(); });
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${API}/health`)).ok) return;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error("API did not start");
}
async function stopServer() {
  if (!server) return;
  const exited = new Promise((r) => server.once("exit", r));
  server.kill();
  await exited;
  server = null;
}
// Reset links printed by MAIL_TRANSPORT=log, newest last.
const resetTokens = () => [...serverLog.matchAll(/reset-password#token=([A-Za-z0-9_-]{43})/g)].map((m) => m[1]);

function eventBody(label, startsInHours, extra = {}) {
  const start = new Date(Date.now() + startsInHours * 3600000);
  return {
    title: `Phase6 ${label} ${SUFFIX}`,
    venue: `Phase6 Venue ${label} ${SUFFIX}`,
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + 3 * 3600000).toISOString(),
    capacity: 50,
    ...extra,
  };
}

async function main() {
  const emails = {
    owner: `p6-owner-${SUFFIX}@example.test`,
    admin: `p6-admin-${SUFFIX}@example.test`,
    emp: `p6-emp-${SUFFIX}@example.test`,
    member: `p6-member-${SUFFIX}@example.test`,
    quiet: `p6-quiet-${SUFFIX}@example.test`,
    suspended: `p6-suspended-${SUFFIX}@example.test`,
  };
  const orgIds = [];

  try {
    // This process sends queued mail through a fake transport: never touch real queued mail.
    const { rows: realPending } = await db.query("SELECT COUNT(*)::int AS n FROM email_outbox WHERE status = 'PENDING'");
    if (realPending[0].n > 0) throw new Error(`Refusing to run: ${realPending[0].n} real email(s) are waiting in the outbox.`);
    await startServer();

    const reg = await call("POST", "/auth/register-organization", {
      body: { organizationName: `Phase6 Org ${SUFFIX}`, fullName: "Phase6 Owner", email: emails.owner, password: PASSWORD },
    });
    const orgId = reg.data.organization.id;
    orgIds.push(orgId);
    await db.query("UPDATE organizations SET verification_status = 'VERIFIED' WHERE id = $1", [orgId]);
    const ownerToken = reg.data.token;
    await call("POST", "/users", { token: ownerToken, body: { fullName: "Phase6 Admin", email: emails.admin, password: PASSWORD, role: "ADMIN" } });
    const emp = (await call("POST", "/users", { token: ownerToken, body: { fullName: "Phase6 Emp", email: emails.emp, password: PASSWORD } })).data.user;
    for (const key of ["member", "quiet", "suspended"]) {
      await call("POST", "/auth/signup", { body: { fullName: `Phase6 ${key}`, email: emails[key], password: PASSWORD } });
    }
    const login = async (email, password = PASSWORD) => call("POST", "/auth/login", { body: { email, password } });
    const adminToken = (await login(emails.admin)).data.token;
    const memberSession1 = (await login(emails.member)).data.token;
    const memberSession2 = (await login(emails.member)).data.token;
    const quietToken = (await login(emails.quiet)).data.token;
    await db.query("UPDATE users SET status = 'SUSPENDED' WHERE email = $1", [emails.suspended]);
    check("setup", Boolean(orgId && adminToken && memberSession1 && quietToken));

    // ================= Forgot password =========================================
    const forgot = (email) => call("POST", "/auth/forgot-password", { body: { email } });
    check("malformed email -> 400", (await forgot("not-an-email")).status === 400);
    const unknown = await forgot(`p6-nobody-${SUFFIX}@example.test`);
    const known = await forgot(emails.member.toUpperCase());
    check("unknown and known emails get the identical answer",
      unknown.status === 200 && known.status === 200 && unknown.data.message === known.data.message, { unknown: unknown.data, known: known.data });
    check("no email queued for an unknown address", (await outbox(`p6-nobody-${SUFFIX}@example.test`)).length === 0);
    const resetRow = await waitFor(async () => (await outbox(emails.member, "PASSWORD_RESET")).find((r) => r.status === "SENT"));
    check("reset email queued and sent (mixed-case address matched)", Boolean(resetRow), await outbox(emails.member));
    check("reset email body blanked after sending (sensitive)", resetRow && resetRow.body_text === "" && resetRow.body_html === "", resetRow);
    const token1 = await waitFor(async () => resetTokens()[0]);
    check("reset link uses the URL fragment, not a query string", /reset-password#token=/.test(serverLog));
    const { rows: tokenRows } = await db.query(
      "SELECT t.token_hash FROM password_reset_tokens t JOIN users u ON u.id = t.user_id WHERE u.email = $1", [emails.member]);
    check("only a hash of the token is stored", tokenRows.length === 1 && tokenRows[0].token_hash.length === 64 && tokenRows[0].token_hash !== token1);
    await forgot(emails.suspended);
    await sleep(300);
    check("suspended account gets no reset email", (await outbox(emails.suspended)).length === 0);
    await forgot(emails.member);
    const token2 = await waitFor(async () => resetTokens()[1]);
    check("a second request issues a new link", Boolean(token2) && token2 !== token1);
    check("6th request from one address within 15 minutes -> 429", (await forgot(emails.member)).status === 429);

    // ================= Reset password ==========================================
    const reset = (token, newPassword = NEW_PASSWORD) => call("POST", "/auth/reset-password", { body: { token, newPassword } });
    check("older link stops working once a new one is issued", (await reset(token1)).status === 400);
    check("garbage token -> 400", (await reset("abc")).status === 400);
    check("weak new password -> 400", (await reset(token2, "short")).status === 400);
    const done = await reset(token2);
    check("valid link resets the password", done.status === 200, done.data);
    check("same link cannot be used twice", (await reset(token2, "Another-Pass-123")).status === 400);
    check("login with the new password works", (await login(emails.member, NEW_PASSWORD)).status === 200);
    check("old password no longer works", (await login(emails.member)).status === 401);
    const stale = await call("GET", "/auth/me", { token: memberSession1 });
    check("sessions from before the reset are signed out", stale.status === 401 && /password was changed/i.test(stale.data.message), stale);
    check("password-changed notice emailed after reset", Boolean(await waitFor(async () => (await outbox(emails.member, "PASSWORD_CHANGED")).length === 1)));

    // Expired link.
    await stopServer();
    await startServer(); // fresh per-IP limits
    await forgot(emails.quiet);
    const quietToken1 = await waitFor(async () => resetTokens()[0]);
    await db.query(
      "UPDATE password_reset_tokens SET expires_at = now() - interval '1 minute' FROM users u WHERE u.id = user_id AND u.email = $1", [emails.quiet]);
    check("expired link -> 400", (await reset(quietToken1)).status === 400);

    // Per-account limit: at most 3 links an hour (answer stays the same).
    await forgot(emails.quiet);
    await forgot(emails.quiet);
    const capped = await forgot(emails.quiet);
    await sleep(300);
    const quietLinks = (await db.query(
      "SELECT COUNT(*)::int AS n FROM password_reset_tokens t JOIN users u ON u.id = t.user_id WHERE u.email = $1", [emails.quiet])).rows[0].n;
    check("4th request in an hour sends no link but answers the same", capped.status === 200 && quietLinks === 3, { quietLinks, capped: capped.data });

    // ================= Change password (signed in) =============================
    const memberNow = (await login(emails.member, NEW_PASSWORD)).data.token;
    const otherDevice = (await login(emails.member, NEW_PASSWORD)).data.token;
    const changed = await call("PUT", "/auth/me/password", { token: memberNow, body: { currentPassword: NEW_PASSWORD, newPassword: PASSWORD } });
    check("change password returns a fresh session token", changed.status === 200 && typeof changed.data.token === "string", changed);
    check("the fresh token works", (await call("GET", "/auth/me", { token: changed.data.token })).status === 200);
    check("the token used for the change is signed out", (await call("GET", "/auth/me", { token: memberNow })).status === 401);
    check("other devices are signed out", (await call("GET", "/auth/me", { token: otherDevice })).status === 401);
    check("wrong current password still -> 400",
      (await call("PUT", "/auth/me/password", { token: changed.data.token, body: { currentPassword: "nope-nope", newPassword: "Whatever-123" } })).status === 400);
    check("password-changed notice emailed after change", Boolean(await waitFor(async () => (await outbox(emails.member, "PASSWORD_CHANGED")).length === 2)));
    const me = await call("GET", "/auth/me", { token: changed.data.token });
    check("session version is not exposed in API responses", me.data.user && !("tokenVersion" in me.data.user) && !("passwordHash" in me.data.user), me.data);
    const memberToken = changed.data.token;

    // ================= Email preference ========================================
    const off = await call("PATCH", "/auth/me", { token: quietToken, body: { emailNotifications: false } });
    check("turn email notifications off", off.status === 200 && off.data.user.emailNotifications === false, off.data);
    check("non-boolean preference -> 400", (await call("PATCH", "/auth/me", { token: quietToken, body: { emailNotifications: "no" } })).status === 400);
    check("default is on", me.data.user.emailNotifications === true);

    // ================= Registration confirmation ===============================
    const ev = (await call("POST", "/events", { token: adminToken, body: eventBody("Gala <b>&</b>", 23, { status: "PUBLISHED" }) })).data.event;
    await call("POST", `/events/${ev.id}/register`, { token: memberToken });
    await call("POST", `/events/${ev.id}/register`, { token: quietToken });
    const confirm = await waitFor(async () => (await outbox(emails.member, "REGISTRATION_CONFIRMED"))[0]);
    check("registration confirmation emailed", Boolean(confirm));
    check("event title is escaped in the HTML", confirm && confirm.body_html.includes("Gala &lt;b&gt;&amp;&lt;/b&gt;") && !confirm.body_html.includes("<b>&</b>"), confirm && confirm.body_html.slice(0, 200));
    check("no confirmation for someone who turned email off", (await outbox(emails.quiet, "REGISTRATION_CONFIRMED")).length === 0);

    // ================= Event reminders by channel ==============================
    const notes = async (email) =>
      (await db.query("SELECT n.message FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.email = $1", [email])).rows.map((r) => r.message);
    const defaultReminder = (await db.query("SELECT channel FROM event_reminders WHERE event_id = $1", [ev.id])).rows[0];
    check("default reminder now goes by email and in-app", defaultReminder && defaultReminder.channel === "Email + In-App", defaultReminder);
    await sendDueEventReminders();
    check("24h reminder emailed to the attendee who allows email", (await outbox(emails.member, "EVENT_REMINDER")).length === 1);
    check("no reminder email when email is off", (await outbox(emails.quiet, "EVENT_REMINDER")).length === 0);
    check("both still get the in-app reminder", (await notes(emails.member)).some((m) => m.includes("Event reminder")) && (await notes(emails.quiet)).some((m) => m.includes("Event reminder")));

    const addRem = async (title, channel) =>
      (await call("POST", `/events/${ev.id}/reminders`, { token: adminToken, body: { title, timing: "custom", timingLabel: "Custom", channel, messagePreview: "Bring your ticket" } })).data.reminder;
    const emailOnly = await addRem("Email only", "Email");
    const trig = await call("POST", `/events/${ev.id}/reminders/${emailOnly.id}/trigger`, { token: adminToken });
    check("email-only reminder: emailed to 1, counted 1", trig.status === 200 && trig.data.emailedCount === 1 && trig.data.sentCount === 1, trig.data);
    check("email-only reminder creates no in-app notification", !(await notes(emails.member)).some((m) => m.includes("Email only")));
    const inAppOnly = await addRem("In-app only", "In-App");
    const trig2 = await call("POST", `/events/${ev.id}/reminders/${inAppOnly.id}/trigger`, { token: adminToken });
    check("in-app-only reminder: no email, both notified", trig2.data.emailedCount === 0 && trig2.data.sentCount === 2, trig2.data);

    // ================= Task reminder email =====================================
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    await call("POST", `/events/${ev.id}/tasks`, { token: adminToken, body: { title: `Phase6 task ${SUFFIX}`, assignedTo: emp.id, dueDate: tomorrow } });
    await sendTaskReminders();
    const taskMail = (await outbox(emails.emp, "TASK_REMINDER"))[0];
    check("task due-date reminder emailed to the assignee", Boolean(taskMail) && /Due (today|tomorrow)/.test(taskMail.subject), taskMail && taskMail.subject);

    // ================= Approval email ==========================================
    await call("POST", "/social/posts", { token: adminToken, body: { title: `Phase6 post ${SUFFIX}`, caption: "c", platforms: ["facebook"], scheduledDate: "2031-01-01", scheduledTime: "10:00", status: "PENDING_APPROVAL" } });
    check("owner emailed when a post waits for approval", Boolean(await waitFor(async () => (await outbox(emails.owner, "POST_APPROVAL")).length === 1)));

    // ================= Outbox sending, retry and give-up =======================
    // The API server may still be sending some (its own claim); wait for those.
    await waitFor(async () => {
      await mailer.processOutbox();
      const { rows } = await db.query("SELECT COUNT(*)::int AS n FROM email_outbox WHERE status = 'PENDING' AND to_email LIKE $1", [`%${SUFFIX}%`]);
      return rows[0].n === 0;
    });
    const { rows: states } = await db.query(
      "SELECT status, COUNT(*)::int AS n FROM email_outbox WHERE to_email LIKE $1 GROUP BY status", [`%${SUFFIX}%`]);
    const byStatus = Object.fromEntries(states.map((r) => [r.status, r.n]));
    check("every queued test email was sent (none left pending or failed)", byStatus.SENT >= 8 && !byStatus.PENDING && !byStatus.FAILED, byStatus);
    const badTo = `broken address ${SUFFIX}`;
    await db.query(
      "INSERT INTO email_outbox (to_email, subject, body_text, body_html, kind, sensitive) VALUES ($1, 'x', 'secret', 'secret', 'TEST', true)", [badTo]);
    await mailer.processOutbox();
    let bad = (await outbox(badTo))[0];
    check("a failed send is retried later, not dropped", bad.status === "PENDING" && bad.attempts === 1 && bad.last_error && new Date(bad.send_after) > new Date(), bad);
    await db.query("UPDATE email_outbox SET attempts = 4, send_after = now() WHERE id = $1", [bad.id]);
    await mailer.processOutbox();
    bad = (await outbox(badTo))[0];
    check("after 5 attempts it is given up and its sensitive body blanked", bad.status === "FAILED" && bad.body_text === "" && bad.attempts === 5, bad);
  } finally {
    await stopServer();
    const { rows } = await db.query("SELECT id FROM users WHERE email = ANY($1)", [Object.values(emails)]);
    const ids = rows.map((r) => r.id);
    await db.query("DELETE FROM email_outbox WHERE to_email LIKE $1", [`%${SUFFIX}%`]);
    await db.query("DELETE FROM audit_log WHERE actor_id = ANY($1) OR target_id = ANY($2)", [ids, [...orgIds, ...ids]]);
    await db.query("DELETE FROM users WHERE id = ANY($1)", [ids]);
    await db.query("DELETE FROM organizations WHERE id = ANY($1)", [orgIds]);
    await db.end();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch(async (err) => {
  console.error(err);
  await stopServer();
  process.exitCode = 1;
});
