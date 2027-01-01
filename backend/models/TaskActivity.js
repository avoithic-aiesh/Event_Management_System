const db = require("../config/db");

const ACTIONS = Object.freeze({
  CREATED: "CREATED",
  ASSIGNED: "ASSIGNED",
  STATUS_CHANGED: "STATUS_CHANGED",
  UPDATED: "UPDATED",
  REVIEW_APPROVED: "REVIEW_APPROVED",
  CHANGES_REQUESTED: "CHANGES_REQUESTED",
  ATTACHMENT_ADDED: "ATTACHMENT_ADDED",
  ATTACHMENT_REMOVED: "ATTACHMENT_REMOVED",
});

function fromRow(row) {
  return {
    id: row.id,
    taskId: row.task_id,
    actorId: row.actor_id ?? null,
    actorName: row.actor_name ?? null,
    action: row.action,
    details: row.details || {},
    createdAt: row.created_at,
  };
}

async function record({ taskId, actorId, action, details = {} }) {
  await db.query(
    "INSERT INTO task_activity (task_id, actor_id, action, details) VALUES ($1, $2, $3, $4)",
    [taskId, actorId, action, details]
  );
}

// History is a record of what already happened: if writing it fails, the change
// itself stands. The failure is logged so it can be investigated.
async function recordSafely(entry) {
  try {
    await record(entry);
  } catch (err) {
    console.warn(`Could not record task activity (${entry.action}):`, err.message);
  }
}

async function listForTask(taskId) {
  const { rows } = await db.query(
    `SELECT a.*, u.full_name AS actor_name
     FROM task_activity a
     LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.task_id = $1
     ORDER BY a.created_at ASC`,
    [taskId]
  );
  return rows.map(fromRow);
}

module.exports = { ACTIONS, record, recordSafely, listForTask };
