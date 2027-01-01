// Phase 2 end-to-end checks: profile editing, employees, the verification
// application with private document uploads, and venue-conflict privacy.
//
// Run from the backend folder (it reads backend/.env):
//   node tests\phase2-tests.js
// Starts its own API on port 5058, creates throwaway data, and removes it at the end.
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

const BACKEND = path.join(__dirname, "..");
const PORT = 5058;
const API = `http://localhost:${PORT}/api`;
const SUFFIX = Date.now().toString(36);
const PASSWORD = "Phase2-Test-Pass!";
const NEW_PASSWORD = "Phase2-New-Pass!";

const db = require(path.join(BACKEND, "config", "db"));
const env = require(path.join(BACKEND, "config", "env"));
const bcrypt = require(path.join(BACKEND, "node_modules", "bcryptjs"));

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail !== undefined ? `  -> ${JSON.stringify(detail).slice(0, 400)}` : ""}`);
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

async function upload(token, type, bytes, fileName, contentType = "application/octet-stream") {
  const res = await fetch(`${API}/organization/verification/documents?type=${type}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": contentType,
      ...(fileName ? { "X-File-Name": encodeURIComponent(fileName) } : {}),
    },
    body: bytes,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

async function download(token, route) {
  const res = await fetch(`${API}${route}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, bytes, headers: res.headers };
}

async function login(email, password = PASSWORD) {
  const res = await call("POST", "/auth/login", { body: { email, password } });
  return res.data && res.data.token;
}

async function registerOrg(label, email) {
  const res = await call("POST", "/auth/register-organization", {
    body: { organizationName: `Phase2 ${label} ${SUFFIX}`, fullName: `Phase2 ${label} Owner`, email, password: PASSWORD },
  });
  return { token: res.data && res.data.token, orgId: res.data && res.data.organization && res.data.organization.id, res };
}

async function waitForApi() {
  for (let i = 0; i < 40; i++) {
    try {
      if ((await fetch(`${API}/health`)).ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("API did not start");
}

async function cleanup(orgIds, emails) {
  const { rows } = await db.query("SELECT id FROM users WHERE email = ANY($1)", [emails]);
  const userIds = rows.map((r) => r.id);
  await db.query("DELETE FROM audit_log WHERE target_id = ANY($1) OR actor_id = ANY($2)", [[...orgIds, ...userIds], userIds]);
  await db.query("DELETE FROM email_outbox WHERE to_email IN (SELECT email FROM users WHERE id = ANY($1))", [userIds]);
  await db.query("DELETE FROM users WHERE id = ANY($1)", [userIds]);
  await db.query("DELETE FROM organizations WHERE id = ANY($1)", [orgIds]);
  for (const orgId of orgIds) {
    fs.rmSync(path.join(env.STORAGE_DIR, "organization-documents", orgId), { recursive: true, force: true });
  }
}

// Smallest real files for each accepted type.
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", "ascii");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

function eventBody(title, venue, offsetDays, hours = 2) {
  const start = new Date(Date.now() + offsetDays * 86400000);
  const end = new Date(start.getTime() + hours * 3600000);
  return { title, venue, startsAt: start.toISOString(), endsAt: end.toISOString(), capacity: 40, status: "DRAFT" };
}

async function main() {
  const server = spawn(process.execPath, ["app.js"], {
    cwd: BACKEND,
    env: { ...process.env, PORT: String(PORT) },
    stdio: "ignore",
  });
  const emails = {
    ownerA: `p2-owner-a-${SUFFIX}@example.test`,
    ownerB: `p2-owner-b-${SUFFIX}@example.test`,
    adminA: `p2-admin-a-${SUFFIX}@example.test`,
    employeeA: `p2-employee-a-${SUFFIX}@example.test`,
    member: `p2-member-${SUFFIX}@example.test`,
    superAdmin: `p2-super-${SUFFIX}@example.test`,
  };
  const orgIds = [];

  try {
    await waitForApi();

    const User = require(path.join(BACKEND, "models", "User"));
    await User.create({
      fullName: "Phase2 Super",
      email: emails.superAdmin,
      passwordHash: await bcrypt.hash(PASSWORD, 10),
      role: "SUPER_ADMIN",
      organizationId: null,
    });
    const superToken = await login(emails.superAdmin);

    const a = await registerOrg("Alpha", emails.ownerA);
    const b = await registerOrg("Beta", emails.ownerB);
    orgIds.push(a.orgId, b.orgId);
    check("two organizations registered", Boolean(a.token && b.token), [a.res.status, b.res.status]);

    await call("POST", "/auth/signup", { body: { fullName: "Phase2 Member", email: emails.member, password: PASSWORD } });
    let memberToken = await login(emails.member);

    // --- Profile editing ---------------------------------------------------------
    check("profile name too short -> 400", (await call("PATCH", "/auth/me", { token: memberToken, body: { fullName: "A" } })).status === 400);
    const rename = await call("PATCH", "/auth/me", { token: memberToken, body: { fullName: "  Phase2 Renamed  " } });
    check("profile rename -> 200 trimmed", rename.status === 200 && rename.data.user.fullName === "Phase2 Renamed", rename);
    check("wrong current password -> 400",
      (await call("PUT", "/auth/me/password", { token: memberToken, body: { currentPassword: "wrong-pass-123", newPassword: NEW_PASSWORD } })).status === 400);
    check("short new password -> 400",
      (await call("PUT", "/auth/me/password", { token: memberToken, body: { currentPassword: PASSWORD, newPassword: "short" } })).status === 400);
    check("same password -> 400",
      (await call("PUT", "/auth/me/password", { token: memberToken, body: { currentPassword: PASSWORD, newPassword: PASSWORD } })).status === 400);
    const changed = await call("PUT", "/auth/me/password", { token: memberToken, body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } });
    check("change password -> 200 with a fresh session token", changed.status === 200 && typeof changed.data.token === "string", changed);
    memberToken = changed.data.token; // Phase 6: the old token is signed out
    check("old password no longer works", !(await login(emails.member, PASSWORD)));
    check("new password works", Boolean(await login(emails.member, NEW_PASSWORD)));

    // --- Employees -----------------------------------------------------------------
    const addEmployee = await call("POST", "/users", { token: a.token, body: { fullName: "Phase2 Employee", email: emails.employeeA, password: PASSWORD } });
    check("added staff default to EMPLOYEE", addEmployee.status === 201 && addEmployee.data.user.role === "EMPLOYEE", addEmployee);
    check("adding a MEMBER to an organization -> 400",
      (await call("POST", "/users", { token: a.token, body: { fullName: "No", email: `p2-no-${SUFFIX}@example.test`, password: PASSWORD, role: "MEMBER" } })).status === 400);
    const addAdmin = await call("POST", "/users", { token: a.token, body: { fullName: "Phase2 Admin", email: emails.adminA, password: PASSWORD, role: "ADMIN" } });
    check("owner adds admin -> 201", addAdmin.status === 201, addAdmin);
    const employeeToken = await login(emails.employeeA);
    const adminToken = await login(emails.adminA);
    check("employee cannot open admin routes -> 403", (await call("GET", "/users", { token: employeeToken })).status === 403);
    check("employee cannot open verification -> 403", (await call("GET", "/organization/verification", { token: employeeToken })).status === 403);

    const ev = await call("POST", "/events", { token: a.token, body: eventBody(`Phase2 Alpha Gala ${SUFFIX}`, `Phase2 Hall ${SUFFIX}`, 40) });
    check("owner creates draft event", ev.status === 201, ev);
    const eventId = ev.data.event.id;
    const task = await call("POST", `/events/${eventId}/tasks`, {
      token: a.token, body: { title: "Book the sound system", assignedTo: addEmployee.data.user.id },
    });
    check("task can be assigned to an employee -> 201", task.status === 201, task);

    // --- Venue conflicts do not leak other organizations' plans ----------------------
    const evB = eventBody(`Phase2 Beta Clash ${SUFFIX}`, `phase2 hall ${SUFFIX}`, 40);
    const clashB = await call("POST", "/events", { token: b.token, body: evB });
    check("other org same venue+time -> 409", clashB.status === 409, clashB);
    const masked = clashB.data && clashB.data.conflicts && clashB.data.conflicts[0];
    check("other org conflict is masked", masked && masked.id === null && masked.title === "Booked by another organization", clashB.data);
    const checkB = await call("GET", `/events/schedule/check?venue=${encodeURIComponent(evB.venue)}&startsAt=${evB.startsAt}&endsAt=${evB.endsAt}`, { token: b.token });
    check("schedule check masks other org", checkB.status === 200 && checkB.data.conflicts.length === 1 && checkB.data.conflicts[0].id === null, checkB.data);
    const checkA = await call("GET", `/events/schedule/check?venue=${encodeURIComponent(evB.venue)}&startsAt=${evB.startsAt}&endsAt=${evB.endsAt}`, { token: a.token });
    check("schedule check shows own event", checkA.data.conflicts[0] && checkA.data.conflicts[0].id === eventId, checkA.data);
    const checkExcluded = await call("GET", `/events/schedule/check?venue=${encodeURIComponent(evB.venue)}&startsAt=${evB.startsAt}&endsAt=${evB.endsAt}&excludeId=${eventId}`, { token: a.token });
    check("schedule check honours excludeId", checkExcluded.data.conflicts.length === 0, checkExcluded.data);
    const elsewhere = await call("POST", "/events", { token: b.token, body: eventBody(`Phase2 Beta Later ${SUFFIX}`, `Phase2 Hall ${SUFFIX}`, 41) });
    check("same venue, different day -> 201", elsewhere.status === 201, elsewhere);
    const moveIntoClash = await call("PATCH", `/events/${elsewhere.data.event.id}`, {
      token: b.token, body: { startsAt: evB.startsAt, endsAt: evB.endsAt },
    });
    check("moving the time into a clash -> 409", moveIntoClash.status === 409, moveIntoClash);
    check("editing own event does not clash with itself",
      (await call("PATCH", `/events/${eventId}`, { token: a.token, body: { venue: `Phase2 Hall ${SUFFIX}`, capacity: 45 } })).status === 200);

    // --- Verification application ----------------------------------------------------------
    const start = await call("GET", "/organization/verification", { token: a.token });
    check("owner sees empty application", start.status === 200 && start.data.editable === true && start.data.documents.length === 0, start.data);
    check("missing list names what is needed", Array.isArray(start.data.missing) && start.data.missing.length === 4, start.data.missing);
    check("admin can view the application", (await call("GET", "/organization/verification", { token: adminToken })).status === 200);
    check("member cannot view -> 403", (await call("GET", "/organization/verification", { token: memberToken })).status === 403);
    check("super admin has no organization route -> 403", (await call("GET", "/organization/verification", { token: superToken })).status === 403);

    const app = { organizationType: "NGO", registrationNumber: "REG-2024-001", panNumber: "123456789", contactPhone: "+977 9800000000", address: "Baneshwor, Kathmandu", website: "https://alpha.example.org" };
    check("admin cannot edit -> 403", (await call("PUT", "/organization/verification/application", { token: adminToken, body: app })).status === 403);
    check("bad type -> 400", (await call("PUT", "/organization/verification/application", { token: a.token, body: { organizationType: "PIRATE" } })).status === 400);
    check("bad PAN -> 400", (await call("PUT", "/organization/verification/application", { token: a.token, body: { panNumber: "12AB" } })).status === 400);
    check("bad phone -> 400", (await call("PUT", "/organization/verification/application", { token: a.token, body: { contactPhone: "call me" } })).status === 400);
    check("bad website -> 400", (await call("PUT", "/organization/verification/application", { token: a.token, body: { website: "javascript:alert(1)" } })).status === 400);
    const saved = await call("PUT", "/organization/verification/application", { token: a.token, body: app });
    check("owner saves application -> 200", saved.status === 200 && saved.data.organization.application.panNumber === "123456789", saved.data);

    const noDocSubmit = await call("POST", "/organization/verification/submit", { token: a.token });
    check("submit without documents -> 400", noDocSubmit.status === 400 && /document/.test(noDocSubmit.data.message), noDocSubmit.data);

    // Uploads
    check("bad document type -> 400", (await upload(a.token, "SELFIE", PDF, "a.pdf")).status === 400);
    check("empty upload -> 400", (await upload(a.token, "OTHER", Buffer.alloc(0), "a.pdf")).status === 400);
    check("fake PDF (text) -> 400", (await upload(a.token, "OTHER", Buffer.from("<script>alert(1)</script>"), "evil.pdf", "application/pdf")).status === 400);
    check("upload over 5 MB -> 413", (await upload(a.token, "OTHER", Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]), "big.pdf")).status === 413);
    check("admin cannot upload -> 403", (await upload(adminToken, "OTHER", PDF, "a.pdf")).status === 403);
    const up = await upload(a.token, "PAN_VAT_CERTIFICATE", PDF, "PAN certificate (2024).pdf");
    check("owner uploads PDF -> 201", up.status === 201 && up.data.document.mimeType === "application/pdf", up);
    check("original name kept", up.data.document.originalName === "PAN certificate (2024).pdf", up.data.document);
    check("storage key never exposed", !("storageKey" in up.data.document) && !JSON.stringify(up.data).includes("organization-documents"), up.data);
    const upPng = await upload(a.token, "REGISTRATION_CERTIFICATE", PNG, "reg.png");
    check("owner uploads PNG -> 201", upPng.status === 201 && upPng.data.document.mimeType === "image/png", upPng);

    const docId = up.data.document.id;
    const own = await download(adminToken, `/organization/verification/documents/${docId}/file`);
    check("admin downloads document -> same bytes", own.status === 200 && own.bytes.equals(PDF), own.status);
    check("download is an attachment", /attachment/.test(own.headers.get("content-disposition") || ""), own.headers.get("content-disposition"));
    check("other org cannot download -> 404", (await download(b.token, `/organization/verification/documents/${docId}/file`)).status === 404);
    check("no token cannot download -> 401", (await download(null, `/organization/verification/documents/${docId}/file`)).status === 401);
    check("other org cannot delete -> 404", (await call("DELETE", `/organization/verification/documents/${docId}`, { token: b.token })).status === 404);

    // Submit
    const submitted = await call("POST", "/organization/verification/submit", { token: a.token });
    check("owner submits -> 200 with submittedAt", submitted.status === 200 && Boolean(submitted.data.organization.submittedAt), submitted);
    const superNotes = await call("GET", "/notifications", { token: superToken });
    const superList = (superNotes.data && (superNotes.data.notifications || superNotes.data)) || [];
    check("super admin notified of submission", superList.some((n) => n.message.includes(`Phase2 Alpha ${SUFFIX}`)), superList.map((n) => n.message));
    check("edit after submit -> 409", (await call("PUT", "/organization/verification/application", { token: a.token, body: { address: "Changed" } })).status === 409);
    check("upload after submit -> 409", (await upload(a.token, "OTHER", PDF, "late.pdf")).status === 409);
    check("delete after submit -> 409", (await call("DELETE", `/organization/verification/documents/${docId}`, { token: a.token })).status === 409);
    check("submit twice -> 409", (await call("POST", "/organization/verification/submit", { token: a.token })).status === 409);

    // Platform review
    const queue = await call("GET", "/platform/organizations?status=PENDING", { token: superToken });
    const queuedA = queue.data.organizations.find((o) => o.id === a.orgId);
    const queuedB = queue.data.organizations.find((o) => o.id === b.orgId);
    check("queue shows submitted org with submittedAt", queuedA && Boolean(queuedA.submittedAt), queuedA);
    check("queue shows unsubmitted org without submittedAt", queuedB && queuedB.submittedAt === null, queuedB);
    const detail = await call("GET", `/platform/organizations/${a.orgId}`, { token: superToken });
    check("review detail has application and 2 documents",
      detail.status === 200 && detail.data.organization.application.organizationType === "NGO" && detail.data.documents.length === 2, detail.data);
    const reviewDl = await download(superToken, `/platform/organizations/${a.orgId}/documents/${docId}/file`);
    check("super admin downloads document", reviewDl.status === 200 && reviewDl.bytes.equals(PDF), reviewDl.status);
    check("document under wrong org id -> 404", (await download(superToken, `/platform/organizations/${b.orgId}/documents/${docId}/file`)).status === 404);
    check("org admin cannot use platform download -> 403", (await download(a.token, `/platform/organizations/${a.orgId}/documents/${docId}/file`)).status === 403);
    check("verify unsubmitted org -> 409",
      (await call("PATCH", `/platform/organizations/${b.orgId}/verification`, { token: superToken, body: { status: "VERIFIED" } })).status === 409);

    // Rejection reopens the application
    const reject = await call("PATCH", `/platform/organizations/${a.orgId}/verification`, {
      token: superToken, body: { status: "REJECTED", note: "Registration certificate is unreadable" },
    });
    check("reject -> 200, submission cleared", reject.status === 200 && reject.data.organization.submittedAt === null, reject.data);
    const reopened = await call("GET", "/organization/verification", { token: a.token });
    check("rejected application is editable again", reopened.data.editable === true, reopened.data);
    const pngId = upPng.data.document.id;
    const { rows: keyRows } = await db.query("SELECT storage_key FROM organization_documents WHERE id = $1", [pngId]);
    const pngPath = path.join(env.STORAGE_DIR, keyRows[0].storage_key);
    check("stored file exists before delete", fs.existsSync(pngPath));
    check("owner deletes document -> 204", (await call("DELETE", `/organization/verification/documents/${pngId}`, { token: a.token })).status === 204);
    check("stored file removed from disk", !fs.existsSync(pngPath));
    check("re-upload after rejection -> 201", (await upload(a.token, "REGISTRATION_CERTIFICATE", PNG, "reg-clear.png")).status === 201);
    check("resubmit -> 200", (await call("POST", "/organization/verification/submit", { token: a.token })).status === 200);
    const verify = await call("PATCH", `/platform/organizations/${a.orgId}/verification`, { token: superToken, body: { status: "VERIFIED" } });
    check("verify after resubmission -> 200", verify.status === 200 && verify.data.organization.verificationStatus === "VERIFIED", verify);
    const after = await call("GET", "/organization/verification", { token: a.token });
    check("verified application is locked", after.data.editable === false, after.data);
    const history = (await call("GET", `/platform/organizations/${a.orgId}`, { token: superToken })).data.history;
    check("history records 2 submissions and 2 decisions", history.length === 4, history && history.map((h) => h.action));

    // --- Database rules -------------------------------------------------------------------
    let blocked = false;
    try {
      await db.query("UPDATE users SET organization_id = $1 WHERE email = $2", [a.orgId, emails.member]);
    } catch { blocked = true; }
    check("DB blocks an attendee inside an organization", blocked);
  } finally {
    server.kill();
    await cleanup(orgIds, Object.values(emails).concat(`p2-no-${SUFFIX}@example.test`));
    await db.end();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
