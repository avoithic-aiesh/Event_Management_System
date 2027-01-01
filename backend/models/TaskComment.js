const db = require("../config/db");

const MAX_COMMENT_LENGTH = 2000;

function fromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    taskId: row.task_id,
    authorId: row.author_id ?? null,
    authorName: row.author_name ?? null,
    authorRole: row.author_role ?? null,
    body: row.body,
    createdAt: row.created_at,
  };
}

const SELECT = `
  SELECT c.*, u.full_name AS author_name, u.role AS author_role
  FROM task_comments c
  LEFT JOIN users u ON u.id = c.author_id`;

async function listForTask(taskId) {
  const { rows } = await db.query(`${SELECT} WHERE c.task_id = $1 ORDER BY c.created_at ASC`, [taskId]);
  return rows.map(fromRow);
}

async function findById(id, taskId) {
  const { rows } = await db.query(`${SELECT} WHERE c.id = $1 AND c.task_id = $2`, [id, taskId]);
  return fromRow(rows[0]);
}

async function create({ taskId, authorId, body }) {
  const { rows } = await db.query(
    "INSERT INTO task_comments (task_id, author_id, body) VALUES ($1, $2, $3) RETURNING id",
    [taskId, authorId, body]
  );
  return findById(rows[0].id, taskId);
}

async function remove(id, taskId) {
  const { rowCount } = await db.query("DELETE FROM task_comments WHERE id = $1 AND task_id = $2", [id, taskId]);
  return rowCount > 0;
}

module.exports = { MAX_COMMENT_LENGTH, listForTask, findById, create, remove };
