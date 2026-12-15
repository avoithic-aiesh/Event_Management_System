const express = require("express");
const router = express.Router();
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const httpError = require("../utils/httpError");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const Task = require("../models/Task");
const User = require("../models/User");
const Event = require("../models/Event");

/**
 * GET /api/tasks (cross-event)
 * Query params: status, assignedTo, overdue
 * Returns paginated/tasks list across all events
 */
router.get(
  "/",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    const { status, assignedTo, overdue } = req.query;
    let query = {};
    if (status) query.status = status;
    if (assignedTo) {
      if (!UUID_RE.test(assignedTo))
        throw httpError(400, "Invalid assignedTo id");
      const user = await User.findById(assignedTo);
      if (!user || user.status !== "ACTIVE")
        throw httpError(400, "assignedTo must be an existing ACTIVE user");
      query.assignedTo = assignedTo;
    }

    const { rows: tasks } = await db.query(
      "SELECT * FROM event_tasks WHERE " +
        Object.keys(query)
          .map((k, i) => k + " = $" + (i + 1))
          .join(" AND ") +
        " ORDER BY created_at DESC",
      Object.values(query)
    );

    // Fetch event titles and assignee names
    const enrichedTasks = await Promise.all(
      tasks.map(async (t) => {
        const eventTitle = t.event_id ? (await Event.findById(t.event_id))?.title || "" : "";
        const assigneeName =
          t.assignedTo && t.assigneeName
            ? t.assigneeName
            : t.assignedTo
            ? (await User.findById(t.assignedTo))?.fullName || null
            : null;
        return {
          ...t,
          eventTitle,
          assigneeName,
        };
      })
    );

    if (overdue === "true") {
      const today = new Date();
      const overdueTasks = enrichedTasks.filter(
        (t) => new Date(t.dueDate) < today && t.status !== "COMPLETED"
      );
      res.json({ tasks: overdueTasks });
    } else {
      res.json({ tasks: enrichedTasks });
    }
  }
);

/**
 * GET /api/tasks/workload (cross-event)
 * Returns workload summary per event
 */
router.get("/workload", verifyToken, authorizeRoles("ADMIN", "SUPER_ADMIN"), async (req, res) => {
  const { rows: tasks } = await db.query(
    "SELECT event_id, COUNT(*) as total, SUM(CASE WHEN status = 'BACKLOG' THEN 1 ELSE 0 END) as backlog, SUM(CASE WHEN status = 'IN_PROGRESS' THEN 1 ELSE 0 END) as in_progress, SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) as completed FROM event_tasks GROUP BY event_id"
  );

  const enriched = await Promise.all(
    tasks.map(async (t) => {
      const event = await Event.findById(t.event_id);
      return {
        event_id: t.event_id,
        title: event ? event.title : "Unknown Event",
        total: t.total,
        backlog: t.backlog,
        in_progress: t.in_progress,
        completed: t.completed,
      };
    })
  );

  res.json({ workload: enriched });
});

/**
 * GET /api/planning-summary
 * Returns planning summary: agenda count, budget overview, tasks overview
 */
router.get("/planning-summary", verifyToken, authorizeRoles("ADMIN", "SUPER_ADMIN"), async (req, res) => {
  // Get agenda count across all events
  const { rows: agendas } = await db.query(
    "SELECT COUNT(*) as count FROM event_agenda_items"
  );
  const agendaCount = agendas[0].count;

  // Get budget summary across all events
  const { rows: budgets } = await db.query(
    "SELECT event_id, total_budget, currency, SUM(total_budget) as total_budget_all FROM event_budgets"
  );
  const totalBudget = budgets.reduce((sum, b) => sum + (b.total_budget || 0), 0);
  const currencies = [...new Set(budgets.map((b) => b.currency).filter(Boolean))];

  // Get tasks overview across all events
  const { rows: tasks } = await db.query(
    "SELECT status, COUNT(*) as count FROM event_tasks GROUP BY status"
  );
  const taskCounts = {};
  const allStatuses = ["BACKLOG", "IN_PROGRESS", "COMPLETED"];
  allStatuses.forEach((s) => (taskCounts[s] = 0));
  tasks.forEach((t) => (taskCounts[t.status] = t.count));

  const totalTasks = Object.values(taskCounts).reduce((sum, c) => sum + c, 0);

  res.json({
    agendaCount,
    budget: {
      totalBudget,
      currencies,
    },
    tasks: {
      totalTasks,
      byStatus: taskCounts,
    },
  });
});

module.exports = router;