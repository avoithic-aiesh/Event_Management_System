const router = require("express").Router();
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { ADMIN_ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");
const Event = require("../models/Event");
const { draftEvent } = require("../services/eventDraft");

const adminOnly = [verifyToken, authorizeRoles(...ADMIN_ROLES)];

const CONTEXT_KEYS = ["title", "venue", "address", "city", "startsAt", "endsAt", "capacity", "category"];

// Per-admin rate limit: 8 requests per rolling minute.
// Counters live in memory: they reset when the server restarts and are not shared
// between server instances. The provider's own spending limit is the real cost guard.
const RATE_LIMIT = 8;
const RATE_WINDOW_MS = 60 * 1000;
const recentCalls = new Map(); // adminId -> timestamps (ms) within the window

function checkRateLimit(adminId) {
  const now = Date.now();
  const calls = (recentCalls.get(adminId) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (calls.length >= RATE_LIMIT) {
    recentCalls.set(adminId, calls);
    throw httpError(429, "Too many AI requests. Please wait a minute and try again.");
  }
  calls.push(now);
  recentCalls.set(adminId, calls);
}

// Keeps only the allowed context keys; strings are trimmed and capped at 200 characters.
function cleanContext(context) {
  if (context === undefined || context === null) return {};
  if (typeof context !== "object" || Array.isArray(context)) {
    throw httpError(400, "context must be an object");
  }
  const out = {};
  for (const key of CONTEXT_KEYS) {
    const value = context[key];
    if (typeof value === "string" && value.trim()) out[key] = value.trim().slice(0, 200);
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
  }
  return out;
}

// POST /api/ai/event-draft  { notes, context? }  (ADMIN, SUPER_ADMIN)
// Returns a suggested draft in English only. Nothing is saved. No user data is sent to the provider.
router.post("/event-draft", ...adminOnly, async (req, res) => {
  // Counted before input checks so invalid requests cannot be used to flood the endpoint.
  checkRateLimit(req.user.id);

  const { notes, context } = req.body || {};

  if (typeof notes !== "string") throw httpError(400, "notes is required");
  const trimmedNotes = notes.trim();
  if (trimmedNotes.length < 10 || trimmedNotes.length > 1000) {
    throw httpError(400, "Notes must be 10 to 1000 characters");
  }

  const draft = await draftEvent({
    notes: trimmedNotes,
    context: cleanContext(context),
    categories: Event.EVENT_CATEGORIES,
  });

  res.json({ draft });
});

module.exports = router;
