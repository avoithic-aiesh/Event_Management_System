const express = require("express");
const router = express.Router();
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { assertEventInOrg } = require("../middleware/orgAccess");
const { ADMIN_ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");
const Task = require("../models/Task");
const User = require("../models/User");
const Event = require("../models/Event");
const Notification = require("../models/Notification");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const adminOnly = [verifyToken, authorizeRoles(...ADMIN_ROLES)];

function checkEventId(req) {
  if (!UUID_RE.test(req.params.eventId)) throw httpError(400, "Invalid event id");
}

function checkTaskId(req) {
  if (!UUID_RE.test(req.params.taskId)) throw httpError(400, "Invalid task id");
}

async function validateAssignee(assignedTo, orgId) {
  if (assignedTo === undefined) return undefined;
  if (assignedTo === null || assignedTo === "") return null;
  if (typeof assignedTo !== "string" || !UUID_RE.test(assignedTo)) {
    throw httpError(400, "Invalid assignedTo id");
  }
  const user = await User.findById(assignedTo);
  if (
    !user ||
    user.status !== "ACTIVE" ||
    !ADMIN_ROLES.includes(user.role) ||
    user.organizationId !== orgId
  ) {
    throw httpError(400, "assignedTo must be an ACTIVE admin user in your organization");
  }
  return assignedTo;
}

function parseDueDate(dueDate) {
  if (dueDate === undefined) return undefined;
  if (dueDate === null || dueDate === "") return null;
  if (typeof dueDate !== "string" || !DATE_RE.test(dueDate)) {
    throw httpError(400, "dueDate must be YYYY-MM-DD format");
  }
  return dueDate;
}

// GET /api/events/:eventId/tasks
router.get("/:eventId/tasks", ...adminOnly, async (req, res) => {
  checkEventId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);

  const { status, assignedTo, overdue } = req.query;
  if (status !== undefined && !Task.TASK_STATUSES.includes(status)) {
    throw httpError(400, `status must be one of: ${Task.TASK_STATUSES.join(", ")}`);
  }
  if (assignedTo !== undefined && !UUID_RE.test(String(assignedTo))) {
    throw httpError(400, "Invalid assignedTo id");
  }

  const tasks = await Task.listByEvent(req.params.eventId, {
    status,
    assignedTo,
    overdue: overdue === "true",
  });
  res.json({ tasks });
});

// POST /api/events/:eventId/tasks
router.post("/:eventId/tasks", ...adminOnly, async (req, res) => {
  checkEventId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

  const { title, description, status, priority, assignedTo, dueDate } = req.body || {};

  if (typeof title !== "string" || title.trim().length === 0) {
    throw httpError(400, "Title is required");
  }
  if (title.trim().length > 150) {
    throw httpError(400, "Title must be at most 150 characters");
  }
  if (description !== undefined && typeof description !== "string") {
    throw httpError(400, "Description must be text");
  }

  const statusVal = status === undefined ? "BACKLOG" : status;
  if (!Task.TASK_STATUSES.includes(statusVal)) {
    throw httpError(400, `status must be one of: ${Task.TASK_STATUSES.join(", ")}`);
  }

  const priorityVal = priority === undefined ? "MEDIUM" : priority;
  if (!Task.TASK_PRIORITIES.includes(priorityVal)) {
    throw httpError(400, `priority must be one of: ${Task.TASK_PRIORITIES.join(", ")}`);
  }

  const validatedAssignee = await validateAssignee(assignedTo, event.organizationId);
  const parsedDueDate = parseDueDate(dueDate);

  const task = await Task.create({
    eventId: req.params.eventId,
    title: title.trim(),
    description: description ? description.trim() : "",
    status: statusVal,
    priority: priorityVal,
    assignedTo: validatedAssignee ?? null,
    dueDate: parsedDueDate ?? null,
    createdBy: req.user.id,
  });

  if (task.assignedTo) {
    await Notification.create({
      userId: task.assignedTo,
      eventId: event.id,
      message: `Task assigned for "${event.title}": ${task.title}`,
    }).catch(() => {});
  }

  res.status(201).json({ task });
});

// PATCH /api/events/:eventId/tasks/:taskId
router.patch("/:eventId/tasks/:taskId", ...adminOnly, async (req, res) => {
  checkEventId(req);
  checkTaskId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

  const { title, description, status, priority, assignedTo, dueDate } = req.body || {};
  const updateData = {};

  if (title !== undefined) {
    if (typeof title !== "string" || title.trim().length === 0) {
      throw httpError(400, "Title cannot be empty");
    }
    if (title.trim().length > 150) {
      throw httpError(400, "Title must be at most 150 characters");
    }
    updateData.title = title.trim();
  }
  if (description !== undefined) {
    if (typeof description !== "string") throw httpError(400, "Description must be text");
    updateData.description = description.trim();
  }
  if (status !== undefined) {
    if (!Task.TASK_STATUSES.includes(status)) {
      throw httpError(400, `status must be one of: ${Task.TASK_STATUSES.join(", ")}`);
    }
    updateData.status = status;
  }
  if (priority !== undefined) {
    if (!Task.TASK_PRIORITIES.includes(priority)) {
      throw httpError(400, `priority must be one of: ${Task.TASK_PRIORITIES.join(", ")}`);
    }
    updateData.priority = priority;
  }
  if (assignedTo !== undefined) {
    updateData.assignedTo = await validateAssignee(assignedTo, event.organizationId);
  }
  if (dueDate !== undefined) {
    updateData.dueDate = parseDueDate(dueDate);
  }

  const updated = await Task.update(req.params.taskId, req.params.eventId, updateData);
  if (!updated) throw httpError(404, "Task not found");

  res.json({ task: updated });
});

// DELETE /api/events/:eventId/tasks/:taskId
router.delete("/:eventId/tasks/:taskId", ...adminOnly, async (req, res) => {
  checkEventId(req);
  checkTaskId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

  const deleted = await Task.remove(req.params.taskId, req.params.eventId);
  if (!deleted) throw httpError(404, "Task not found");

  res.status(204).end();
});

module.exports = router;
