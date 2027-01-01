// Phase 2.5 checks: authenticated image uploads served publicly by the backend.
//
// Run from the backend folder (it reads backend/.env):
//   node tests\phase2-5-media-tests.js
// Starts its own API on port 5059, creates throwaway data, and removes it at the end.
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

const BACKEND = path.join(__dirname, "..");
const PORT = 5059;
const API = `http://localhost:${PORT}/api`;
const SUFFIX = Date.now().toString(36);
const PASSWORD = "Phase25-Test-Pass!";

const db = require(path.join(BACKEND, "config", "db"));
const env = require(path.join(BACKEND, "config", "env"));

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

async function json(method, route, { token, body } = {}) {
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

async function uploadImage(token, bytes, contentType = "image/png") {
  const res = await fetch(`${API}/media/images`, {
    method: "POST",
    headers: { "Content-Type": contentType, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: bytes,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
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

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 3)]);
const PDF = Buffer.from("%PDF-1.4\n%%EOF\n", "ascii");
const GIF = Buffer.from("GIF89a\x01\x00\x01\x00", "binary");

async function main() {
  const server = spawn(process.execPath, ["app.js"], { cwd: BACKEND, env: { ...process.env, PORT: String(PORT) }, stdio: "ignore" });
  const emails = {
    owner: `p25-owner-${SUFFIX}@example.test`,
    employee: `p25-employee-${SUFFIX}@example.test`,
    member: `p25-member-${SUFFIX}@example.test`,
  };
  let orgId = null;

  try {
    await waitForApi();

    const reg = await json("POST", "/auth/register-organization", {
      body: { organizationName: `Phase25 Org ${SUFFIX}`, fullName: "Phase25 Owner", email: emails.owner, password: PASSWORD },
    });
    orgId = reg.data.organization.id;
    const ownerToken = reg.data.token;
    await json("POST", "/users", { token: ownerToken, body: { fullName: "Phase25 Employee", email: emails.employee, password: PASSWORD } });
    const employeeToken = (await json("POST", "/auth/login", { body: { email: emails.employee, password: PASSWORD } })).data.token;
    await json("POST", "/auth/signup", { body: { fullName: "Phase25 Member", email: emails.member, password: PASSWORD } });
    const memberToken = (await json("POST", "/auth/login", { body: { email: emails.member, password: PASSWORD } })).data.token;

    // --- Who may upload --------------------------------------------------------------
    check("no token -> 401", (await uploadImage(null, PNG)).status === 401);
    check("attendee -> 403", (await uploadImage(memberToken, PNG)).status === 403);
    check("employee -> 403", (await uploadImage(employeeToken, PNG)).status === 403);

    // --- What may be uploaded ----------------------------------------------------------
    check("empty body -> 400", (await uploadImage(ownerToken, Buffer.alloc(0))).status === 400);
    check("text pretending to be PNG -> 400", (await uploadImage(ownerToken, Buffer.from("<svg onload=alert(1)>"), "image/png")).status === 400);
    check("PDF -> 400 (images only)", (await uploadImage(ownerToken, PDF, "application/pdf")).status === 400);
    check("GIF -> 400", (await uploadImage(ownerToken, GIF, "image/gif")).status === 400);
    check("over 5 MB -> 413", (await uploadImage(ownerToken, Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]))).status === 413);

    const png = await uploadImage(ownerToken, PNG);
    check("admin uploads PNG -> 201 with path", png.status === 201 && /^\/api\/media\/images\/[0-9a-f-]{36}$/.test(png.data.image.path), png);
    check("storage key not exposed", !("storageKey" in png.data.image) && !JSON.stringify(png.data).includes(`images/${orgId}`), png.data);
    const jpg = await uploadImage(ownerToken, JPEG, "application/octet-stream");
    check("JPEG detected from bytes, not header -> 201 image/jpeg", jpg.status === 201 && jpg.data.image.mimeType === "image/jpeg", jpg);

    // --- Public serving --------------------------------------------------------------------
    const res = await fetch(`http://localhost:${PORT}${png.data.image.path}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    check("anyone can view the image -> 200 same bytes", res.status === 200 && bytes.equals(PNG), res.status);
    check("served as image/png", res.headers.get("content-type") === "image/png", res.headers.get("content-type"));
    check("cross-origin display allowed", res.headers.get("cross-origin-resource-policy") === "cross-origin", res.headers.get("cross-origin-resource-policy"));
    check("long public cache", /public/.test(res.headers.get("cache-control") || ""), res.headers.get("cache-control"));
    check("nosniff set", res.headers.get("x-content-type-options") === "nosniff");
    check("unknown image -> 404", (await fetch(`${API}/media/images/00000000-0000-4000-8000-000000000000`)).status === 404);
    check("malformed id -> 404", (await fetch(`${API}/media/images/..%2F..%2F.env`)).status === 404);

    // --- The URL works as an event photo ----------------------------------------------------
    const imageUrl = `http://localhost:${PORT}${png.data.image.path}`;
    const start = new Date(Date.now() + 50 * 86400000);
    const ev = await json("POST", "/events", {
      token: ownerToken,
      body: { title: `Phase25 Event ${SUFFIX}`, venue: `Phase25 Hall ${SUFFIX}`, startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3600000).toISOString(), capacity: 10, imageUrl },
    });
    check("event accepts the uploaded image URL", ev.status === 201 && ev.data.event.imageUrl === imageUrl, ev);

    // --- Private documents are still downloads, not inline ------------------------------------
    const doc = await fetch(`${API}/organization/verification/documents?type=OTHER`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerToken}`, "Content-Type": "application/pdf", "X-File-Name": "proof.pdf" },
      body: PDF,
    });
    const docId = (await doc.json()).document.id;
    const dl = await fetch(`${API}/organization/verification/documents/${docId}/file`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    check("documents stay private downloads", dl.status === 200 && /attachment/.test(dl.headers.get("content-disposition") || "") && /no-store/.test(dl.headers.get("cache-control") || ""), [dl.status, dl.headers.get("content-disposition")]);
    check("documents are not cross-origin readable", dl.headers.get("cross-origin-resource-policy") !== "cross-origin", dl.headers.get("cross-origin-resource-policy"));
  } finally {
    server.kill();
    const { rows } = await db.query("SELECT id FROM users WHERE email = ANY($1)", [Object.values(emails)]);
    await db.query("DELETE FROM email_outbox WHERE to_email = ANY($1)", [Object.values(emails)]);
    await db.query("DELETE FROM audit_log WHERE actor_id = ANY($1) OR target_id = $2", [rows.map((r) => r.id), orgId]);
    await db.query("DELETE FROM users WHERE id = ANY($1)", [rows.map((r) => r.id)]);
    if (orgId) {
      await db.query("DELETE FROM organizations WHERE id = $1", [orgId]);
      for (const folder of ["images", "organization-documents"]) {
        fs.rmSync(path.join(env.STORAGE_DIR, folder, orgId), { recursive: true, force: true });
      }
    }
    await db.end();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
