
const express = require("express");
const router = express.Router();
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const httpError = require("../utils/httpError");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AgendaItem = require("../models/AgendaItem");
const Event = require("../models/Event");

function checkEventId(req) {
  if (!UUID_RE.test(req.params.eventId))
    throw httpError(400, "Invalid event id");
}

function checkItemId(req) {
  if (!UUID_RE.test(req.params.itemId))
    throw httpError(400, "Invalid agenda item id");
}

// GET /api/events/:eventId/agenda
router.get(
  "/:eventId/agenda",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkEventId(req);

    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED")
      throw httpError(409, "Event is cancelled");

    const agenda = await AgendaItem.listByEvent(req.params.eventId);
    res.json({ agendaItems: agenda });
  }
);

// POST /api/events/:eventId/agenda
router.post(
  "/:eventId/agenda",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkEventId(req);

    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED")
      throw httpError(409, "Event is cancelled");

    const {
      title,
      description,
      itemType,
      speakerName,
      location,
      startsAt,
      endsAt,
      position,
    } = req.body || {};

    // Validate required fields
    if (!title || title.trim().length === 0)
      throw httpError(400, "Title is required");
    if (title.trim().length > 150)
      throw httpError(400, "Title must be at most 150 characters");

    const itemTypeVal =
      itemType && ["SESSION", "ACTIVITY", "BREAK"].includes(itemType)
        ? itemType
        : "SESSION";

    // Parse dates
    const startDate = startsAt ? new Date(startsAt) : null;
    const endDate = endsAt ? new Date(endsAt) : null;

    if (!startDate || isNaN(startDate.getTime()))
      throw httpError(400, "Invalid startsAt date");
    if (!endDate || isNaN(endDate.getTime()))
      throw httpError(400, "Invalid endsAt date");
    if (endDate <= startDate)
      throw httpError(400, "endsAt must be after startsAt");

    // Validate item lies within event window
    const eventStart = new Date(event.starts_at);
    const eventEnd = new Date(event.ends_at);

    if (startDate <= eventStart || endDate >= eventEnd)
      throw httpError(
        409,
        "Agenda item must lie within the event's time window"
      );

    // Check for overlap with existing items in the same location
    const existingItems = await AgendaItem.listByEvent(req.params.eventId);

    if (location && location.trim()) {
      for (const item of existingItems) {
        const itemStart = new Date(item.startsAt);
        const itemEnd = new Date(item.endsAt);

        if (
          startDate < itemEnd &&
          endDate > itemStart &&
          location.trim() === item.location
        ) {
          throw httpError(
            409,
            "Another agenda item in the same location overlaps with the new time"
          );
        }
      }
    }

    const agenda = await AgendaItem.create({
      eventId: req.params.eventId,
      title: title.trim(),
      description: description || "",
      itemType: itemTypeVal,
      speakerName: speakerName || null,
      location: location || null,
      startsAt: startDate,
      endsAt: endDate,
      position: position !== undefined ? position : 0,
    });

    res.status(201).json({ agendaItem: agenda });
  }
);

// PATCH /api/events/:eventId/agenda/reorder
router.patch(
  "/:eventId/agenda/reorder",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkEventId(req);

    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED")
      throw httpError(409, "Event is cancelled");

    const { orderedIds } = req.body || {};

    if (!Array.isArray(orderedIds))
      throw httpError(400, "orderedIds must be an array of strings");

    // Validate all IDs are valid UUIDs
    for (const id of orderedIds) {
      if (!UUID_RE.test(id))
        throw httpError(400, "Invalid agenda item id: " + id);
    }

    // Verify all items belong to this event
    const items = await AgendaItem.listByEvent(req.params.eventId);
    const itemIds = new Set(items.map((i) => i.id));

    for (const id of orderedIds) {
      if (!itemIds.has(id))
        throw httpError(
          400,
          "Agenda item " + id + " does not belong to this event"
        );
    }

    const reordered = await AgendaItem.reorder(orderedIds);
    res.json({ agendaItems: reordered });
  }
);

// PATCH /api/events/:eventId/agenda/:itemId
router.patch(
  "/:eventId/agenda/:itemId",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkEventId(req);
    checkItemId(req);

    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED")
      throw httpError(409, "Event is cancelled");

    const {
      title,
      description,
      itemType,
      speakerName,
      location,
      startsAt,
      endsAt,
    } = req.body || {};

    const updateData = {};

    if (title !== undefined && title.trim())
      updateData.title = title.trim();
    if (description !== undefined)
      updateData.description = description;
    if (itemType && ["SESSION", "ACTIVITY", "BREAK"].includes(itemType))
      updateData.itemType = itemType;
    if (speakerName !== undefined)
      updateData.speakerName = speakerName || null;
    if (location !== undefined)
      updateData.location = location || null;

    if (startsAt !== undefined) {
      const sd = new Date(startsAt);
      if (isNaN(sd.getTime()))
        throw httpError(400, "Invalid startsAt date");
      updateData.startsAt = sd;
    }

    if (endsAt !== undefined) {
      const ed = new Date(endsAt);
      if (isNaN(ed.getTime()))
        throw httpError(400, "Invalid endsAt date");
      updateData.endsAt = ed;
    }

    // If time change, validate item stays within event window
    if (
      updateData.startsAt !== undefined ||
      updateData.endsAt !== undefined
    ) {
      const starts = updateData.startsAt || new Date();
      const ends = updateData.endsAt || new Date();

      if (isNaN(starts.getTime()) || isNaN(ends.getTime()))
        throw httpError(400, "Invalid date format");
      if (ends <= starts)
        throw httpError(400, "endsAt must be after startsAt");

      const eventStart = new Date(event.starts_at);
      const eventEnd = new Date(event.ends_at);

      if (starts <= eventStart || ends >= eventEnd)
        throw httpError(
          409,
          "Agenda item must lie within the event's time window"
        );
    }

    // Check for overlap with OTHER existing items in the same location
    const allItems = await AgendaItem.listByEvent(req.params.eventId);
    const currentItemIdx = allItems.findIndex(
      (i) => i.id === req.params.itemId
    );

    if (currentItemIdx === -1)
      throw httpError(404, "Agenda item not found");

    const otherItems = allItems.filter((_, i) => i !== currentItemIdx);

    if (updateData.location && updateData.location.trim()) {
      const newStart = updateData.startsAt || new Date();
      const newEnd = updateData.endsAt || new Date();

      for (const item of otherItems) {
        const itemStart = new Date(item.startsAt);
        const itemEnd = new Date(item.endsAt);

        if (
          newStart < itemEnd &&
          newEnd > itemStart &&
          updateData.location === item.location
        ) {
          throw httpError(
            409,
            "Another agenda item in the same location overlaps with the updated time"
          );
        }
      }
    }

    const updated = await AgendaItem.update(
      req.params.itemId,
      updateData
    );

    if (!updated) throw httpError(404, "Agenda item not found");

    res.json({ agendaItem: updated });
  }
);

// DELETE /api/events/:eventId/agenda/:itemId
router.delete(
  "/:eventId/agenda/:itemId",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkEventId(req);
    checkItemId(req);

    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED")
      throw httpError(409, "Event is cancelled");

    const deleted = await AgendaItem.remove(req.params.itemId);

    if (!deleted) throw httpError(404, "Agenda item not found");

    res.status(204).end();
  }
);

module.exports = router;
