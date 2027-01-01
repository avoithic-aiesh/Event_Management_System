const db = require("../config/db");
const { TASK_ASSIGNEE_ROLES } = require("../config/roles");
const AgendaItem = require("./AgendaItem");
const Budget = require("./Budget");

const TASK_STATUSES = ["BACKLOG", "IN_PROGRESS", "UNDER_REVIEW", "COMPLETED"];
const TASK_PRIORITIES = ["LOW", "MEDIUM", "HIGH"];

// Moves the assignee may make on their own board. Finishing work always goes
// through review: only an admin moves a task from UNDER_REVIEW to COMPLETED.
const ASSIGNEE_MOVES = Object.freeze({
  BACKLOG: ["IN_PROGRESS"],
  IN_PROGRESS: ["BACKLOG", "UNDER_REVIEW"],
  UNDER_REVIEW: ["IN_PROGRESS"],
  COMPLETED: [],
});

const REVIEW_DECISIONS = Object.freeze({
  APPROVE: "COMPLETED",
  REQUEST_CHANGES: "IN_PROGRESS",
});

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
    reviewNote: row.review_note ?? null,
    reviewedAt: row.reviewed_at ?? null,
  };
  if (row.event_title !== undefined) {
    out.eventTitle = row.event_title ?? null;
  }
  if (row.event_starts_at !== undefined) {
    out.eventStartsAt = row.event_starts_at ?? null;
  }
  if (row.creator_name !== undefined) {
    out.creatorName = row.creator_name ?? null;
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

// --- Assignee board ------------------------------------------------------------

const ASSIGNEE_SELECT = `
  SELECT t.*, e.title AS event_title, e.starts_at AS event_starts_at,
         u.full_name AS assignee_name, c.full_name AS creator_name,
         ${OVERDUE_SQL} AS is_overdue
  FROM event_tasks t
  JOIN events e ON e.id = t.event_id
  LEFT JOIN users u ON u.id = t.assigned_to
  LEFT JOIN users c ON c.id = t.created_by`;

// Tasks assigned to the user, for their board. Tasks of cancelled events are left out.
async function listForAssignee(userId, { eventId } = {}) {
  const params = [userId];
  const where = ["t.assigned_to = $1", "e.status <> 'CANCELLED'"];
  if (eventId) {
    params.push(eventId);
    where.push(`t.event_id = $${params.length}`);
  }
  const { rows } = await db.query(
    `${ASSIGNEE_SELECT}
     WHERE ${where.join(" AND ")}
     ORDER BY t.due_date ASC NULLS LAST,
              CASE t.priority WHEN 'HIGH' THEN 0 WHEN 'MEDIUM' THEN 1 ELSE 2 END,
              t.created_at ASC`,
    params
  );
  return rows.map(fromRow);
}

// One task, only when it is assigned to the user. Includes the event's status
// and organization so the caller can apply its rules.
async function findForAssignee(taskId, userId) {
  const { rows } = await db.query(
    `SELECT t.*, e.title AS event_title, e.starts_at AS event_starts_at,
            e.status AS event_status, e.organization_id,
            u.full_name AS assignee_name, c.full_name AS creator_name,
            ${OVERDUE_SQL} AS is_overdue
     FROM event_tasks t
     JOIN events e ON e.id = t.event_id
     LEFT JOIN users u ON u.id = t.assigned_to
     LEFT JOIN users c ON c.id = t.created_by
     WHERE t.id = $1 AND t.assigned_to = $2`,
    [taskId, userId]
  );
  if (!rows[0]) return null;
  return {
    task: fromRow(rows[0]),
    eventStatus: rows[0].event_status,
    organizationId: rows[0].organization_id,
  };
}

// Any task with its event's organization and status, for access checks by callers
// that are not tied to one event (comments, attachments, history).
async function findWithContext(taskId) {
  const { rows } = await db.query(
    `SELECT t.*, e.title AS event_title, e.starts_at AS event_starts_at,
            e.status AS event_status, e.organization_id,
            u.full_name AS assignee_name, c.full_name AS creator_name,
            ${OVERDUE_SQL} AS is_overdue
     FROM event_tasks t
     JOIN events e ON e.id = t.event_id
     LEFT JOIN users u ON u.id = t.assigned_to
     LEFT JOIN users c ON c.id = t.created_by
     WHERE t.id = $1`,
    [taskId]
  );
  if (!rows[0]) return null;
  return {
    task: fromRow(rows[0]),
    eventStatus: rows[0].event_status,
    organizationId: rows[0].organization_id,
  };
}

// Moves a task only if it is still in `from` and still assigned to the user, so two
// people changing the same task cannot overwrite each other. Returns null if not.
async function moveStatusForAssignee(taskId, userId, { from, to }) {
  const { rows } = await db.query(
    `UPDATE event_tasks
     SET status = $4::text, updated_at = now(),
         completed_at = CASE WHEN $4::text = 'COMPLETED' THEN COALESCE(completed_at, now()) ELSE NULL END
     WHERE id = $1 AND assigned_to = $2 AND status = $3::text
     RETURNING id`,
    [taskId, userId, from, to]
  );
  if (!rows[0]) return null;
  const found = await findForAssignee(taskId, userId);
  return found ? found.task : null;
}

// Records an admin's review of a submitted task. Only a task that is still
// UNDER_REVIEW can be reviewed; returns null otherwise.
async function review(taskId, eventId, { decision, note, reviewerId }) {
  const { rows } = await db.query(
    `UPDATE event_tasks
     SET status = $3::text, review_note = $4, reviewed_by = $5, reviewed_at = now(), updated_at = now(),
         completed_at = CASE WHEN $3::text = 'COMPLETED' THEN now() ELSE NULL END
     WHERE id = $1 AND event_id = $2 AND status = 'UNDER_REVIEW'
     RETURNING id`,
    [taskId, eventId, REVIEW_DECISIONS[decision], note, reviewerId]
  );
  if (!rows[0]) return null;
  return findById(rows[0].id, eventId);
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
    [TASK_ASSIGNEE_ROLES, organizationId]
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
  ASSIGNEE_MOVES,
  REVIEW_DECISIONS,
  listForAssignee,
  findForAssignee,
  findWithContext,
  moveStatusForAssignee,
  review,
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
