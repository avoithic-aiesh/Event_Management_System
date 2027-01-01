const db = require("../config/db");

// Append-only log of platform actions. Entries are never updated or deleted.

const ACTIONS = Object.freeze({
  ORGANIZATION_VERIFICATION_CHANGED: "ORGANIZATION_VERIFICATION_CHANGED",
  ORGANIZATION_VERIFICATION_SUBMITTED: "ORGANIZATION_VERIFICATION_SUBMITTED",
  USER_STATUS_CHANGED: "USER_STATUS_CHANGED",
});

const TARGET_TYPES = Object.freeze({
  ORGANIZATION: "ORGANIZATION",
  USER: "USER",
});

function fromRow(row) {
  return {
    id: row.id,
    actorId: row.actor_id ?? null,
    actorName: row.actor_name ?? null,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    details: row.details ?? {},
    createdAt: row.created_at,
  };
}

// Records one entry. Pass a transaction client as `executor` so the entry is
// saved together with the change it describes.
async function record({ actorId, action, targetType, targetId, details = {} }, executor = db) {
  await executor.query(
    `INSERT INTO audit_log (actor_id, action, target_type, target_id, details)
     VALUES ($1, $2, $3, $4, $5)`,
    [actorId, action, targetType, targetId, details]
  );
}

// Most recent entries about one target, newest first.
async function listForTarget(targetType, targetId, { limit = 50 } = {}) {
  const { rows } = await db.query(
    `SELECT a.*, u.full_name AS actor_name
     FROM audit_log a
     LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.target_type = $1 AND a.target_id = $2
     ORDER BY a.created_at DESC
     LIMIT $3`,
    [targetType, targetId, limit]
  );
  return rows.map(fromRow);
}

module.exports = { ACTIONS, TARGET_TYPES, record, listForTarget };
