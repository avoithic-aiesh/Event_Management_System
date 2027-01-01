const db = require("../config/db");

// storage_key stays server-side; images are addressed by id only.
function fromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id ?? null,
    kind: row.kind,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at,
  };
}

// kind AVATAR: a person's profile photo (no organization).
async function create({ organizationId = null, kind = "GENERAL", mimeType, sizeBytes, storageKey, uploadedBy }) {
  const { rows } = await db.query(
    `INSERT INTO uploaded_images (organization_id, kind, mime_type, size_bytes, storage_key, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [organizationId, kind, mimeType, sizeBytes, storageKey, uploadedBy]
  );
  return fromRow(rows[0]);
}

// The image with its storage key, for streaming. Images are public by design.
async function findWithStorageKey(id) {
  const { rows } = await db.query("SELECT * FROM uploaded_images WHERE id = $1", [id]);
  if (!rows[0]) return null;
  return { image: fromRow(rows[0]), storageKey: rows[0].storage_key };
}

// How many images an organization uploaded since the given time (abuse limit).
async function countSince(organizationId, since) {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS total
     FROM uploaded_images
     WHERE organization_id = $1 AND created_at >= $2`,
    [organizationId, since]
  );
  return rows[0].total;
}

// How many images of a kind one person uploaded since the given time (abuse limit).
async function countByUploaderSince(userId, kind, since) {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS total
     FROM uploaded_images
     WHERE uploaded_by = $1 AND kind = $2 AND created_at >= $3`,
    [userId, kind, since]
  );
  return rows[0].total;
}

// Deletes a profile photo record. Only AVATAR images of that person qualify.
// Returns the storage key for removing the file, or null.
async function removeAvatar(id, userId) {
  const { rows } = await db.query(
    `DELETE FROM uploaded_images
     WHERE id = $1 AND uploaded_by = $2 AND kind = 'AVATAR'
     RETURNING storage_key`,
    [id, userId]
  );
  return rows[0] ? rows[0].storage_key : null;
}

module.exports = { create, findWithStorageKey, countSince, countByUploaderSince, removeAvatar };
