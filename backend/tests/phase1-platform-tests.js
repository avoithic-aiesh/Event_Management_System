// Phase 1 end-to-end checks: organization verification, publish rule, owner
// protection, owner content approval and platform account control.
//
// Run from the backend folder (it reads backend/.env):
//   node tests\phase1-platform-tests.js
// Starts its own API on port 5057, creates throwaway data, and removes it at the end.
const path = require("path");
const { spawn } = require("child_process");

const BACKEND = path.join(__dirname, "..");
const PORT = 5057;
const API = `http://localhost:${PORT}/api`;
const SUFFIX = Date.now().toString(36);
const PASSWORD = "Phase1-Test-Pass!";

const db = require(path.join(BACKEND, "config", "db"));
const bcrypt = require(path.join(BACKEND, "node_modules", "bcryptjs"));

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? `  -> ${JSON.stringify(detail)}` : ""}`);
  }
}

async function call(method, route, { token, body } = {}) {
  const res = await fetch(`${API}${route}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

async function login(email) {
  const res = await call("POST", "/auth/login", { body: { email, password: PASSWORD } });
  return res.data && res.data.token;
}

function eventBody(status, offsetDays) {
  const start = new Date(Date.now() + offsetDays * 86400000);
  const end = new Date(start.getTime() + 2 * 3600000);
  return {
    title: `Phase1 Test Event ${SUFFIX} ${offsetDays}`,
    venue: `Phase1 Hall ${SUFFIX} ${offsetDays}`,
    startsAt: start.toISOString(),
    endsAt: end.toISOString(),
    capacity: 50,
    status,
  };
}

async function waitForApi() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${API}/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("API did not start");
}

async function cleanup(orgIds, emails) {
  const { rows } = await db.query("SELECT id FROM users WHERE email = ANY($1)", [emails]);
  const userIds = rows.map((r) => r.id);
  await db.query("DELETE FROM audit_log WHERE target_id = ANY($1) OR actor_id = ANY($2)", [
    [...orgIds, ...userIds],
    userIds,
  ]);
  await db.query("DELETE FROM email_outbox WHERE to_email IN (SELECT email FROM users WHERE id = ANY($1))", [userIds]);
  await db.query("DELETE FROM users WHERE id = ANY($1)", [userIds]);
  await db.query("DELETE FROM organizations WHERE id = ANY($1)", [orgIds]);
}

async function main() {
  const server = spawn(process.execPath, ["app.js"], {
    cwd: BACKEND,
    env: { ...process.env, PORT: String(PORT) },
    stdio: "ignore",
  });
  const emails = {
    owner: `p1-owner-${SUFFIX}@example.test`,
    admin2: `p1-admin2-${SUFFIX}@example.test`,
    member: `p1-member-${SUFFIX}@example.test`,
    orgMember: `p1-orgmember-${SUFFIX}@example.test`,
    superAdmin: `p1-super-${SUFFIX}@example.test`,
  };
  const orgIds = [];

  try {
    await waitForApi();

    // Platform super admin, created the same way the script does (model, no org).
    const User = require(path.join(BACKEND, "models", "User"));
    await User.create({
      fullName: "Phase1 Super",
      email: emails.superAdmin,
      passwordHash: await bcrypt.hash(PASSWORD, 10),
      role: "SUPER_ADMIN",
      organizationId: null,
    });
    const superToken = await login(emails.superAdmin);
    check("super admin can log in", Boolean(superToken));

    // --- Organization registration starts PENDING with an owner -------------
    const reg = await call("POST", "/auth/register-organization", {
      body: { organizationName: `Phase1 Org ${SUFFIX}`, fullName: "Phase1 Owner", email: emails.owner, password: PASSWORD },
    });
    const ownerToken = reg.data && reg.data.token;
    const orgId = reg.data && reg.data.organization && reg.data.organization.id;
    if (orgId) orgIds.push(orgId);
    check("register-organization -> 201", reg.status === 201, reg);
    check("registrant is owner", reg.data.user.isOwner === true, reg.data.user);
    check("new organization is PENDING", reg.data.user.organizationVerificationStatus === "PENDING", reg.data.user);

    // --- Publish rule ----------------------------------------------------------
    const draft = await call("POST", "/events", { token: ownerToken, body: eventBody("DRAFT", 30) });
    check("pending org can create a draft -> 201", draft.status === 201, draft);
    const eventId = draft.data.event.id;

    const directPublish = await call("POST", "/events", { token: ownerToken, body: eventBody("PUBLISHED", 31) });
    check("pending org create PUBLISHED -> 403", directPublish.status === 403, directPublish);
    check("message explains verification", /awaiting verification/.test(directPublish.data.message), directPublish.data);

    const patchPublish = await call("PATCH", `/events/${eventId}`, { token: ownerToken, body: { status: "PUBLISHED" } });
    check("pending org publish via PATCH -> 403", patchPublish.status === 403, patchPublish);

    // --- Access control on platform routes ------------------------------------
    const signup = await call("POST", "/auth/signup", { body: { fullName: "Phase1 Member", email: emails.member, password: PASSWORD } });
    check("member signup -> 201", signup.status === 201, signup);
    const memberToken = await login(emails.member);

    check("no token on platform -> 401", (await call("GET", "/platform/organizations")).status === 401);
    check("org admin on platform -> 403", (await call("GET", "/platform/organizations", { token: ownerToken })).status === 403);
    check("member on platform -> 403", (await call("GET", "/platform/organizations", { token: memberToken })).status === 403);
    check("super admin on org route /users -> 403", (await call("GET", "/users", { token: superToken })).status === 403);

    // --- Review queue ------------------------------------------------------------
    const queue = await call("GET", "/platform/organizations?status=PENDING", { token: superToken });
    const queued = queue.data.organizations.find((o) => o.id === orgId);
    check("pending queue lists the new org", queue.status === 200 && Boolean(queued), queue.status);
    check("queue shows owner email", queued && queued.owner && queued.owner.email === emails.owner, queued);
    check("queue returns counts", queue.data.counts && queue.data.counts.PENDING >= 1, queue.data.counts);
    check("bad status filter -> 400", (await call("GET", "/platform/organizations?status=NOPE", { token: superToken })).status === 400);

    // Phase 2: a review needs a submitted application (covered fully in phase2-tests.js).
    check("review before submission -> 409",
      (await call("PATCH", `/platform/organizations/${orgId}/verification`, { token: superToken, body: { status: "VERIFIED" } })).status === 409);
    await db.query("UPDATE organizations SET verification_submitted_at = now() WHERE id = $1", [orgId]);

    const rejectNoNote = await call("PATCH", `/platform/organizations/${orgId}/verification`, { token: superToken, body: { status: "REJECTED" } });
    check("reject without reason -> 400", rejectNoNote.status === 400, rejectNoNote);
    const reject = await call("PATCH", `/platform/organizations/${orgId}/verification`, {
      token: superToken, body: { status: "REJECTED", note: "PAN certificate does not match the organization name" },
    });
    check("reject with reason -> 200 REJECTED", reject.status === 200 && reject.data.organization.verificationStatus === "REJECTED", reject);

    const invalidMove = await call("PATCH", `/platform/organizations/${orgId}/verification`, {
      token: superToken, body: { status: "SUSPENDED", note: "should not be allowed" },
    });
    check("REJECTED -> SUSPENDED -> 409", invalidMove.status === 409, invalidMove);

    const verify = await call("PATCH", `/platform/organizations/${orgId}/verification`, { token: superToken, body: { status: "VERIFIED" } });
    check("verify -> 200 VERIFIED", verify.status === 200 && verify.data.organization.verificationStatus === "VERIFIED", verify);

    const ownerNotes = await call("GET", "/notifications", { token: ownerToken });
    const noteList = (ownerNotes.data && (ownerNotes.data.notifications || ownerNotes.data)) || [];
    check("owner notified of rejection and verification",
      Array.isArray(noteList) && noteList.some((n) => /not approved/.test(n.message)) && noteList.some((n) => /is verified/.test(n.message)),
      noteList.map && noteList.map((n) => n.message));

    // --- Verified org can publish; public visibility follows verification -----
    const publish = await call("PATCH", `/events/${eventId}`, { token: ownerToken, body: { status: "PUBLISHED" } });
    check("verified org publish -> 200", publish.status === 200, publish);

    const publicList = await call("GET", `/events?search=${encodeURIComponent(`Phase1 Test Event ${SUFFIX}`)}`);
    check("public list shows event", publicList.data.events.some((e) => e.id === eventId), publicList.data);
    const publicOne = await call("GET", `/events/${eventId}`);
    check("public detail -> 200 and organizationVerified", publicOne.status === 200 && publicOne.data.event.organizationVerified === true, publicOne);

    const suspend = await call("PATCH", `/platform/organizations/${orgId}/verification`, {
      token: superToken, body: { status: "SUSPENDED", note: "Multiple fraud reports under review" },
    });
    check("suspend -> 200 SUSPENDED", suspend.status === 200 && suspend.data.organization.verificationStatus === "SUSPENDED", suspend);

    const hiddenList = await call("GET", `/events?search=${encodeURIComponent(`Phase1 Test Event ${SUFFIX}`)}`);
    check("suspended org: event hidden from public list", !hiddenList.data.events.some((e) => e.id === eventId), hiddenList.data);
    check("suspended org: public detail -> 404", (await call("GET", `/events/${eventId}`)).status === 404);
    check("suspended org: owner can still see own event", (await call("GET", `/events/${eventId}`, { token: ownerToken })).status === 200);
    check("suspended org: registration -> 404", (await call("POST", `/events/${eventId}/register`, { token: memberToken })).status === 404);
    check("suspended org: form submission -> 404", (await call("POST", `/events/${eventId}/submissions`, { token: memberToken, body: {} })).status === 404);

    const reinstate = await call("PATCH", `/platform/organizations/${orgId}/verification`, { token: superToken, body: { status: "VERIFIED" } });
    check("reinstate -> 200 VERIFIED", reinstate.status === 200 && reinstate.data.organization.verificationStatus === "VERIFIED", reinstate);
    check("reinstated: member can register", (await call("POST", `/events/${eventId}/register`, { token: memberToken })).status === 201);

    const detail = await call("GET", `/platform/organizations/${orgId}`, { token: superToken });
    check("detail shows audit history (4 decisions)", detail.status === 200 && detail.data.history.length === 4, detail.data && detail.data.history);
    check("detail lists admins", detail.data.admins.length === 1 && detail.data.admins[0].isOwner === true, detail.data.admins);

    // --- Owner protection ---------------------------------------------------------
    const addAdmin = await call("POST", "/users", { token: ownerToken, body: { fullName: "Phase1 Admin Two", email: emails.admin2, password: PASSWORD, role: "ADMIN" } });
    check("owner adds admin -> 201", addAdmin.status === 201, addAdmin);
    const admin2Token = await login(emails.admin2);
    const ownerId = reg.data.user.id;

    check("admin demotes owner -> 403", (await call("PATCH", `/users/${ownerId}/role`, { token: admin2Token, body: { role: "EMPLOYEE" } })).status === 403);
    check("admin suspends owner -> 403", (await call("PATCH", `/users/${ownerId}/status`, { token: admin2Token, body: { status: "SUSPENDED" } })).status === 403);
    check("admin adds another admin -> 403",
      (await call("POST", "/users", { token: admin2Token, body: { fullName: "Nope", email: `p1-nope-${SUFFIX}@example.test`, password: PASSWORD, role: "ADMIN" } })).status === 403);
    const addMember = await call("POST", "/users", { token: admin2Token, body: { fullName: "Phase1 Org Member", email: emails.orgMember, password: PASSWORD } });
    check("admin adds member -> 201", addMember.status === 201, addMember);
    const orgMemberId = addMember.data.user.id;
    check("admin promotes member to admin -> 403", (await call("PATCH", `/users/${orgMemberId}/role`, { token: admin2Token, body: { role: "ADMIN" } })).status === 403);
    check("admin suspends member -> 200", (await call("PATCH", `/users/${orgMemberId}/status`, { token: admin2Token, body: { status: "SUSPENDED" } })).status === 200);
    check("owner grants SUPER_ADMIN -> 400", (await call("PATCH", `/users/${orgMemberId}/role`, { token: ownerToken, body: { role: "SUPER_ADMIN" } })).status === 400);
    check("owner promotes member -> 200", (await call("PATCH", `/users/${orgMemberId}/role`, { token: ownerToken, body: { role: "ADMIN" } })).status === 200);

    // --- Owner approves content ------------------------------------------------------
    const postBody = (status) => ({ title: `Phase1 Post ${SUFFIX} ${status}`, caption: "Caption text", platforms: ["facebook"], status });
    check("admin schedules post directly -> 403", (await call("POST", "/social/posts", { token: admin2Token, body: postBody("SCHEDULED") })).status === 403);
    const pending = await call("POST", "/social/posts", { token: admin2Token, body: postBody("PENDING_APPROVAL") });
    check("admin submits post for approval -> 201", pending.status === 201, pending);
    const postId = pending.data.post.id;
    check("admin publishes unapproved post -> 403", (await call("POST", `/social/posts/${postId}/publish`, { token: admin2Token })).status === 403);
    check("admin approves post -> 403", (await call("PATCH", `/social/posts/${postId}`, { token: admin2Token, body: { status: "SCHEDULED" } })).status === 403);
    const approve = await call("PATCH", `/social/posts/${postId}`, { token: ownerToken, body: { status: "SCHEDULED" } });
    check("owner approves post -> 200 with approvedBy", approve.status === 200 && approve.data.post.approvedBy === ownerId, approve);
    const ownerNotes2 = await call("GET", "/notifications", { token: ownerToken });
    const list2 = (ownerNotes2.data && (ownerNotes2.data.notifications || ownerNotes2.data)) || [];
    check("owner was asked to approve", Array.isArray(list2) && list2.some((n) => /submitted for approval/.test(n.message)));

    check("admin approves idea -> 403", (await call("POST", "/content/ideas", { token: admin2Token, body: { title: "Idea", status: "APPROVED" } })).status === 403);
    check("owner approves idea -> 201", (await call("POST", "/content/ideas", { token: ownerToken, body: { title: "Idea", status: "APPROVED" } })).status === 201);

    // --- Platform account control -------------------------------------------------------
    const admin2Id = addAdmin.data.user.id;
    check("platform suspend without reason -> 400",
      (await call("PATCH", `/platform/users/${admin2Id}/status`, { token: superToken, body: { status: "SUSPENDED" } })).status === 400);
    const platformSuspend = await call("PATCH", `/platform/users/${admin2Id}/status`, { token: superToken, body: { status: "SUSPENDED", reason: "Compromised account" } });
    check("platform suspend admin -> 200", platformSuspend.status === 200 && platformSuspend.data.user.status === "SUSPENDED", platformSuspend);
    check("suspended admin token rejected -> 401", (await call("GET", "/auth/me", { token: admin2Token })).status === 401);
    const superId = (await call("GET", "/auth/me", { token: superToken })).data.user.id;
    check("platform cannot suspend a super admin -> 404",
      (await call("PATCH", `/platform/users/${superId}/status`, { token: superToken, body: { status: "SUSPENDED", reason: "not allowed" } })).status === 404);

    // --- Database constraints back the rules up -------------------------------------------
    let constraintBlocked = false;
    try {
      await db.query("UPDATE users SET role = 'SUPER_ADMIN' WHERE email = $1", [emails.owner]);
    } catch { constraintBlocked = true; }
    check("DB blocks a super admin inside an organization", constraintBlocked);
  } finally {
    server.kill();
    await cleanup(orgIds, Object.values(emails).concat(`p1-nope-${SUFFIX}@example.test`));
    await db.end();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
