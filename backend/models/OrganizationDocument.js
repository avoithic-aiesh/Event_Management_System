const db = require("../config/db");

const DOCUMENT_TYPES = [
  "REGISTRATION_CERTIFICATE",
  "PAN_VAT_CERTIFICATE",
  "AUTHORIZATION_LETTER",
  "IDENTITY_DOCUMENT",
  "OTHER",
];

const MAX_DOCUMENTS_PER_ORGANIZATION = 10;

// storage_key stays server-side; the API exposes documents by id only.
function fromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    documentType: row.document_type,
    originalName: row.original_name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    uploadedByName: row.uploaded_by_name ?? null,
    createdAt: row.created_at,
  };
}

async function listForOrganization(organizationId) {
  const { rows } = await db.query(
    `SELECT d.*, u.full_name AS uploaded_by_name
     FROM organization_documents d
     LEFT JOIN users u ON u.id = d.uploaded_by
     WHERE d.organization_id = $1
     ORDER BY d.created_at ASC`,
    [organizationId]
  );
  return rows.map(fromRow);
}

async function countForOrganization(organizationId) {
  const { rows } = await db.query(
    "SELECT COUNT(*)::int AS total FROM organization_documents WHERE organization_id = $1",
    [organizationId]
  );
  return rows[0].total;
}

// The document plus its storage key, only if it belongs to the organization.
async function findWithStorageKey(id, organizationId) {
  const { rows } = await db.query(
    `SELECT d.*, NULL AS uploaded_by_name
     FROM organization_documents d
     WHERE d.id = $1 AND d.organization_id = $2`,
    [id, organizationId]
  );
  if (!rows[0]) return null;
  return { document: fromRow(rows[0]), storageKey: rows[0].storage_key };
}

async function create({ organizationId, documentType, originalName, mimeType, sizeBytes, storageKey, uploadedBy }) {
  const { rows } = await db.query(
    `INSERT INTO organization_documents
       (organization_id, document_type, original_name, mime_type, size_bytes, storage_key, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [organizationId, documentType, originalName, mimeType, sizeBytes, storageKey, uploadedBy]
  );
  return fromRow(rows[0]);
}

// Deletes the record and returns its storage key, or null when not found.
async function remove(id, organizationId) {
  const { rows } = await db.query(
    `DELETE FROM organization_documents
     WHERE id = $1 AND organization_id = $2
     RETURNING storage_key`,
    [id, organizationId]
  );
  return rows[0] ? rows[0].storage_key : null;
}

module.exports = {
  DOCUMENT_TYPES,
  MAX_DOCUMENTS_PER_ORGANIZATION,
  listForOrganization,
  countForOrganization,
  findWithStorageKey,
  create,
  remove,
};
