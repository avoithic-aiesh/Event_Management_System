const db = require("../config/db");

const MAX_ATTACHMENTS_PER_TASK = 10;

// storage_key stays server-side; the API exposes attachments by id only.
function fromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    taskId: row.task_id,
    originalName: row.original_name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    uploadedBy: row.uploaded_by ?? null,
    uploadedByName: row.uploaded_by_name ?? null,
    createdAt: row.created_at,
  };
}

async function listForTask(taskId) {
  const { rows } = await db.query(
    `SELECT a.*, u.full_name AS uploaded_by_name
     FROM task_attachments a
     LEFT JOIN users u ON u.id = a.uploaded_by
     WHERE a.task_id = $1
     ORDER BY a.created_at ASC`,
    [taskId]
  );
  return rows.map(fromRow);
}

async function countForTask(taskId) {
  const { rows } = await db.query(
    "SELECT COUNT(*)::int AS total FROM task_attachments WHERE task_id = $1",
    [taskId]
  );
  return rows[0].total;
}

// The attachment plus its storage key, only if it belongs to the task.
async function findWithStorageKey(id, taskId) {
  const { rows } = await db.query(
    "SELECT * FROM task_attachments WHERE id = $1 AND task_id = $2",
    [id, taskId]
  );
  if (!rows[0]) return null;
  return { attachment: fromRow(rows[0]), storageKey: rows[0].storage_key };
}

async function create({ taskId, originalName, mimeType, sizeBytes, storageKey, uploadedBy }) {
  const { rows } = await db.query(
    `INSERT INTO task_attachments (task_id, original_name, mime_type, size_bytes, storage_key, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [taskId, originalName, mimeType, sizeBytes, storageKey, uploadedBy]
  );
  return fromRow(rows[0]);
}

// Deletes the record and returns its storage key, or null when not found.
async function remove(id, taskId) {
  const { rows } = await db.query(
    "DELETE FROM task_attachments WHERE id = $1 AND task_id = $2 RETURNING storage_key",
    [id, taskId]
  );
  return rows[0] ? rows[0].storage_key : null;
}

// Storage keys of files that will be orphaned when a task or event is deleted.
async function storageKeysForTask(taskId) {
  const { rows } = await db.query("SELECT storage_key FROM task_attachments WHERE task_id = $1", [taskId]);
  return rows.map((row) => row.storage_key);
}

async function storageKeysForEvent(eventId) {
  const { rows } = await db.query(
    `SELECT a.storage_key
     FROM task_attachments a
     JOIN event_tasks t ON t.id = a.task_id
     WHERE t.event_id = $1`,
    [eventId]
  );
  return rows.map((row) => row.storage_key);
}

module.exports = {
  MAX_ATTACHMENTS_PER_TASK,
  listForTask,
  countForTask,
  findWithStorageKey,
  create,
  remove,
  storageKeysForTask,
  storageKeysForEvent,
};
