// Platform administration (SUPER_ADMIN only): organization verification and
// platform-wide account control. Mounted at /api/platform.
const router = require("express").Router();
const Organization = require("../models/Organization");
const OrganizationDocument = require("../models/OrganizationDocument");
const User = require("../models/User");
const AuditLog = require("../models/AuditLog");
const Notification = require("../models/Notification");
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");
const { sendStoredFile } = require("../utils/sendStoredFile");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOTE_MAX_LENGTH = 500;

router.use(verifyToken, authorizeRoles(ROLES.SUPER_ADMIN));

function checkId(value, label) {
  if (!UUID_RE.test(String(value))) throw httpError(400, `Invalid ${label} id`);
}

// Trimmed optional note; required (at least 5 characters) when `required`.
function readNote(value, required) {
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw httpError(400, "Note must be text");
  }
  const note = (value || "").trim();
  if (required && note.length < 5) {
    throw httpError(400, "Please give a reason of at least 5 characters");
  }
  if (note.length > NOTE_MAX_LENGTH) {
    throw httpError(400, `Note must be ${NOTE_MAX_LENGTH} characters or fewer`);
  }
  return note || null;
}

const OWNER_MESSAGES = {
  VERIFIED: (name) => `${name} is verified. You can now publish events.`,
  REJECTED: (name, note) => `Verification for ${name} was not approved: ${note}`,
  SUSPENDED: (name, note) => `${name} has been suspended: ${note}`,
};

// GET /api/platform/organizations?status=PENDING&search=  ->  { organizations, counts }
router.get("/organizations", async (req, res) => {
  const { status, search } = req.query;
  if (status !== undefined && !Organization.VERIFICATION_STATUSES.includes(status)) {
    throw httpError(
      400,
      `status must be one of: ${Organization.VERIFICATION_STATUSES.join(", ")}`
    );
  }
  const [organizations, counts] = await Promise.all([
    Organization.list({ status, search: search ? String(search).slice(0, 100) : undefined }),
    Organization.countByStatus(),
  ]);
  res.json({ organizations, counts });
});

// GET /api/platform/organizations/:id  ->  { organization, admins, documents, history }
router.get("/organizations/:id", async (req, res) => {
  checkId(req.params.id, "organization");
  const organization = await Organization.findById(req.params.id);
  if (!organization) throw httpError(404, "Organization not found");

  const [users, documents, history] = await Promise.all([
    User.list(organization.id),
    OrganizationDocument.listForOrganization(organization.id),
    AuditLog.listForTarget(AuditLog.TARGET_TYPES.ORGANIZATION, organization.id),
  ]);
  const admins = users.filter((user) => user.role === ROLES.ADMIN);
  res.json({ organization, admins, documents, history });
});

// GET /api/platform/organizations/:id/documents/:documentId/file
router.get("/organizations/:id/documents/:documentId/file", async (req, res) => {
  checkId(req.params.id, "organization");
  checkId(req.params.documentId, "document");
  const found = await OrganizationDocument.findWithStorageKey(req.params.documentId, req.params.id);
  if (!found) throw httpError(404, "Document not found");
  sendStoredFile(res, found.document, found.storageKey);
});

// PATCH /api/platform/organizations/:id/verification  { status, note? }
// Allowed moves: PENDING -> VERIFIED | REJECTED, REJECTED -> VERIFIED,
// VERIFIED -> SUSPENDED, SUSPENDED -> VERIFIED. Rejecting or suspending needs a note.
router.patch("/organizations/:id/verification", async (req, res) => {
  checkId(req.params.id, "organization");
  const { status } = req.body || {};
  if (!Organization.VERIFICATION_STATUSES.includes(status)) {
    throw httpError(
      400,
      `status must be one of: ${Organization.VERIFICATION_STATUSES.join(", ")}`
    );
  }
  const note = readNote(
    (req.body || {}).note,
    Organization.STATUSES_REQUIRING_NOTE.includes(status)
  );

  const { result, from, organization } = await Organization.setVerificationStatus(
    req.params.id,
    { status, note, reviewerId: req.user.id }
  );
  if (result === "NOT_FOUND") throw httpError(404, "Organization not found");
  if (result === "INVALID_MOVE") {
    throw httpError(409, `An organization cannot move from ${from} to ${status}`);
  }
  if (result === "NOT_SUBMITTED") {
    throw httpError(409, "This organization has not submitted its application yet");
  }

  // The decision is already saved. A notification problem must never undo it.
  if (organization.owner && OWNER_MESSAGES[status]) {
    await Notification.create({
      userId: organization.owner.id,
      message: OWNER_MESSAGES[status](organization.name, note),
    }).catch((err) => console.warn("Could not notify organization owner:", err.message));
  }

  res.json({ organization });
});

// PATCH /api/platform/users/:id/status  { status, reason? }
// Suspends or reactivates any organization or member account. Platform accounts
// cannot be changed here. Suspending needs a reason.
router.patch("/users/:id/status", async (req, res) => {
  checkId(req.params.id, "user");
  const { status } = req.body || {};
  if (!["ACTIVE", "SUSPENDED"].includes(status)) {
    throw httpError(400, "Status must be ACTIVE or SUSPENDED");
  }
  const reason = readNote((req.body || {}).reason, status === "SUSPENDED");

  const user = await User.setStatusAcrossPlatform(req.params.id, status, {
    actorId: req.user.id,
    reason,
  });
  if (!user) throw httpError(404, "User not found");
  res.json({ user });
});

module.exports = router;
