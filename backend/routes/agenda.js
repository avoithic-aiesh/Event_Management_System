const express = require("express");
const router = express.Router();
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { assertEventInOrg } = require("../middleware/orgAccess");
const { ADMIN_ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");
const AgendaItem = require("../models/AgendaItem");
const Event = require("../models/Event");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ITEM_TYPES = ["SESSION", "ACTIVITY", "BREAK"];
const adminOnly = [verifyToken, authorizeRoles(...ADMIN_ROLES)];

function checkEventId(req) {
  if (!UUID_RE.test(req.params.eventId)) throw httpError(400, "Invalid event id");
}

function checkItemId(req) {
  if (!UUID_RE.test(req.params.itemId)) throw httpError(400, "Invalid agenda item id");
}

function parseDate(value, name) {
  const date = value instanceof Date ? value : new Date(value);
  if (!value || Number.isNaN(date.getTime())) throw httpError(400, `Invalid ${name} date`);
  return date;
}

function hasOverlapConflict(items, startsAt, endsAt, location, excludeId = null) {
  const loc = typeof location === "string" ? location.trim().toLowerCase() : "";
  if (!loc) return false;

  return items.some((item) => {
    if (excludeId && item.id === excludeId) return false;
    const itemLoc = typeof item.location === "string" ? item.location.trim().toLowerCase() : "";
    if (!itemLoc || itemLoc !== loc) return false;
    const itemStart = new Date(item.startsAt);
    const itemEnd = new Date(item.endsAt);
    return startsAt < itemEnd && endsAt > itemStart;
  });
}

// GET /api/events/:eventId/agenda
router.get("/:eventId/agenda", ...adminOnly, async (req, res) => {
  checkEventId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);

  const agendaItems = await AgendaItem.listByEvent(req.params.eventId);
  res.json({ agendaItems });
});

// POST /api/events/:eventId/agenda
router.post("/:eventId/agenda", ...adminOnly, async (req, res) => {
  checkEventId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

  const { title, description, itemType, speakerName, location, startsAt, endsAt } = req.body || {};

  if (typeof title !== "string" || title.trim().length === 0) {
    throw httpError(400, "Title is required");
  }
  if (title.trim().length > 150) {
    throw httpError(400, "Title must be at most 150 characters");
  }
  if (description !== undefined && typeof description !== "string") {
    throw httpError(400, "Description must be text");
  }

  const itemTypeVal = itemType === undefined ? "SESSION" : itemType;
  if (!ITEM_TYPES.includes(itemTypeVal)) {
    throw httpError(400, `itemType must be one of: ${ITEM_TYPES.join(", ")}`);
  }

  if (speakerName !== undefined && speakerName !== null && (typeof speakerName !== "string" || speakerName.trim().length > 100)) {
    throw httpError(400, "speakerName must be at most 100 characters");
  }
  if (location !== undefined && location !== null && (typeof location !== "string" || location.trim().length > 150)) {
    throw httpError(400, "location must be at most 150 characters");
  }

  const startDate = parseDate(startsAt, "startsAt");
  const endDate = parseDate(endsAt, "endsAt");
  if (endDate <= startDate) throw httpError(400, "endsAt must be after startsAt");

  const eventStart = new Date(event.startsAt);
  const eventEnd = new Date(event.endsAt);
  if (startDate < eventStart || endDate > eventEnd) {
    throw httpError(409, "Agenda item must lie within the event's time window");
  }

  const locationVal = typeof location === "string" && location.trim() ? location.trim() : null;
  const speakerVal = typeof speakerName === "string" && speakerName.trim() ? speakerName.trim() : null;

  const existingItems = await AgendaItem.listByEvent(req.params.eventId);
  if (hasOverlapConflict(existingItems, startDate, endDate, locationVal)) {
    throw httpError(409, "Another agenda item in the same location overlaps with this time");
  }

  const agendaItem = await AgendaItem.create({
    eventId: req.params.eventId,
    title: title.trim(),
    description: description ? description.trim() : "",
    itemType: itemTypeVal,
    speakerName: speakerVal,
    location: locationVal,
    startsAt: startDate,
    endsAt: endDate,
  });

  res.status(201).json({ agendaItem });
});

// PATCH /api/events/:eventId/agenda/:itemId
router.patch("/:eventId/agenda/:itemId", ...adminOnly, async (req, res) => {
  checkEventId(req);
  checkItemId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

  const existing = await AgendaItem.findById(req.params.itemId, req.params.eventId);
  if (!existing) throw httpError(404, "Agenda item not found");

  const { title, description, itemType, speakerName, location, startsAt, endsAt } = req.body || {};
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
  if (itemType !== undefined) {
    if (!ITEM_TYPES.includes(itemType)) {
      throw httpError(400, `itemType must be one of: ${ITEM_TYPES.join(", ")}`);
    }
    updateData.itemType = itemType;
  }
  if (speakerName !== undefined) {
    if (speakerName !== null && (typeof speakerName !== "string" || speakerName.trim().length > 100)) {
      throw httpError(400, "speakerName must be at most 100 characters");
    }
    updateData.speakerName = typeof speakerName === "string" && speakerName.trim() ? speakerName.trim() : null;
  }
  if (location !== undefined) {
    if (location !== null && (typeof location !== "string" || location.trim().length > 150)) {
      throw httpError(400, "location must be at most 150 characters");
    }
    updateData.location = typeof location === "string" && location.trim() ? location.trim() : null;
  }
  if (startsAt !== undefined) updateData.startsAt = parseDate(startsAt, "startsAt");
  if (endsAt !== undefined) updateData.endsAt = parseDate(endsAt, "endsAt");

  const effectiveStart = updateData.startsAt || new Date(existing.startsAt);
  const effectiveEnd = updateData.endsAt || new Date(existing.endsAt);
  const effectiveLocation = updateData.location !== undefined ? updateData.location : existing.location;

  if (effectiveEnd <= effectiveStart) {
    throw httpError(400, "endsAt must be after startsAt");
  }

  const eventStart = new Date(event.startsAt);
  const eventEnd = new Date(event.endsAt);
  if (effectiveStart < eventStart || effectiveEnd > eventEnd) {
    throw httpError(409, "Agenda item must lie within the event's time window");
  }

  const allItems = await AgendaItem.listByEvent(req.params.eventId);
  if (hasOverlapConflict(allItems, effectiveStart, effectiveEnd, effectiveLocation, req.params.itemId)) {
    throw httpError(409, "Another agenda item in the same location overlaps with this time");
  }

  const updated = await AgendaItem.update(req.params.itemId, req.params.eventId, updateData);
  if (!updated) throw httpError(404, "Agenda item not found");

  res.json({ agendaItem: updated });
});

// DELETE /api/events/:eventId/agenda/:itemId
router.delete("/:eventId/agenda/:itemId", ...adminOnly, async (req, res) => {
  checkEventId(req);
  checkItemId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

  const deleted = await AgendaItem.remove(req.params.itemId, req.params.eventId);
  if (!deleted) throw httpError(404, "Agenda item not found");

  res.status(204).end();
});

module.exports = router;
