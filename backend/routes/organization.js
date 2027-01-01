// The caller's own organization: its verification application and supporting
// documents. Mounted at /api/organization.
//
// Admins of the organization can view; only the owner can change anything.
// The application can be edited until it is submitted, and again after a rejection.
const express = require("express");
const router = express.Router();
const Organization = require("../models/Organization");
const OrganizationDocument = require("../models/OrganizationDocument");
const User = require("../models/User");
const Notification = require("../models/Notification");
const fileStorage = require("../services/fileStorage");
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { requireAdminOrg, requireOwner } = require("../middleware/orgAccess");
const { rawFileBody } = require("../middleware/rawFileBody");
const { ADMIN_ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");
const { sendStoredFile } = require("../utils/sendStoredFile");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const TEXT_LIMITS = {
  registrationNumber: 60,
  panNumber: 20,
  contactPhone: 30,
  address: 200,
  website: 200,
};
const PHONE_RE = /^[+0-9][0-9\s-]{5,29}$/;
const PAN_RE = /^[0-9]{9}$/;
const WEBSITE_RE = /^https?:\/\/[^\s]+$/i;

router.use(verifyToken, authorizeRoles(...ADMIN_ROLES));

async function loadOwnOrganization(req) {
  const organization = await Organization.findById(requireAdminOrg(req.user));
  if (!organization) throw httpError(404, "Organization not found");
  return organization;
}

function assertEditable(organization) {
  if (!Organization.isApplicationEditable(organization)) {
    throw httpError(
      409,
      organization.submittedAt
        ? "The application is under review and cannot be changed right now"
        : "Verified details can only be changed by contacting the Eventra team"
    );
  }
}

// Cleans the application fields that were sent; unknown fields are ignored.
function readApplication(body) {
  const out = {};
  const sent = (key) => body[key] !== undefined;

  if (sent("organizationType")) {
    if (body.organizationType !== null && !Organization.ORGANIZATION_TYPES.includes(body.organizationType)) {
      throw httpError(400, `Organization type must be one of: ${Organization.ORGANIZATION_TYPES.join(", ")}`);
    }
    out.organizationType = body.organizationType;
  }
  for (const [key, max] of Object.entries(TEXT_LIMITS)) {
    if (!sent(key)) continue;
    if (body[key] !== null && typeof body[key] !== "string") throw httpError(400, `${key} must be text`);
    const value = (body[key] || "").trim();
    if (value.length > max) throw httpError(400, `${key} must be ${max} characters or fewer`);
    out[key] = value || null;
  }
  if (out.contactPhone && !PHONE_RE.test(out.contactPhone)) {
    throw httpError(400, "Enter a valid phone number");
  }
  if (out.panNumber && !PAN_RE.test(out.panNumber)) {
    throw httpError(400, "PAN number must be 9 digits");
  }
  if (out.website && !WEBSITE_RE.test(out.website)) {
    throw httpError(400, "Website must start with http:// or https://");
  }
  return out;
}

// What is still missing before the application can be submitted.
function missingForSubmission(organization, documentCount) {
  const { application } = organization;
  const missing = [];
  if (!application.organizationType) missing.push("organization type");
  if (!application.contactPhone) missing.push("contact phone");
  if (!application.address) missing.push("address");
  if (documentCount === 0) missing.push("at least one supporting document");
  return missing;
}

const readFileBody = rawFileBody(MAX_UPLOAD_BYTES);

// GET /api/organization/verification  ->  { organization, documents, editable, missing }
router.get("/verification", async (req, res) => {
  const organization = await loadOwnOrganization(req);
  const documents = await OrganizationDocument.listForOrganization(organization.id);
  res.json({
    organization,
    documents,
    editable: Organization.isApplicationEditable(organization),
    missing: missingForSubmission(organization, documents.length),
  });
});

// PUT /api/organization/verification/application  { organizationType?, registrationNumber?, ... }
router.put("/verification/application", async (req, res) => {
  requireOwner(req.user, "edit the verification application");
  const current = await loadOwnOrganization(req);
  assertEditable(current);
  const organization = await Organization.updateApplication(current.id, readApplication(req.body || {}));
  res.json({ organization });
});

// POST /api/organization/verification/documents?type=PAN_VAT_CERTIFICATE
// Body: the file's raw bytes. Header X-File-Name: the original file name (URI-encoded).
// Accepts PDF, PNG, JPEG or WebP up to 5 MB.
router.post("/verification/documents", ...readFileBody, async (req, res) => {
  requireOwner(req.user, "upload verification documents");
  const organization = await loadOwnOrganization(req);
  assertEditable(organization);

  const documentType = String(req.query.type || "");
  if (!OrganizationDocument.DOCUMENT_TYPES.includes(documentType)) {
    throw httpError(400, `type must be one of: ${OrganizationDocument.DOCUMENT_TYPES.join(", ")}`);
  }
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    throw httpError(400, "Choose a file to upload");
  }
  const fileType = fileStorage.detectFileType(req.body);
  if (!fileType) throw httpError(400, "Only PDF, PNG, JPEG or WebP files are accepted");

  const count = await OrganizationDocument.countForOrganization(organization.id);
  if (count >= OrganizationDocument.MAX_DOCUMENTS_PER_ORGANIZATION) {
    throw httpError(409, `An application can have at most ${OrganizationDocument.MAX_DOCUMENTS_PER_ORGANIZATION} documents`);
  }

  let originalName = `document.${fileType.extension}`;
  try {
    const header = decodeURIComponent(String(req.get("X-File-Name") || "")).trim();
    if (header) originalName = header.replace(/[\\/\r\n"]/g, "_").slice(0, 200);
  } catch {
    // Malformed header: keep the generated name.
  }

  const storageKey = await fileStorage.save(req.body, {
    folder: `organization-documents/${organization.id}`,
    extension: fileType.extension,
  });
  try {
    const document = await OrganizationDocument.create({
      organizationId: organization.id,
      documentType,
      originalName,
      mimeType: fileType.mimeType,
      sizeBytes: req.body.length,
      storageKey,
      uploadedBy: req.user.id,
    });
    res.status(201).json({ document });
  } catch (err) {
    // Do not leave an orphaned file behind when the record could not be saved.
    await fileStorage.remove(storageKey).catch(() => {});
    throw err;
  }
});

// GET /api/organization/verification/documents/:documentId/file
router.get("/verification/documents/:documentId/file", async (req, res) => {
  if (!UUID_RE.test(req.params.documentId)) throw httpError(400, "Invalid document id");
  const organizationId = requireAdminOrg(req.user);
  const found = await OrganizationDocument.findWithStorageKey(req.params.documentId, organizationId);
  if (!found) throw httpError(404, "Document not found");
  sendStoredFile(res, found.document, found.storageKey);
});

// DELETE /api/organization/verification/documents/:documentId
router.delete("/verification/documents/:documentId", async (req, res) => {
  requireOwner(req.user, "remove verification documents");
  if (!UUID_RE.test(req.params.documentId)) throw httpError(400, "Invalid document id");
  const organization = await loadOwnOrganization(req);
  assertEditable(organization);

  const storageKey = await OrganizationDocument.remove(req.params.documentId, organization.id);
  if (!storageKey) throw httpError(404, "Document not found");
  await fileStorage.remove(storageKey);
  res.status(204).end();
});

// POST /api/organization/verification/submit
// Sends the application for review (also after a rejection). Super admins are notified.
router.post("/verification/submit", async (req, res) => {
  requireOwner(req.user, "submit the verification application");
  const current = await loadOwnOrganization(req);
  assertEditable(current);

  const documentCount = await OrganizationDocument.countForOrganization(current.id);
  const missing = missingForSubmission(current, documentCount);
  if (missing.length > 0) {
    throw httpError(400, `Before submitting, add: ${missing.join(", ")}`);
  }

  const { result, organization } = await Organization.submitApplication(current.id, {
    actorId: req.user.id,
  });
  if (result !== "OK") throw httpError(409, "The application cannot be submitted right now");

  // The submission is saved. A notification problem must never undo it.
  try {
    const reviewers = await User.listActiveSuperAdmins();
    await Promise.all(
      reviewers.map((reviewer) =>
        Notification.create({
          userId: reviewer.id,
          message: `${organization.name} submitted its verification application.`,
        })
      )
    );
  } catch (err) {
    console.warn("Could not notify reviewers:", err.message);
  }

  res.json({ organization });
});

module.exports = router;
