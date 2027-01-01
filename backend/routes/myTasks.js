// The signed-in staff member's own task board. Mounted at /api/my-tasks.
//
// Employees and admins see the tasks assigned to them and move them along:
// to do -> in progress -> submitted for review. Approving (done) or sending a
// task back is an admin's review decision (see routes/tasks.js).
const router = require("express").Router();
const Task = require("../models/Task");
const TaskActivity = require("../models/TaskActivity");
const Notification = require("../models/Notification");
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { findTaskReviewer } = require("../services/taskPeople");
const { TASK_ASSIGNEE_ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.use(verifyToken, authorizeRoles(...TASK_ASSIGNEE_ROLES));

function checkTaskId(req) {
  if (!UUID_RE.test(req.params.taskId)) throw httpError(400, "Invalid task id");
}

// GET /api/my-tasks?eventId=  ->  { tasks }
router.get("/", async (req, res) => {
  const { eventId } = req.query;
  if (eventId !== undefined && !UUID_RE.test(String(eventId))) {
    throw httpError(400, "Invalid eventId");
  }
  const tasks = await Task.listForAssignee(req.user.id, { eventId });
  res.json({ tasks });
});

// GET /api/my-tasks/:taskId  ->  { task }
router.get("/:taskId", async (req, res) => {
  checkTaskId(req);
  const found = await Task.findForAssignee(req.params.taskId, req.user.id);
  if (!found) throw httpError(404, "Task not found");
  res.json({ task: found.task });
});

// PATCH /api/my-tasks/:taskId/status  { status }
// Allowed: BACKLOG -> IN_PROGRESS, IN_PROGRESS -> BACKLOG | UNDER_REVIEW,
// UNDER_REVIEW -> IN_PROGRESS (withdraw the submission).
router.patch("/:taskId/status", async (req, res) => {
  checkTaskId(req);
  const { status } = req.body || {};
  if (!Task.TASK_STATUSES.includes(status)) {
    throw httpError(400, `status must be one of: ${Task.TASK_STATUSES.join(", ")}`);
  }

  const found = await Task.findForAssignee(req.params.taskId, req.user.id);
  if (!found) throw httpError(404, "Task not found");
  const { task: current, eventStatus, organizationId } = found;

  if (eventStatus === "CANCELLED") throw httpError(409, "This event was cancelled");
  if (current.status === status) return res.json({ task: current });
  if (!Task.ASSIGNEE_MOVES[current.status].includes(status)) {
    throw httpError(
      409,
      status === "COMPLETED"
        ? "Submit the task for review. An admin marks it done after approving it"
        : `A task cannot move from ${current.status} to ${status} here`
    );
  }

  const task = await Task.moveStatusForAssignee(current.id, req.user.id, {
    from: current.status,
    to: status,
  });
  if (!task) {
    throw httpError(409, "This task was changed by someone else. Refresh to see the latest version");
  }

  await TaskActivity.recordSafely({
    taskId: task.id,
    actorId: req.user.id,
    action: TaskActivity.ACTIONS.STATUS_CHANGED,
    details: { from: current.status, to: status },
  });

  // The move is saved. A notification problem must never undo it.
  if (status === "UNDER_REVIEW") {
    try {
      const reviewer = await findTaskReviewer(task, organizationId);
      if (reviewer && reviewer.id !== req.user.id) {
        await Notification.create({
          userId: reviewer.id,
          eventId: task.eventId,
          message: `${req.user.fullName} submitted "${task.title}" for review.`,
        });
      }
    } catch (err) {
      console.warn("Could not notify the reviewer:", err.message);
    }
  }

  res.json({ task });
});

module.exports = router;
