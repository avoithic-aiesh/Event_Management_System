// Phase 5 checks: automatic post publishing, automatic event reminders,
// organizer time zone, profile phone and photo.
//
// Run from the backend folder (it reads backend/.env):
//   node tests\phase5-tests.js
// Starts its own API on port 5072 (background jobs off), creates throwaway data,
// and removes it at the end. The jobs are run directly, with Meta stubbed out.
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

const BACKEND = path.join(__dirname, "..");
const PORT = 5072;
const API = `http://localhost:${PORT}/api`;
const SUFFIX = Date.now().toString(36);
const PASSWORD = "Phase5-Test-Pass!";

const db = require(path.join(BACKEND, "config", "db"));
const env = require(path.join(BACKEND, "config", "env"));
const metaGraph = require(path.join(BACKEND, "services", "metaGraph"));
const { publishDuePosts } = require(path.join(BACKEND, "services", "socialPublisher"));
const { sendDueEventReminders } = require(path.join(BACKEND, "services", "eventReminders"));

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

async function call(method, route, { token, body, raw, headers } = {}) {
  const res = await fetch(route.startsWith("http") ? route : `${API}${route}`, {
    method,
    headers: {
      ...(raw ? { "Content-Type": "application/octet-stream" } : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers || {}),
    },
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
  });
  const type = res.headers.get("content-type") || "";
  const buf = Buffer.from(await res.arrayBuffer());
  let data = buf;
  if (type.includes("json")) {
    try { data = JSON.parse(buf.toString("utf8")); } catch { data = buf.toString("utf8"); }
  }
  return { status: res.status, data, type };
}

const login = async (email) => (await call("POST", "/auth/login", { body: { email, password: PASSWORD } })).data.token;
const notesFor = async (userId) =>
  (await db.query("SELECT message FROM notifications WHERE user_id = $1 ORDER BY created_at", [userId])).rows.map((r) => r.message);
const post = async (id) => (await db.query("SELECT * FROM social_posts WHERE id = $1", [id])).rows[0];

async function waitForApi() {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${API}/health`)).ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("API did not start");
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

function eventBody(label, startsInHours, extra = {}) {
  const start = new Date(Date.now() + startsInHours * 3600000);
  return {
    title: `Phase5 ${label} ${SUFFIX}`,
    venue: `Phase5 Venue ${label} ${SUFFIX}`,
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + 3 * 3600000).toISOString(),
    capacity: 50,
    ...extra,
  };
}

// Replaces the Meta call for the duration of fn; returns the platforms it was called for.
async function withMeta(impl, fn) {
  const original = metaGraph.publishToMetaPlatform;
  const calls = [];
  metaGraph.publishToMetaPlatform = async (args) => {
    calls.push(args.post.id);
    return impl(args);
  };
  try {
    await fn();
  } finally {
    metaGraph.publishToMetaPlatform = original;
  }
  return calls;
}

async function main() {
  const server = spawn(process.execPath, ["app.js"], {
    cwd: BACKEND,
    env: { ...process.env, PORT: String(PORT), JOBS_ENABLED: "false" },
    stdio: "ignore",
  });
  const emails = {
    owner: `p5-owner-${SUFFIX}@example.test`,
    admin: `p5-admin-${SUFFIX}@example.test`,
    emp: `p5-emp-${SUFFIX}@example.test`,
    att1: `p5-att1-${SUFFIX}@example.test`,
    att2: `p5-att2-${SUFFIX}@example.test`,
    guestOk: `p5-guestok-${SUFFIX}@example.test`,
    guestPending: `p5-guestpending-${SUFFIX}@example.test`,
    guestVip: `p5-guestvip-${SUFFIX}@example.test`,
  };
  const orgIds = [];

  try {
    // The publishing job is run with Meta stubbed: never let it touch real posts.
    const { rows: realDue } = await db.query(
      `SELECT COUNT(*)::int AS n FROM social_posts
       WHERE status = 'SCHEDULED' AND approved_by IS NOT NULL AND scheduled_at <= now() + interval '1 hour'`
    );
    if (realDue[0].n > 0) {
      throw new Error(`Refusing to run: ${realDue[0].n} real scheduled post(s) are due soon and would be marked published by the stub.`);
    }
    await waitForApi();

    const reg = await call("POST", "/auth/register-organization", {
      body: { organizationName: `Phase5 Org ${SUFFIX}`, fullName: "Phase5 Owner", email: emails.owner, password: PASSWORD },
    });
    const orgId = reg.data.organization.id;
    orgIds.push(orgId);
    await db.query("UPDATE organizations SET verification_status = 'VERIFIED' WHERE id = $1", [orgId]);
    const ownerToken = reg.data.token;
    const ownerId = reg.data.user.id;

    const admin = (await call("POST", "/users", { token: ownerToken, body: { fullName: "Phase5 Admin", email: emails.admin, password: PASSWORD, role: "ADMIN" } })).data.user;
    const emp = (await call("POST", "/users", { token: ownerToken, body: { fullName: "Phase5 Emp", email: emails.emp, password: PASSWORD } })).data.user;
    const adminToken = await login(emails.admin);
    const empToken = await login(emails.emp);
    const people = {};
    for (const key of ["att1", "att2", "guestOk", "guestPending", "guestVip"]) {
      await call("POST", "/auth/signup", { body: { fullName: `Phase5 ${key}`, email: emails[key], password: PASSWORD } });
      people[key] = { token: await login(emails[key]) };
      people[key].id = (await call("GET", "/auth/me", { token: people[key].token })).data.user.id;
    }
    check("setup", Boolean(orgId && admin && emp && people.guestVip.id));

    // ================= Time zone for post scheduling =================================
    const created = await call("POST", "/social/posts", {
      token: ownerToken,
      body: { title: `TZ ${SUFFIX}`, caption: "Hello", platforms: ["facebook"], scheduledDate: "2030-12-31", scheduledTime: "18:30", status: "SCHEDULED" },
    });
    check("owner schedules a post -> 201", created.status === 201, created.data);
    const tzRow = await post(created.data.post.id);
    check("18:30 Asia/Kathmandu is stored as 12:45 UTC", new Date(tzRow.scheduled_at).toISOString() === "2030-12-31T12:45:00.000Z", tzRow.scheduled_at);
    check("API shows the picked date and time back", created.data.post.scheduledDate === "2030-12-31" && created.data.post.scheduledTime === "18:30", created.data.post);
    const badDate = await call("POST", "/social/posts", {
      token: ownerToken,
      body: { title: "Bad", caption: "x", platforms: ["facebook"], scheduledDate: "2030-02-30", scheduledTime: "10:00" },
    });
    check("impossible date -> 400 (was a 500)", badDate.status === 400, badDate);
    const resched = await call("PATCH", `/social/posts/${created.data.post.id}`, { token: ownerToken, body: { scheduledDate: "2031-01-01", scheduledTime: "07:05" } });
    check("rescheduling also uses the organization clock",
      resched.data.post.scheduledTime === "07:05" &&
      new Date((await post(created.data.post.id)).scheduled_at).toISOString() === "2031-01-01T01:20:00.000Z", resched.data);

    // ================= Automatic publishing =========================================
    const mk = async (title, status, token = ownerToken) =>
      (await call("POST", "/social/posts", { token, body: { title: `${title} ${SUFFIX}`, caption: "c", platforms: ["facebook"], scheduledDate: "2030-01-01", scheduledTime: "10:00", status } })).data.post;
    const due = await mk("Due", "SCHEDULED");
    const dueFail = await mk("DueFail", "SCHEDULED");
    const pendingDue = await mk("PendingDue", "PENDING_APPROVAL", adminToken);
    const future = await mk("Future", "SCHEDULED");
    const missed = await mk("Missed", "SCHEDULED");
    const stuck = await mk("Stuck", "SCHEDULED");
    await db.query("UPDATE social_posts SET scheduled_at = now() - interval '2 minutes' WHERE id = ANY($1)", [[due.id, dueFail.id, pendingDue.id]]);
    await db.query("UPDATE social_posts SET scheduled_at = now() + interval '1 day' WHERE id = $1", [future.id]);
    await db.query("UPDATE social_posts SET scheduled_at = now() - interval '2 days' WHERE id = $1", [missed.id]);
    await db.query("UPDATE social_posts SET scheduled_at = now() - interval '1 hour', publish_claimed_at = now() - interval '20 minutes' WHERE id = $1", [stuck.id]);
    // The other test posts (TZ) are in the future; make sure no stray due posts of ours interfere.
    let result;
    const calls = await withMeta(
      async ({ post: p }) => (p.id === dueFail.id ? { ok: false, error: "Page token invalid" } : { ok: true, externalPostId: `fb_${p.id.slice(0, 6)}` }),
      async () => { result = await publishDuePosts(); }
    );
    const ours = (id) => calls.filter((c) => c === id).length;
    check("due approved post was sent to Meta once", ours(due.id) === 1, calls);
    check("unapproved, future, missed and stuck posts were not sent", [pendingDue, future, missed, stuck].every((p) => ours(p.id) === 0), calls);
    const dueRow = await post(due.id);
    check("due post -> PUBLISHED with external id and no claim",
      dueRow.status === "PUBLISHED" && dueRow.external_post_ids.facebook && dueRow.publish_claimed_at === null && dueRow.published_at, dueRow);
    const failRow = await post(dueFail.id);
    check("Meta failure -> FAILED with the reason", failRow.status === "FAILED" && /Page token invalid/.test(failRow.error_reason), failRow);
    check("pending-approval post untouched", (await post(pendingDue.id)).status === "PENDING_APPROVAL");
    check("future post untouched", (await post(future.id)).status === "SCHEDULED");
    const missedRow = await post(missed.id);
    check("post 2 days late -> FAILED 'Missed', not published", missedRow.status === "FAILED" && /Missed/.test(missedRow.error_reason), missedRow);
    const stuckRow = await post(stuck.id);
    check("interrupted publish -> FAILED 'interrupted', not retried", stuckRow.status === "FAILED" && /interrupted/.test(stuckRow.error_reason) && !stuckRow.publish_claimed_at, stuckRow);
    check("job reports counts", result && result.published >= 1 && result.failed >= 3, result);
    const ownerNotes = await notesFor(ownerId);
    check("owner told about the publish", ownerNotes.some((m) => m.includes(`"Due ${SUFFIX}" was published`)), ownerNotes);
    check("owner told about the failure", ownerNotes.some((m) => m.includes(`"DueFail ${SUFFIX}" failed to publish`)), ownerNotes);
    check("owner told about the missed post", ownerNotes.some((m) => m.includes(`"Missed ${SUFFIX}" was not published`)), ownerNotes);

    // Running again publishes nothing new.
    const again = await withMeta(async () => ({ ok: true, externalPostId: "x" }), async () => { await publishDuePosts(); });
    check("second run sends nothing of ours", again.filter((id) => [due.id, dueFail.id, missed.id, stuck.id].includes(id)).length === 0, again);

    // Two runs at the same time publish a post only once.
    const race = await mk("Race", "SCHEDULED");
    await db.query("UPDATE social_posts SET scheduled_at = now() - interval '1 minute' WHERE id = $1", [race.id]);
    const raceCalls = await withMeta(
      async () => { await new Promise((r) => setTimeout(r, 300)); return { ok: true, externalPostId: "race" }; },
      async () => { await Promise.all([publishDuePosts(), publishDuePosts(), publishDuePosts()]); }
    );
    check("three parallel runs publish the post once", raceCalls.filter((id) => id === race.id).length === 1, raceCalls);

    // Manual publish respects a claim, and clears it afterwards.
    const manual = await mk("Manual", "SCHEDULED");
    await db.query("UPDATE social_posts SET publish_claimed_at = now() WHERE id = $1", [manual.id]);
    const busy = await call("POST", `/social/posts/${manual.id}/publish`, { token: ownerToken });
    check("publish while the job holds it -> 409", busy.status === 409, busy);
    await db.query("UPDATE social_posts SET publish_claimed_at = NULL WHERE id = $1", [manual.id]);
    const manualRes = await call("POST", `/social/posts/${manual.id}/publish`, { token: ownerToken });
    const manualRow = await post(manual.id);
    check("manual publish with no connected page -> 422 FAILED, claim cleared",
      manualRes.status === 422 && manualRow.status === "FAILED" && manualRow.publish_claimed_at === null, { s: manualRes.status, manualRow });
    const unapproved = await mk("Unapproved", "DRAFT", adminToken);
    check("admin cannot publish an unapproved post -> 403", (await call("POST", `/social/posts/${unapproved.id}/publish`, { token: adminToken })).status === 403);

    // A failed post rescheduled by the owner can be picked up again.
    await call("PATCH", `/social/posts/${dueFail.id}`, { token: ownerToken, body: { status: "SCHEDULED" } });
    await db.query("UPDATE social_posts SET scheduled_at = now() - interval '1 minute' WHERE id = $1", [dueFail.id]);
    const retry = await withMeta(async () => ({ ok: true, externalPostId: "retry" }), async () => { await publishDuePosts(); });
    check("rescheduled failed post is published on the next run", retry.includes(dueFail.id) && (await post(dueFail.id)).status === "PUBLISHED", retry);

    // ================= Event reminders ===============================================
    const draft = (await call("POST", "/events", { token: adminToken, body: eventBody("Draft", 23, { status: "DRAFT" }) })).data.event;
    const countReminders = async (eventId) => (await db.query("SELECT COUNT(*)::int AS n FROM event_reminders WHERE event_id = $1", [eventId])).rows[0].n;
    check("draft event gets no default reminder", (await countReminders(draft.id)) === 0);
    const pub = await call("PATCH", `/events/${draft.id}`, { token: adminToken, body: { status: "PUBLISHED" } });
    check("publishing it -> 200", pub.status === 200, pub.data);
    const defaults = (await db.query("SELECT * FROM event_reminders WHERE event_id = $1", [draft.id])).rows;
    check("publishing adds one default 24h reminder for confirmed attendees",
      defaults.length === 1 && defaults[0].timing === "24h_before" && defaults[0].audience === "All Confirmed", defaults);
    await call("PATCH", `/events/${draft.id}`, { token: adminToken, body: { status: "CANCELLED" } });
    await call("PATCH", `/events/${draft.id}`, { token: adminToken, body: { status: "PUBLISHED" } });
    check("republishing does not add a second default", (await countReminders(draft.id)) === 1);

    const ev = (await call("POST", "/events", { token: adminToken, body: eventBody("Gala", 23, { status: "PUBLISHED" }) })).data.event;
    check("event created as published gets the default reminder", (await countReminders(ev.id)) === 1);
    for (const key of ["att1", "att2"]) {
      const r = await call("POST", `/events/${ev.id}/register`, { token: people[key].token });
      check(`${key} registers`, r.status === 201, r.data);
    }
    // Guests, matched to accounts by email (one in mixed case).
    await db.query(
      `INSERT INTO event_guests (event_id, full_name, email, category, rsvp_status) VALUES
        ($1, 'Guest OK', $2, 'Participant', 'CONFIRMED'),
        ($1, 'Guest Pending', $3, 'Participant', 'PENDING'),
        ($1, 'Guest VIP', $4, 'VIP Guest', 'INVITED'),
        ($1, 'Guest No Account', $5, 'VIP Guest', 'CONFIRMED')`,
      [ev.id, emails.guestOk.toUpperCase(), emails.guestPending, emails.guestVip, `p5-nobody-${SUFFIX}@example.test`]
    );
    // att2 gets suspended: suspended accounts are never notified.
    await db.query("UPDATE users SET status = 'SUSPENDED' WHERE id = $1", [people.att2.id]);

    const addRem = (body) => call("POST", `/events/${ev.id}/reminders`, { token: adminToken, body: { messagePreview: "See you", ...body } });
    const r72 = (await addRem({ title: "Pending nudge", timing: "72h_before", timingLabel: "72 hours before event", audience: "Pending RSVPs" })).data.reminder;
    const r2 = (await addRem({ title: "Two hours", timing: "2h_before", timingLabel: "2 hours before start" })).data.reminder;
    const rCustom = (await addRem({ title: "Custom", timing: "custom", timingLabel: "Custom" })).data.reminder;
    const rOff = (await addRem({ title: "Disabled", timing: "24h_before", timingLabel: "24h", audience: "VIP Guests" })).data.reminder;
    await call("PATCH", `/events/${ev.id}/reminders/${rOff.id}/toggle`, { token: adminToken });
    const badTiming = await addRem({ title: "Bad", timing: "every_day" });
    check("unknown timing -> 400", badTiming.status === 400, badTiming.data);

    const cancelledEv = (await call("POST", "/events", { token: adminToken, body: eventBody("Cancelled", 20, { status: "PUBLISHED" }) })).data.event;
    await call("POST", `/events/${cancelledEv.id}/register`, { token: people.att1.token });
    await call("PATCH", `/events/${cancelledEv.id}`, { token: adminToken, body: { status: "CANCELLED" } });

    // Reminder notifications only ("<event> — <reminder>: <message>"), not registration or status notices.
    const ourMessages = async (key) => (await notesFor(people[key].id)).filter((m) => (m.includes(`Phase5 Gala ${SUFFIX}`) || m.includes(`Phase5 Cancelled ${SUFFIX}`)) && m.includes(" — "));
    await sendDueEventReminders();
    const att1Msgs = await ourMessages("att1");
    check("registered attendee gets the 24h reminder once", att1Msgs.filter((m) => m.includes("Event reminder")).length === 1, att1Msgs);
    check("confirmed guest (email case differs) gets the 24h reminder", (await ourMessages("guestOk")).some((m) => m.includes("Event reminder")));
    check("pending guest does not get the confirmed-only reminder", !(await ourMessages("guestPending")).some((m) => m.includes("Event reminder")));
    check("pending guest gets the 72h 'Pending RSVPs' reminder", (await ourMessages("guestPending")).some((m) => m.includes("Pending nudge")));
    check("registered attendee does not get the pending-only reminder", !att1Msgs.some((m) => m.includes("Pending nudge")));
    check("suspended attendee gets nothing", (await ourMessages("att2")).length === 0, await ourMessages("att2"));
    check("2h reminder is not sent 23h early", !att1Msgs.some((m) => m.includes("Two hours")));
    check("custom reminder is never automatic", !att1Msgs.some((m) => m.includes("Custom")));
    check("disabled reminder not sent", !(await ourMessages("guestVip")).some((m) => m.includes("Disabled")));
    check("cancelled event sends no reminder", !att1Msgs.some((m) => m.includes(`Phase5 Cancelled ${SUFFIX}`)));
    const defaultRow = (await db.query("SELECT * FROM event_reminders WHERE event_id = $1 AND title = 'Event reminder'", [ev.id])).rows[0];
    check("reminder records count and the start time it was sent for",
      defaultRow.sent_count === 2 && new Date(defaultRow.auto_sent_for_start).getTime() === new Date(ev.startsAt).getTime(), defaultRow);

    await sendDueEventReminders();
    check("second run sends nothing again", (await ourMessages("att1")).filter((m) => m.includes("Event reminder")).length === 1);

    // Rescheduling the event sends the reminders again for the new time.
    const moved = new Date(Date.now() + 22 * 3600000);
    await call("PATCH", `/events/${ev.id}`, { token: adminToken, body: { startsAt: moved.toISOString(), endsAt: new Date(moved.getTime() + 3 * 3600000).toISOString() } });
    await sendDueEventReminders();
    check("rescheduled event -> reminder sent again", (await ourMessages("att1")).filter((m) => m.includes("Event reminder")).length === 2);

    // Parallel runs never double-send.
    const nudges = async () => (await ourMessages("guestPending")).filter((m) => m.includes("Pending nudge")).length;
    const nudgesBefore = await nudges();
    await db.query("UPDATE event_reminders SET auto_sent_for_start = NULL WHERE id = $1", [r72.id]);
    await Promise.all([sendDueEventReminders(), sendDueEventReminders(), sendDueEventReminders()]);
    check("three parallel runs send the 72h reminder once more, not three times", (await nudges()) === nudgesBefore + 1, { nudgesBefore, after: await nudges() });

    // Manual trigger respects the audience.
    const trig = await call("POST", `/events/${ev.id}/reminders/${rOff.id}/trigger`, { token: adminToken });
    check("manual VIP trigger reaches only the VIP guest with an account",
      trig.status === 200 && trig.data.sentCount === 1 && (await ourMessages("guestVip")).some((m) => m.includes("Disabled")) &&
      !(await ourMessages("att1")).some((m) => m.includes("Disabled")), trig.data);
    check("manual trigger returns the updated reminder", trig.data.reminder && trig.data.reminder.sentCount === 1, trig.data);
    const trig2 = await call("POST", `/events/${ev.id}/reminders/${rCustom.id}/trigger`, { token: adminToken });
    check("manual 'All Confirmed' trigger -> registered + confirmed guest (not suspended)", trig2.data.sentCount === 2, trig2.data);
    check("employee cannot trigger reminders -> 403", (await call("POST", `/events/${ev.id}/reminders/${r2.id}/trigger`, { token: empToken })).status === 403);

    // ================= Profile phone and photo =======================================
    const me = (token) => call("GET", "/auth/me", { token });
    const p1 = await call("PATCH", "/auth/me", { token: empToken, body: { phone: " +977  9812-345678 " } });
    check("valid phone saved (spaces tidied)", p1.status === 200 && p1.data.user.phone === "+977 9812-345678", p1.data);
    check("invalid phone -> 400", (await call("PATCH", "/auth/me", { token: empToken, body: { phone: "call me" } })).status === 400);
    check("too few digits -> 400", (await call("PATCH", "/auth/me", { token: empToken, body: { phone: "12345" } })).status === 400);
    check("name-only update still works", (await call("PATCH", "/auth/me", { token: empToken, body: { fullName: "Phase5 Employee" } })).data.user.phone === "+977 9812-345678");
    check("empty body -> 400", (await call("PATCH", "/auth/me", { token: empToken, body: {} })).status === 400);
    const users = await call("GET", "/users", { token: ownerToken });
    const listed = ((users.data && users.data.users) || []).find((u) => u.id === emp.id);
    check("organization admin sees the employee's phone", listed && listed.phone === "+977 9812-345678", listed);
    const cleared = await call("PATCH", "/auth/me", { token: empToken, body: { phone: "" } });
    check("empty phone clears it", cleared.data.user.phone === null, cleared.data);

    check("photo without login -> 401", (await call("PUT", "/auth/me/avatar", { raw: PNG })).status === 401);
    check("non-image photo -> 400", (await call("PUT", "/auth/me/avatar", { token: people.att1.token, raw: Buffer.from("%PDF-1.4 hello") })).status === 400);
    check("photo over 2 MB -> 413", (await call("PUT", "/auth/me/avatar", { token: people.att1.token, raw: Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]) })).status === 413);
    const up1 = await call("PUT", "/auth/me/avatar", { token: people.att1.token, raw: PNG });
    check("attendee (no organization) uploads a photo", up1.status === 200 && /^\/api\/media\/images\/[0-9a-f-]{36}$/.test(up1.data.user.avatarUrl), up1.data);
    const firstId = up1.data.user.avatarUrl.split("/").pop();
    const firstKey = (await db.query("SELECT storage_key, kind, organization_id FROM uploaded_images WHERE id = $1", [firstId])).rows[0];
    check("stored as an AVATAR image without organization", firstKey.kind === "AVATAR" && firstKey.organization_id === null, firstKey);
    const view = await call("GET", `http://localhost:${PORT}${up1.data.user.avatarUrl}`);
    check("photo is viewable publicly as an image", view.status === 200 && view.type.startsWith("image/png"), { s: view.status, t: view.type });
    check("GET /auth/me includes the photo", (await me(people.att1.token)).data.user.avatarUrl === up1.data.user.avatarUrl);
    const up2 = await call("PUT", "/auth/me/avatar", { token: people.att1.token, raw: PNG });
    check("replacing the photo deletes the old record and file",
      up2.data.user.avatarUrl !== up1.data.user.avatarUrl &&
      (await db.query("SELECT 1 FROM uploaded_images WHERE id = $1", [firstId])).rowCount === 0 &&
      !fs.existsSync(path.join(env.STORAGE_DIR, firstKey.storage_key)), up2.data);
    const secondId = up2.data.user.avatarUrl.split("/").pop();
    const secondKey = (await db.query("SELECT storage_key FROM uploaded_images WHERE id = $1", [secondId])).rows[0].storage_key;
    const del = await call("DELETE", "/auth/me/avatar", { token: people.att1.token });
    check("removing the photo clears it and deletes the file",
      del.status === 200 && del.data.user.avatarUrl === null && !fs.existsSync(path.join(env.STORAGE_DIR, secondKey)), del.data);
    check("removing again is harmless", (await call("DELETE", "/auth/me/avatar", { token: people.att1.token })).status === 200);
  } finally {
    server.kill();
    const { rows } = await db.query("SELECT id FROM users WHERE email = ANY($1)", [Object.values(emails)]);
    await db.query("DELETE FROM email_outbox WHERE to_email = ANY($1)", [Object.values(emails)]);
    const ids = rows.map((r) => r.id);
    const { rows: images } = await db.query("SELECT storage_key FROM uploaded_images WHERE uploaded_by = ANY($1)", [ids]);
    await db.query("DELETE FROM uploaded_images WHERE uploaded_by = ANY($1)", [ids]);
    await db.query("DELETE FROM audit_log WHERE actor_id = ANY($1) OR target_id = ANY($2)", [ids, [...orgIds, ...ids]]);
    await db.query("DELETE FROM users WHERE id = ANY($1)", [ids]);
    await db.query("DELETE FROM organizations WHERE id = ANY($1)", [orgIds]);
    for (const { storage_key: key } of images) fs.rmSync(path.join(env.STORAGE_DIR, key), { force: true });
    await db.end();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
