const express = require("express");
const router = express.Router();
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { requireAdminOrg } = require("../middleware/orgAccess");
const { ADMIN_ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");
const Task = require("../models/Task");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const adminOnly = [verifyToken, authorizeRoles(...ADMIN_ROLES)];

// GET /api/tasks  (scoped to caller's organization)
router.get("/", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const { eventId, assignedTo, status, overdue } = req.query;

  if (eventId !== undefined && !UUID_RE.test(String(eventId))) {
    throw httpError(400, "Invalid eventId");
  }
  if (assignedTo !== undefined && !UUID_RE.test(String(assignedTo))) {
    throw httpError(400, "Invalid assignedTo id");
  }
  if (status !== undefined && !Task.TASK_STATUSES.includes(status)) {
    throw httpError(400, `status must be one of: ${Task.TASK_STATUSES.join(", ")}`);
  }

  const tasks = await Task.listAll({
    organizationId: orgId,
    eventId,
    assignedTo,
    status,
    overdue: overdue === "true",
  });

  res.json({ tasks });
});

// GET /api/tasks/workload  (scoped to caller's organization)
router.get("/workload", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const workload = await Task.workload(orgId);
  res.json({ workload });
});

module.exports = router;
