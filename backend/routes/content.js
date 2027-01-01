const router = require("express").Router();
const Event = require("../models/Event");
const Content = require("../models/Content");
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { requireAdminOrg, assertEventInOrg, requireOwner } = require("../middleware/orgAccess");
const { ADMIN_ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const adminOnly = [verifyToken, authorizeRoles(...ADMIN_ROLES)];

// GET /api/content/media
router.get("/media", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  res.json({ assets: await Content.listMedia(orgId) });
});

// POST /api/content/media
router.post("/media", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const { eventId, title, type, url, sizeLabel, dimensions, duration, tags, featuredPoster } = req.body || {};
  if (typeof title !== "string" || !title.trim() || typeof url !== "string" || !url.trim()) {
    throw httpError(400, "Media title and URL are required");
  }
  if (!["poster", "photo", "video"].includes(type)) {
    throw httpError(400, "Media type must be poster, photo, or video");
  }
  if (eventId) {
    if (!UUID_RE.test(eventId)) throw httpError(400, "Invalid eventId");
    const event = await Event.findById(eventId);
    if (!event) throw httpError(404, "Event not found");
    assertEventInOrg(event, req.user);
  }
  const asset = await Content.createMedia(
    orgId,
    { eventId, title, type, url, sizeLabel, dimensions, duration, tags, featuredPoster },
    req.user.id
  );
  res.status(201).json({ asset });
});

// DELETE /api/content/media/:id
router.delete("/media/:id", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  if (!UUID_RE.test(req.params.id)) throw httpError(400, "Invalid media id");
  const removed = await Content.deleteMedia(req.params.id, orgId);
  if (!removed) throw httpError(404, "Media asset not found");
  res.status(204).end();
});

// PATCH /api/content/media/:id/featured
router.patch("/media/:id/featured", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  if (!UUID_RE.test(req.params.id)) throw httpError(400, "Invalid media id");
  const { eventId } = req.body || {};
  if (!eventId || !UUID_RE.test(eventId)) throw httpError(400, "Valid eventId is required");
  const event = await Event.findById(eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  const assets = await Content.setFeaturedPoster(req.params.id, eventId, orgId);
  res.json({ assets });
});

// GET /api/content/promo-copy/:eventId
router.get("/promo-copy/:eventId", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  if (!UUID_RE.test(req.params.eventId)) throw httpError(400, "Invalid eventId");
  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  const promoCopy = await Content.getPromoCopy(req.params.eventId, orgId);
  res.json({ promoCopy });
});

// PUT /api/content/promo-copy/:eventId
router.put("/promo-copy/:eventId", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  if (!UUID_RE.test(req.params.eventId)) throw httpError(400, "Invalid eventId");
  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  const promoCopy = await Content.savePromoCopy(req.params.eventId, orgId, req.body || {});
  res.json({ promoCopy });
});

// GET /api/content/ideas
router.get("/ideas", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  res.json({ ideas: await Content.listIdeas(orgId) });
});

// POST /api/content/ideas
router.post("/ideas", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const { title, notes, eventId, status } = req.body || {};
  if (typeof title !== "string" || !title.trim()) throw httpError(400, "Idea title is required");
  if (eventId) {
    if (!UUID_RE.test(eventId)) throw httpError(400, "Invalid eventId");
    const event = await Event.findById(eventId);
    if (!event) throw httpError(404, "Event not found");
    assertEventInOrg(event, req.user);
  }
  const ideaStatus = ["IDEA", "IN_REVIEW", "APPROVED"].includes(status) ? status : "IDEA";
  if (ideaStatus === "APPROVED") requireOwner(req.user, "approve content ideas");
  const idea = await Content.createIdea(orgId, { title, notes, eventId, status: ideaStatus }, req.user.id);
  res.status(201).json({ idea });
});

// PATCH /api/content/ideas/:id
router.patch("/ideas/:id", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  if (!UUID_RE.test(req.params.id)) throw httpError(400, "Invalid idea id");
  const { status } = req.body || {};
  if (!["IDEA", "IN_REVIEW", "APPROVED"].includes(status)) {
    throw httpError(400, "Status must be IDEA, IN_REVIEW, or APPROVED");
  }
  if (status === "APPROVED") requireOwner(req.user, "approve content ideas");
  const idea = await Content.updateIdeaStatus(req.params.id, orgId, status);
  if (!idea) throw httpError(404, "Content idea not found");
  res.json({ idea });
});

// DELETE /api/content/ideas/:id
router.delete("/ideas/:id", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  if (!UUID_RE.test(req.params.id)) throw httpError(400, "Invalid idea id");
  const removed = await Content.deleteIdea(req.params.id, orgId);
  if (!removed) throw httpError(404, "Content idea not found");
  res.status(204).end();
});

// GET /api/content/settings
router.get("/settings", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const settings = await Content.getOrganizationSettings(orgId);
  res.json({ settings });
});

// PUT /api/content/settings
router.put("/settings", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const settings = await Content.updateOrganizationSettings(orgId, req.body || {});
  res.json({ settings });
});

module.exports = router;
