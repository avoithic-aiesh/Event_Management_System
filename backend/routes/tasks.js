const express = require("express");
const router = express.Router();
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const httpError = require("../utils/httpError");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const Task = require("../models/Task");
const User = require("../models/User");

// GET /api/events/:eventId/tasks
router.get(
  "/:eventId/tasks",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkId(req);
    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

    const { status, assignedTo, overdue } = req.query;
    let query = { eventId: req.params.eventId };
    if (status) query.status = status;
    if (assignedTo) query.assignedTo = assignedTo;

    const tasks = await Task.listByEvent(req.params.eventId, {
      status,
      assignedTo,
    });

    if (overdue === "true") {
      const today = new Date();
      const overdueTasks = tasks.filter(
        (t) => new Date(t.dueDate) < today && t.status !== "COMPLETED"
      );
      res.json({ tasks: overdueTasks });
    } else {
      res.json({ tasks });
    }
  }
);

// POST /api/events/:eventId/tasks
router.post(
  "/:eventId/tasks",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkId(req);
    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

    const { title, description, status, priority, assignedTo, dueDate } = req.body || {};

    if (!title || title.trim().length === 0) throw httpError(400, "Title is required");
    if (title.trim().length > 150) throw httpError(400, "Title must be at most 150 characters");

    const statusVal = status && ["BACKLOG", "IN_PROGRESS", "UNDER_REVIEW", "COMPLETED"].includes(status) ? status : "BACKLOG";
    const priorityVal = priority && ["LOW", "MEDIUM", "HIGH"].includes(priority) ? priority : "MEDIUM";

    // Validate assignedTo is an existing active user
    let assignedUser = null;
    if (assignedTo) {
      if (!UUID_RE.test(assignedTo)) throw httpError(400, "Invalid assignedTo id");
      const user = await User.findById(assignedTo);
      if (!user || user.status !== "ACTIVE") throw httpError(400, "assignedTo must be an existing ACTIVE user");
      assignedUser = assignedTo;
    }

    const task = await Task.create({
      eventId: req.params.eventId,
      title: title.trim(),
      description: description || "",
      status: statusVal,
      priority: priorityVal,
      assignedTo,
      dueDate: dueDate || null,
    });

    res.status(201).json({ task });
  }
);

// PATCH /api/events/:eventId/tasks/:taskId
router.patch(
  "/:eventId/tasks/:taskId",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkId(req);
    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

    const { taskId } = req.params;
    const { title, description, status, priority, assignedTo, dueDate } = req.body || {};

    const updateData = {};
    if (title !== undefined && title.trim()) updateData.title = title.trim();
    if (description !== undefined) updateData.description = description;
    if (status !== undefined) updateData.status = status;
    if (priority !== undefined) updateData.priority = priority;
    if (assignedTo !== undefined) {
      if (assignedTo === null) {
        updateData.assignedTo = null;
      } else if (UUID_RE.test(assignedTo)) {
        const user = await User.findById(assignedTo);
        if (!user || user.status !== "ACTIVE") throw httpError(400, "assignedTo must be an existing ACTIVE user");
        updateData.assignedTo = assignedTo;
      } else {
        throw httpError(400, "Invalid assignedTo id");
      }
    }
    if (dueDate !== undefined) updateData.dueDate = dueDate;

    // Set completed_at when status becomes COMPLETED, clear otherwise
    if (updateData.status === "COMPLETED") updateData.completedAt = "now()";
    else updateData.completedAt = null;

    const updated = await Task.update(taskId, updateData);
    if (!updated) throw httpError(404, "Task not found");
    res.json({ task: updated });
  }
);

// DELETE /api/events/:eventId/tasks/:taskId
router.delete(
  "/:eventId/tasks/:taskId",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkId(req);
    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

    const { taskId } = req.params;
    const deleted = await Task.remove(taskId);
    if (!deleted) throw httpError(404, "Task not found");
    res.status(204).end();
  }
);

// GET /api/tasks?status=&assignedTo=&overdue=true (cross-event)
router.get("/", verifyToken, authorizeRoles("ADMIN", "SUPER_ADMIN"), async (req, res) => {
  const { status, assignedTo, overdue } = req.query;
  let query = {};
  if (status) query.status = status;
  if (assignedTo) query.assignedTo = assignedTo;

const { rows: tasks } = await db.query(
  "SELECT * FROM event_tasks" +
    (Object.keys(query).length > 0
      ? " WHERE " +
        Object.keys(query)
          .map((k, i) => k + " = $" + (i + 1))
          .join(" AND ")
      : "") +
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
});

// GET /api/tasks/workload (cross-event)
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

module.exports = router;