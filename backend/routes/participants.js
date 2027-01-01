const router = require("express").Router();
const Event = require("../models/Event");
const Participant = require("../models/Participant");
const eventReminders = require("../services/eventReminders");
const User = require("../models/User");
const Notification = require("../models/Notification");
const { verifyToken, optionalAuth, authorizeRoles } = require("../middleware/auth");
const { assertEventInOrg } = require("../middleware/orgAccess");
const { ADMIN_ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const adminOnly = [verifyToken, authorizeRoles(...ADMIN_ROLES)];

async function loadAdminEvent(req) {
  if (!UUID_RE.test(req.params.eventId)) throw httpError(400, "Invalid event id");
  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  return event;
}

// Drafts, and events of organizations that are not verified, are visible only
// to admins of the event's own organization.
function assertEventVisible(event, user) {
  const isPublic = event.status !== "DRAFT" && event.organizationVerified;
  if (isPublic) return;
  const isOwnOrgAdmin =
    user && ADMIN_ROLES.includes(user.role) && user.organizationId === event.organizationId;
  if (!isOwnOrgAdmin) throw httpError(404, "Event not found");
}

// GET /api/events/:eventId/form-config (public for published events, org-admin for drafts)
router.get("/:eventId/form-config", optionalAuth, async (req, res) => {
  if (!UUID_RE.test(req.params.eventId)) throw httpError(400, "Invalid event id");
  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventVisible(event, req.user);
  const config = await Participant.getFormConfig(req.params.eventId);
  res.json({ config });
});

// PUT /api/events/:eventId/form-config
router.put("/:eventId/form-config", ...adminOnly, async (req, res) => {
  await loadAdminEvent(req);
  const config = await Participant.saveFormConfig(req.params.eventId, req.body || {});
  res.json({ config });
});

// GET /api/events/:eventId/submissions (admin org-scoped)
router.get("/:eventId/submissions", ...adminOnly, async (req, res) => {
  await loadAdminEvent(req);
  const submissions = await Participant.listSubmissions(req.params.eventId);
  res.json({ submissions });
});

// POST /api/events/:eventId/submissions (member saves their registration form details)
router.post("/:eventId/submissions", verifyToken, async (req, res) => {
  if (!UUID_RE.test(req.params.eventId)) throw httpError(400, "Invalid event id");
  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventVisible(event, req.user);
  const submission = await Participant.upsertSubmission(
    req.params.eventId,
    req.user.id,
    req.user.email,
    req.body || {}
  );
  res.status(201).json({ submission });
});

// PATCH /api/events/:eventId/submissions/override (admin updates RSVP/category for registered user)
router.patch("/:eventId/submissions/override", ...adminOnly, async (req, res) => {
  await loadAdminEvent(req);
  const { email, rsvpStatus, category } = req.body || {};
  if (typeof email !== "string" || !email.trim()) {
    throw httpError(400, "Email is required");
  }
  if (rsvpStatus !== undefined && !Participant.RSVP_STATUSES.includes(rsvpStatus)) {
    throw httpError(400, "Invalid RSVP status");
  }
  const submission = await Participant.upsertSubmission(
    req.params.eventId,
    null,
    email,
    { rsvpStatus, category }
  );
  res.json({ submission });
});

// GET /api/events/:eventId/guests
router.get("/:eventId/guests", ...adminOnly, async (req, res) => {
  await loadAdminEvent(req);
  const guests = await Participant.listGuests(req.params.eventId);
  res.json({ guests });
});

// POST /api/events/:eventId/guests
router.post("/:eventId/guests", ...adminOnly, async (req, res) => {
  await loadAdminEvent(req);
  const { fullName, email } = req.body || {};
  if (typeof fullName !== "string" || !fullName.trim()) {
    throw httpError(400, "Full name is required");
  }
  if (typeof email !== "string" || !email.trim()) {
    throw httpError(400, "Email is required");
  }
  const guest = await Participant.addGuest(req.params.eventId, req.body || {});
  res.status(201).json({ guest });
});

// PATCH /api/events/:eventId/guests/:guestId
router.patch("/:eventId/guests/:guestId", ...adminOnly, async (req, res) => {
  await loadAdminEvent(req);
  if (!UUID_RE.test(req.params.guestId)) throw httpError(400, "Invalid guest id");
  const { rsvpStatus, category, attended } = req.body || {};
  if (rsvpStatus !== undefined && !Participant.RSVP_STATUSES.includes(rsvpStatus)) {
    throw httpError(400, "Invalid RSVP status");
  }
  const guest = await Participant.updateGuest(req.params.eventId, req.params.guestId, {
    rsvpStatus,
    category,
    attended,
  });
  if (!guest) throw httpError(404, "Guest not found");
  res.json({ guest });
});

// DELETE /api/events/:eventId/guests/:guestId
router.delete("/:eventId/guests/:guestId", ...adminOnly, async (req, res) => {
  await loadAdminEvent(req);
  if (!UUID_RE.test(req.params.guestId)) throw httpError(400, "Invalid guest id");
  const removed = await Participant.removeGuest(req.params.eventId, req.params.guestId);
  if (!removed) throw httpError(404, "Guest not found");
  res.status(204).end();
});

// GET /api/events/:eventId/invitations
router.get("/:eventId/invitations", ...adminOnly, async (req, res) => {
  await loadAdminEvent(req);
  const invitations = await Participant.listInvitations(req.params.eventId);
  res.json({ invitations });
});

// POST /api/events/:eventId/invitations
router.post("/:eventId/invitations", ...adminOnly, async (req, res) => {
  const event = await loadAdminEvent(req);
  const { recipients, category, channel, subject, message, addToGuestList } = req.body || {};
  if (!Array.isArray(recipients) || recipients.length === 0) {
    throw httpError(400, "Provide at least one recipient");
  }
  if (typeof subject !== "string" || !subject.trim() || typeof message !== "string" || !message.trim()) {
    throw httpError(400, "Subject and message are required");
  }

  const invitations = await Participant.createInvitations(
    req.params.eventId,
    recipients,
    { category, channel, subject: subject.trim(), message: message.trim() },
    req.user.id
  );

  let addedCount = 0;
  if (addToGuestList) {
    const existingGuests = await Participant.listGuests(req.params.eventId);
    const existingEmails = new Set(existingGuests.map((g) => g.email.toLowerCase()));
    for (const r of recipients) {
      const emailLower = String(r.email || "").trim().toLowerCase();
      if (emailLower && !existingEmails.has(emailLower)) {
        await Participant.addGuest(req.params.eventId, {
          fullName: r.name || emailLower.split("@")[0],
          email: emailLower,
          category: category || "General",
          rsvpStatus: "INVITED",
          source: "invitation",
          notes: `Invited via ${channel || "In-App"}`,
        });
        existingEmails.add(emailLower);
        addedCount += 1;
      }
    }
  }

  // Create real in-app notifications for recipients who have Eventra accounts
  for (const r of recipients) {
    try {
      const targetUser = await User.findByEmail(String(r.email || "").trim().toLowerCase());
      if (targetUser) {
        await Notification.create({
          userId: targetUser.id,
          eventId: event.id,
          message: `Invitation to "${event.title}": ${subject.trim()}`,
        });
      }
    } catch {
      // Non-blocking per recipient
    }
  }

  res.status(201).json({ invitations, addedCount });
});

// GET /api/events/:eventId/reminders
router.get("/:eventId/reminders", ...adminOnly, async (req, res) => {
  await loadAdminEvent(req);
  const reminders = await Participant.listReminders(req.params.eventId);
  res.json({ reminders });
});

// POST /api/events/:eventId/reminders
router.post("/:eventId/reminders", ...adminOnly, async (req, res) => {
  await loadAdminEvent(req);
  const { title, timing, timingLabel, channel, audience, messagePreview } = req.body || {};
  if (typeof title !== "string" || !title.trim() || typeof messagePreview !== "string" || !messagePreview.trim()) {
    throw httpError(400, "Title and reminder message are required");
  }
  if (timing !== undefined && timing !== "custom" && !(timing in Participant.REMINDER_OFFSET_MINUTES)) {
    throw httpError(400, "Timing must be 72h_before, 24h_before, 2h_before or custom");
  }
  const reminder = await Participant.createReminder(req.params.eventId, {
    title,
    timing,
    timingLabel,
    channel,
    audience,
    messagePreview,
  });
  res.status(201).json({ reminder });
});

// PATCH /api/events/:eventId/reminders/:reminderId/toggle
router.patch("/:eventId/reminders/:reminderId/toggle", ...adminOnly, async (req, res) => {
  await loadAdminEvent(req);
  if (!UUID_RE.test(req.params.reminderId)) throw httpError(400, "Invalid reminder id");
  const reminder = await Participant.toggleReminder(req.params.eventId, req.params.reminderId);
  if (!reminder) throw httpError(404, "Reminder not found");
  res.json({ reminder });
});

// POST /api/events/:eventId/reminders/:reminderId/trigger
router.post("/:eventId/reminders/:reminderId/trigger", ...adminOnly, async (req, res) => {
  const event = await loadAdminEvent(req);
  if (!UUID_RE.test(req.params.reminderId)) throw httpError(400, "Invalid reminder id");

  // To the reminder's audience over its channel (see services/eventReminders).
  const delivered = await eventReminders.deliverReminder(event.id, req.params.reminderId);
  if (!delivered) throw httpError(404, "Reminder not found");
  res.json({
    reminder: delivered.reminder,
    sentCount: delivered.sentCount,
    emailedCount: delivered.emailedCount,
  });
});

module.exports = router;
