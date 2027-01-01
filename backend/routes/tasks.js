const express = require("express");
const router = express.Router();
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { assertEventInOrg } = require("../middleware/orgAccess");
const { ADMIN_ROLES, TASK_ASSIGNEE_ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");
const Task = require("../models/Task");
const TaskActivity = require("../models/TaskActivity");
const TaskAttachment = require("../models/TaskAttachment");
const fileStorage = require("../services/fileStorage");
const User = require("../models/User");
const Event = require("../models/Event");
const Notification = require("../models/Notification");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const REVIEW_NOTE_MAX = 500;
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
    !TASK_ASSIGNEE_ROLES.includes(user.role) ||
    user.organizationId !== orgId
  ) {
    throw httpError(400, "assignedTo must be an active admin or employee in your organization");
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

// Fields whose edits are recorded as a plain "updated" entry in the history.
const DETAIL_FIELDS = ["title", "description", "priority", "dueDate"];

function sameValue(a, b) {
  const norm = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ?? null);
  return String(norm(a)) === String(norm(b));
}

// History entries describing what an admin's edit changed.
function activityForEdit(previous, updated, actorId) {
  const entries = [];
  if (previous.status !== updated.status) {
    entries.push({ action: TaskActivity.ACTIONS.STATUS_CHANGED, details: { from: previous.status, to: updated.status } });
  }
  if (previous.assignedTo !== updated.assignedTo) {
    entries.push({
      action: TaskActivity.ACTIONS.ASSIGNED,
      details: { from: previous.assigneeName, to: updated.assigneeName },
    });
  }
  const fields = DETAIL_FIELDS.filter((field) => !sameValue(previous[field], updated[field]));
  if (fields.length > 0) entries.push({ action: TaskActivity.ACTIONS.UPDATED, details: { fields } });
  return entries.map((entry) => ({ ...entry, taskId: updated.id, actorId }));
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

  await TaskActivity.recordSafely({
    taskId: task.id,
    actorId: req.user.id,
    action: TaskActivity.ACTIONS.CREATED,
    details: { assignee: task.assigneeName, status: task.status },
  });

  if (task.assignedTo && task.assignedTo !== req.user.id) {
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

  const previous = await Task.findById(req.params.taskId, req.params.eventId);
  if (!previous) throw httpError(404, "Task not found");

  const updated = await Task.update(req.params.taskId, req.params.eventId, updateData);
  if (!updated) throw httpError(404, "Task not found");

  for (const entry of activityForEdit(previous, updated, req.user.id)) {
    await TaskActivity.recordSafely(entry);
  }

  // Tell a newly assigned person (not someone assigning a task to themselves).
  if (updated.assignedTo && updated.assignedTo !== previous.assignedTo && updated.assignedTo !== req.user.id) {
    await Notification.create({
      userId: updated.assignedTo,
      eventId: event.id,
      message: `Task assigned for "${event.title}": ${updated.title}`,
    }).catch(() => {});
  }

  res.json({ task: updated });
});

// POST /api/events/:eventId/tasks/:taskId/review  { decision: "APPROVE" | "REQUEST_CHANGES", note? }
// Decides on a task the assignee submitted. Approving marks it done; requesting
// changes sends it back to in progress and needs a note for the assignee.
router.post("/:eventId/tasks/:taskId/review", ...adminOnly, async (req, res) => {
  checkEventId(req);
  checkTaskId(req);

  const { decision, note } = req.body || {};
  if (!Object.keys(Task.REVIEW_DECISIONS).includes(decision)) {
    throw httpError(400, "decision must be APPROVE or REQUEST_CHANGES");
  }
  if (note !== undefined && note !== null && typeof note !== "string") {
    throw httpError(400, "Note must be text");
  }
  const trimmedNote = (note || "").trim();
  if (decision === "REQUEST_CHANGES" && trimmedNote.length < 5) {
    throw httpError(400, "Tell the assignee what to change (at least 5 characters)");
  }
  if (trimmedNote.length > REVIEW_NOTE_MAX) {
    throw httpError(400, `Note must be ${REVIEW_NOTE_MAX} characters or fewer`);
  }

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

  const current = await Task.findById(req.params.taskId, req.params.eventId);
  if (!current) throw httpError(404, "Task not found");

  const task = await Task.review(current.id, event.id, {
    decision,
    note: trimmedNote || null,
    reviewerId: req.user.id,
  });
  if (!task) {
    throw httpError(409, "Only a task that is waiting for review can be reviewed. Refresh to see its current status");
  }

  await TaskActivity.recordSafely({
    taskId: task.id,
    actorId: req.user.id,
    action:
      decision === "APPROVE" ? TaskActivity.ACTIONS.REVIEW_APPROVED : TaskActivity.ACTIONS.CHANGES_REQUESTED,
    details: trimmedNote ? { note: trimmedNote } : {},
  });

  if (task.assignedTo && task.assignedTo !== req.user.id) {
    await Notification.create({
      userId: task.assignedTo,
      eventId: event.id,
      message:
        decision === "APPROVE"
          ? `"${task.title}" was approved and marked done.`
          : `Changes requested on "${task.title}": ${trimmedNote}`,
    }).catch(() => {});
  }

  res.json({ task });
});

// DELETE /api/events/:eventId/tasks/:taskId
router.delete("/:eventId/tasks/:taskId", ...adminOnly, async (req, res) => {
  checkEventId(req);
  checkTaskId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

  // Attachment files are removed after the task (and its records) are gone.
  const storageKeys = await TaskAttachment.storageKeysForTask(req.params.taskId);
  const deleted = await Task.remove(req.params.taskId, req.params.eventId);
  if (!deleted) throw httpError(404, "Task not found");
  await Promise.all(storageKeys.map((key) => fileStorage.remove(key).catch(() => {})));

  res.status(204).end();
});

module.exports = router;
