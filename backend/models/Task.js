const db = require('../config/db');

function fromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    eventId: row.event_id,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    assignedTo: row.assigned_to,
    assigneeName: row.assignee_name,
    dueDate: row.due_date,
    isOverdue: row.is_overdue,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

async function listByEvent(eventId, { status, assignedTo } = {}) {
  const where = [];
  const params = [eventId];

  if (status) {
    where.push("status = $" + (params.length + 1));
    params.push(status);
  }
  if (assignedTo) {
    where.push("assigned_to = $" + (params.length + 1));
    params.push(assignedTo);
  }

  const whereSql = where.length ? "WHERE " + where.join(" AND ") : "";
  const { rows } = await db.query(
    "SELECT * FROM event_tasks WHERE event_id = $1 " + whereSql + " ORDER BY created_at DESC",
    params
  );
  return rows.map(fromRow);
}

async function create({ eventId, title, description, status, priority, assignedTo, dueDate }) {
  const { rows } = await db.query(
    "INSERT INTO event_tasks (event_id, title, description, status, priority, assigned_to, due_date, created_at, updated_at, completed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now(), NULL) RETURNING *",
    [eventId, title, description || "", status || "BACKLOG", priority || "MEDIUM", assignedTo || null, dueDate || null]
  );
  return fromRow(rows[0]);
}

async function update(taskId, changes) {
  const fields = [];
  const params = [taskId];
  let p = 2;

  if (changes.title !== undefined) {
    fields.push("title = $" + p);
    params.push(changes.title);
    p++;
  }
  if (changes.description !== undefined) {
    fields.push("description = $" + p);
    params.push(changes.description);
    p++;
  }
  if (changes.status !== undefined) {
    fields.push("status = $" + p);
    params.push(changes.status);
    p++;
  }
  if (changes.priority !== undefined) {
    fields.push("priority = $" + p);
    params.push(changes.priority);
    p++;
  }
  if (changes.assignedTo !== undefined) {
    fields.push("assigned_to = $" + p);
    params.push(changes.assignedTo);
    p++;
  }
  if (changes.dueDate !== undefined) {
    fields.push("due_date = $" + p);
    params.push(changes.dueDate);
    p++;
  }

  // Set completed_at when status becomes COMPLETED, clear otherwise
  if (changes.status === "COMPLETED") {
    fields.push("completed_at = now()");
  } else {
    fields.push("completed_at = NULL");
  }

  const sql = "UPDATE event_tasks SET " + fields.join(", ") + " WHERE id = $1 RETURNING *";
  const { rows } = await db.query(sql, params);
  return fromRow(rows[0]);
}

async function remove(taskId) {
  const { rowCount } = await db.query("DELETE FROM event_tasks WHERE id = $1", [taskId]);
  return rowCount > 0;
}

async function getProgress(eventId) {
  const { rows: tasks } = await db.query("SELECT * FROM event_tasks WHERE event_id = $1", [eventId]);
  const total = tasks.length;
  const byStatus = { BACKLOG: 0, IN_PROGRESS: 0, UNDER_REVIEW: 0, COMPLETED: 0 };
  let completed = 0;
  let overdue = 0;
  const today = new Date();

  tasks.forEach((task) => {
    byStatus[task.status]++;
    if (task.status === "COMPLETED") completed++;
    if (task.dueDate && new Date(task.dueDate) < today && task.status !== "COMPLETED") overdue++;
  });

  const percentComplete = total > 0 ? Math.round((completed / total) * 100) : 0;

  return {
    total,
    byStatus,
    completed,
    percentComplete,
    overdue,
  };
}

module.exports = { listByEvent, create, update, remove, getProgress, getCrossEventTasks, getPlanningSummary };