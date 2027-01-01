const express = require("express");
const router = express.Router();
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { assertEventInOrg } = require("../middleware/orgAccess");
const { ADMIN_ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");
const Event = require("../models/Event");
const Task = require("../models/Task");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const adminOnly = [verifyToken, authorizeRoles(...ADMIN_ROLES)];

function checkEventId(req) {
  if (!UUID_RE.test(req.params.eventId)) throw httpError(400, "Invalid event id");
}

// GET /api/events/:eventId/progress
router.get("/:eventId/progress", ...adminOnly, async (req, res) => {
  checkEventId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);

  const progress = await Task.getProgress(req.params.eventId);
  res.json({ progress });
});

// GET /api/events/:eventId/planning-summary
router.get("/:eventId/planning-summary", ...adminOnly, async (req, res) => {
  checkEventId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);

  const summary = await Task.getPlanningSummary(req.params.eventId);
  res.json({ summary });
});

module.exports = router;
