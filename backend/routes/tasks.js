const express = require("express");
const router = express.Router();
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const httpError = require("../utils/httpError");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const Task = require("../models/Task");
const User = require("../models/User");
const Event = require("../models/Event");

function checkEventId(req) {
  if (!UUID_RE.test(req.params.eventId)) throw httpError(400, "Invalid event id");
}

function checkTaskId(req) {
  if (!UUID_RE.test(req.params.taskId)) throw httpError(400, "Invalid task id");
}

// GET /api/events/:eventId/tasks
router.get(
  "/:eventId/tasks",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkId(req);
    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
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

module.exports = router;