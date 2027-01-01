const Task = require("../models/Task");
const { ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Loads a task the user may see: they are its assignee, or an admin of the
// organization that runs its event. Anyone else gets 404, so task ids of
// other organizations are not revealed.
// Returns { task, organizationId, eventStatus, isAdmin }.
async function loadTaskForUser(taskId, user) {
  if (!UUID_RE.test(String(taskId))) throw httpError(400, "Invalid task id");
  const found = await Task.findWithContext(taskId);
  if (!found) throw httpError(404, "Task not found");

  const isAdmin = user.role === ROLES.ADMIN && user.organizationId === found.organizationId;
  const isAssignee = found.task.assignedTo === user.id;
  if (!isAdmin && !isAssignee) throw httpError(404, "Task not found");

  return { ...found, isAdmin };
}

// Comments and files cannot be added to tasks of a cancelled event.
function assertTaskWritable(context) {
  if (context.eventStatus === "CANCELLED") throw httpError(409, "This event was cancelled");
}

module.exports = { loadTaskForUser, assertTaskWritable };
