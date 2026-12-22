const db = require("../config/db");
const { ADMIN_ROLES } = require("../config/roles");
const AgendaItem = require("./AgendaItem");
const Budget = require("./Budget");

const TASK_STATUSES = ["BACKLOG", "IN_PROGRESS", "UNDER_REVIEW", "COMPLETED"];
const TASK_PRIORITIES = ["LOW", "MEDIUM", "HIGH"];

const OVERDUE_SQL =
  "(t.due_date IS NOT NULL AND t.due_date < CURRENT_DATE AND t.status <> 'COMPLETED')";

function fromRow(row) {
  if (!row) return null;
  const out = {
    id: row.id,
    eventId: row.event_id,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    assignedTo: row.assigned_to ?? null,
    assigneeName: row.assignee_name ?? null,
    dueDate: row.due_date ?? null,
    isOverdue: Boolean(row.is_overdue),
    createdBy: row.created_by ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at ?? null,
  };
  if (row.event_title !== undefined) {
    out.eventTitle = row.event_title ?? null;
  }
  return out;
}

async function listByEvent(eventId, { status, assignedTo, overdue } = {}) {
  const where = ["t.event_id = $1"];
  const params = [eventId];

  if (status) {
    params.push(status);
    where.push(`t.status = $${params.length}`);
  }
  if (assignedTo) {
    params.push(assignedTo);
    where.push(`t.assigned_to = $${params.length}`);
  }
  if (overdue === true) {
    where.push(OVERDUE_SQL);
  }

  const { rows } = await db.query(
    `SELECT t.*, u.full_name AS assignee_name, ${OVERDUE_SQL} AS is_overdue
     FROM event_tasks t
     LEFT JOIN users u ON u.id = t.assigned_to
     WHERE ${where.join(" AND ")}
     ORDER BY t.created_at DESC`,
    params
  );
  return rows.map(fromRow);
}

async function listAll({ eventId, assignedTo, status, overdue, organizationId } = {}) {
  const where = [];
  const params = [];

  if (organizationId) {
    params.push(organizationId);
    where.push(`e.organization_id = $${params.length}`);
  }
  if (eventId) {
    params.push(eventId);
    where.push(`t.event_id = $${params.length}`);
  }
  if (assignedTo) {
    params.push(assignedTo);
    where.push(`t.assigned_to = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`t.status = $${params.length}`);
  }
  if (overdue === true) {
    where.push(OVERDUE_SQL);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

  const { rows } = await db.query(
    `SELECT t.*, e.title AS event_title, u.full_name AS assignee_name, ${OVERDUE_SQL} AS is_overdue
     FROM event_tasks t
     JOIN events e ON e.id = t.event_id
     LEFT JOIN users u ON u.id = t.assigned_to
     ${whereSql}
     ORDER BY t.created_at DESC`,
    params
  );
  return rows.map(fromRow);
}

async function findById(taskId, eventId) {
  const where = eventId ? "t.id = $1 AND t.event_id = $2" : "t.id = $1";
  const params = eventId ? [taskId, eventId] : [taskId];
  const { rows } = await db.query(
    `SELECT t.*, u.full_name AS assignee_name, ${OVERDUE_SQL} AS is_overdue
     FROM event_tasks t
     LEFT JOIN users u ON u.id = t.assigned_to
     WHERE ${where}`,
    params
  );
  return fromRow(rows[0]);
}

async function create({
  eventId,
  title,
  description = "",
  status = "BACKLOG",
  priority = "MEDIUM",
  assignedTo = null,
  dueDate = null,
  createdBy = null,
}) {
  const completedAtSql = status === "COMPLETED" ? "now()" : "NULL";
  const { rows } = await db.query(
    `INSERT INTO event_tasks
       (event_id, title, description, status, priority, assigned_to, due_date, created_by, completed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ${completedAtSql})
     RETURNING id`,
    [eventId, title, description, status, priority, assignedTo, dueDate, createdBy]
  );
  return findById(rows[0].id, eventId);
}

const UPDATABLE = {
  title: "title",
  description: "description",
  status: "status",
  priority: "priority",
  assignedTo: "assigned_to",
  dueDate: "due_date",
};

async function update(taskId, eventId, changes) {
  const keys = Object.keys(changes).filter((k) => k in UPDATABLE);
  if (keys.length === 0) return findById(taskId, eventId);

  const sets = keys.map((k, i) => `${UPDATABLE[k]} = $${i + 3}`);
  if (changes.status !== undefined) {
    sets.push(
      changes.status === "COMPLETED"
        ? "completed_at = COALESCE(completed_at, now())"
        : "completed_at = NULL"
    );
  }
  sets.push("updated_at = now()");

  const { rows } = await db.query(
    `UPDATE event_tasks SET ${sets.join(", ")} WHERE id = $1 AND event_id = $2 RETURNING id`,
    [taskId, eventId, ...keys.map((k) => changes[k])]
  );
  if (!rows[0]) return null;
  return findById(rows[0].id, eventId);
}

async function remove(taskId, eventId) {
  const { rowCount } = await db.query(
    "DELETE FROM event_tasks WHERE id = $1 AND event_id = $2",
    [taskId, eventId]
  );
  return rowCount > 0;
}

async function getProgress(eventId) {
  const { rows } = await db.query(
    `SELECT
       COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE status = 'BACKLOG')::int AS backlog,
       COUNT(*) FILTER (WHERE status = 'IN_PROGRESS')::int AS in_progress,
       COUNT(*) FILTER (WHERE status = 'UNDER_REVIEW')::int AS under_review,
       COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed,
       COUNT(*) FILTER (WHERE due_date IS NOT NULL AND due_date < CURRENT_DATE AND status <> 'COMPLETED')::int AS overdue
     FROM event_tasks
     WHERE event_id = $1`,
    [eventId]
  );

  const row = rows[0];
  const total = Number(row.total);
  const completed = Number(row.completed);
  const percentComplete = total > 0 ? Math.round((completed / total) * 100) : 0;

  return {
    total,
    byStatus: {
      BACKLOG: Number(row.backlog),
      IN_PROGRESS: Number(row.in_progress),
      UNDER_REVIEW: Number(row.under_review),
      COMPLETED: completed,
    },
    completed,
    percentComplete,
    overdue: Number(row.overdue),
  };
}

async function workload(organizationId) {
  const { rows } = await db.query(
    `SELECT
       u.id AS user_id,
       u.full_name,
       COUNT(t.id) FILTER (WHERE t.status <> 'COMPLETED')::int AS open,
       COUNT(t.id) FILTER (WHERE t.due_date IS NOT NULL AND t.due_date < CURRENT_DATE AND t.status <> 'COMPLETED')::int AS overdue,
       COUNT(t.id) FILTER (WHERE t.status = 'COMPLETED')::int AS completed
     FROM users u
     LEFT JOIN event_tasks t ON t.assigned_to = u.id
     WHERE u.status = 'ACTIVE' AND u.role = ANY($1) AND u.organization_id = $2
     GROUP BY u.id, u.full_name
     ORDER BY open DESC, u.full_name ASC`,
    [ADMIN_ROLES, organizationId]
  );

  return rows.map((row) => ({
    userId: row.user_id,
    fullName: row.full_name,
    open: Number(row.open),
    overdue: Number(row.overdue),
    completed: Number(row.completed),
  }));
}

async function getPlanningSummary(eventId) {
  const [agendaCount, budgetResult, tasks] = await Promise.all([
    AgendaItem.countByEvent(eventId),
    Budget.getBudgetWithSummary(eventId),
    getProgress(eventId),
  ]);

  return {
    agendaCount,
    budget: budgetResult.summary,
    tasks,
  };
}

module.exports = {
  TASK_STATUSES,
  TASK_PRIORITIES,
  listByEvent,
  listAll,
  findById,
  create,
  update,
  remove,
  getProgress,
  workload,
  getPlanningSummary,
};
