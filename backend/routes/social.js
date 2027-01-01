const router = require("express").Router();
const Event = require("../models/Event");
const Social = require("../models/Social");
const User = require("../models/User");
const Notification = require("../models/Notification");
const metaGraph = require("../services/metaGraph");
const socialPublisher = require("../services/socialPublisher");
const mailer = require("../services/mailer");
const emailTemplates = require("../services/emailTemplates");
const env = require("../config/env");
const { zonedDateTimeToDate } = require("../utils/timeZone");
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { requireAdminOrg, assertEventInOrg, requireOwner } = require("../middleware/orgAccess");
const { ADMIN_ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const adminOnly = [verifyToken, authorizeRoles(...ADMIN_ROLES)];

// A picked date and time are on the organization's clock (env.APP_TIME_ZONE).
function scheduledInstant(date, time) {
  const instant = zonedDateTimeToDate(date, time, env.APP_TIME_ZONE);
  if (!instant) throw httpError(400, "Enter the schedule as a valid date (YYYY-MM-DD) and time (HH:mm)");
  return instant.toISOString();
}

// GET /api/social/accounts
router.get("/accounts", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const accounts = await Social.listAccounts(orgId);
  res.json({ accounts });
});

// POST /api/social/accounts/connect  { platform, externalAccountId, accessToken }
// Verifies the credentials directly with the official Meta Graph API before storing.
router.post("/accounts/connect", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const { platform, externalAccountId, accessToken } = req.body || {};

  if (!Social.PLATFORMS.includes(platform)) {
    throw httpError(400, `Platform must be one of: ${Social.PLATFORMS.join(", ")}`);
  }

  const verification = await metaGraph.verifyMetaConnection({
    platform,
    externalAccountId,
    accessToken,
  });

  if (!verification.ok) {
    const saved = await Social.upsertAccount(orgId, {
      platform,
      externalAccountId: externalAccountId || null,
      accountName: verification.accountName || null,
      username: verification.username || null,
      permissions: verification.permissions || [],
      status: verification.status,
      syncError: verification.error,
      connectedBy: req.user.id,
    });
    return res.status(422).json({
      message: verification.error,
      account: saved,
    });
  }

  const account = await Social.upsertAccount(orgId, {
    platform,
    externalAccountId: String(externalAccountId).trim(),
    accountName: verification.accountName,
    username: verification.username,
    accessToken: String(accessToken).trim(),
    permissions: verification.permissions,
    status: "CONNECTED",
    lastSyncedAt: new Date().toISOString(),
    syncError: null,
    connectedBy: req.user.id,
  });

  res.json({ account });
});

// DELETE /api/social/accounts/:platform
router.delete("/accounts/:platform", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  if (!Social.PLATFORMS.includes(req.params.platform)) {
    throw httpError(400, "Unsupported platform");
  }
  await Social.disconnectAccount(orgId, req.params.platform);
  res.json({ accounts: await Social.listAccounts(orgId) });
});

// GET /api/social/posts
router.get("/posts", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const posts = await Social.listPosts(orgId);
  res.json({ posts });
});

// POST /api/social/posts
router.post("/posts", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const {
    eventId,
    title,
    caption,
    hashtags,
    platforms,
    format,
    mediaAssetId,
    mediaUrl,
    mediaType,
    scheduledDate,
    scheduledTime,
    scheduledAt,
    status,
  } = req.body || {};

  if (typeof title !== "string" || !title.trim()) {
    throw httpError(400, "Post title is required");
  }
  if (typeof caption !== "string" || !caption.trim()) {
    throw httpError(400, "Post caption is required");
  }

  if (eventId) {
    if (!UUID_RE.test(eventId)) throw httpError(400, "Invalid eventId");
    const event = await Event.findById(eventId);
    if (!event) throw httpError(404, "Linked event not found");
    assertEventInOrg(event, req.user);
  }

  const validPlatforms = Array.isArray(platforms)
    ? platforms.filter((p) => Social.PLATFORMS.includes(p))
    : [];
  if (validPlatforms.length === 0) {
    throw httpError(400, "Select at least one valid Meta platform (facebook or instagram)");
  }

  const allowedInitial = ["DRAFT", "PENDING_APPROVAL", "SCHEDULED"];
  const initialStatus = allowedInitial.includes(status) ? status : "DRAFT";
  // Scheduling skips review, so only the organization owner may do it directly.
  if (initialStatus === "SCHEDULED") requireOwner(req.user, "schedule posts without approval");

  const isoTimestamp =
    scheduledAt ||
    (scheduledDate
      ? scheduledInstant(scheduledDate, scheduledTime || "09:00")
      : new Date().toISOString());

  const post = await Social.createPost(
    orgId,
    {
      eventId: eventId || null,
      title,
      caption,
      hashtags: Array.isArray(hashtags) ? hashtags : [],
      platforms: validPlatforms,
      format: format || "Post",
      mediaAssetId: mediaAssetId && UUID_RE.test(mediaAssetId) ? mediaAssetId : null,
      mediaUrl: mediaUrl || null,
      mediaType: mediaType || null,
      scheduledAt: isoTimestamp,
      status: initialStatus,
      approvedBy: initialStatus === "SCHEDULED" ? req.user.id : null,
    },
    req.user.id
  );

  // The owner reviews content, so only the owner is asked to approve.
  if (post.status === "PENDING_APPROVAL") {
    const owner = await User.findOwner(orgId).catch(() => null);
    if (owner && owner.id !== req.user.id) {
      await Notification.create({
        userId: owner.id,
        eventId: post.eventId || null,
        message: `Post submitted for approval: "${post.title}"`,
      }).catch(() => {});
      if (owner.emailNotifications) {
        await mailer
          .queue([
            {
              to: owner.email,
              kind: "POST_APPROVAL",
              ...emailTemplates.postNeedsApproval({
                name: owner.fullName,
                postTitle: post.title,
                authorName: req.user.fullName,
              }),
            },
          ])
          .catch((err) => console.warn("Could not queue the approval email:", err.message));
      }
    }
  }

  res.status(201).json({ post });
});

// PATCH /api/social/posts/:id
router.patch("/posts/:id", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  if (!UUID_RE.test(req.params.id)) throw httpError(400, "Invalid post id");

  const existing = await Social.findPostById(req.params.id, orgId);
  if (!existing) throw httpError(404, "Post not found");

  const { status, scheduledDate, scheduledTime, scheduledAt } = req.body || {};
  const changes = {};

  if (status !== undefined) {
    if (!["DRAFT", "PENDING_APPROVAL", "SCHEDULED"].includes(status)) {
      throw httpError(
        400,
        "Direct status update supports DRAFT, PENDING_APPROVAL, or SCHEDULED. Use /publish to publish via Meta API."
      );
    }
    changes.status = status;
    changes.errorReason = null;
    // Moving a post into SCHEDULED is an approval, which only the owner gives.
    if (status === "SCHEDULED" && existing.status !== "SCHEDULED") {
      requireOwner(req.user, "approve and schedule posts");
      changes.approvedBy = req.user.id;
    }
  }

  if (scheduledAt !== undefined || scheduledDate !== undefined) {
    changes.scheduledAt =
      scheduledAt ||
      scheduledInstant(scheduledDate, scheduledTime || existing.scheduledTime || "09:00");
  }

  const post = await Social.updatePost(req.params.id, orgId, changes);

  if (status === "SCHEDULED" && existing.status === "PENDING_APPROVAL" && existing.authorId) {
    await Notification.create({
      userId: existing.authorId,
      eventId: existing.eventId || null,
      message: `Your post "${existing.title}" was approved and scheduled.`,
    }).catch(() => {});
  }

  res.json({ post });
});

// POST /api/social/posts/:id/publish  (Publishes via connected Meta Graph API only)
router.post("/posts/:id/publish", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  if (!UUID_RE.test(req.params.id)) throw httpError(400, "Invalid post id");

  const existing = await Social.findPostById(req.params.id, orgId);
  if (!existing) throw httpError(404, "Post not found");
  // Admins publish only content the owner approved; the owner may publish directly.
  if (!existing.approvedBy && !req.user.isOwner) {
    throw httpError(403, "This post needs the organization owner's approval before publishing");
  }

  // Claimed first, so a click and the scheduled job never publish it twice.
  if (!(await Social.claimForPublishing(existing.id, orgId))) {
    throw httpError(409, "This post is being published right now");
  }
  const { post, failures } = await socialPublisher.publishPost(existing, orgId);
  if (failures.length > 0) {
    return res.status(422).json({ message: failures.join(" | "), post });
  }
  res.json({ post });
});

// DELETE /api/social/posts/:id
router.delete("/posts/:id", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  if (!UUID_RE.test(req.params.id)) throw httpError(400, "Invalid post id");
  const removed = await Social.deletePost(req.params.id, orgId);
  if (!removed) throw httpError(404, "Post not found");
  res.status(204).end();
});

// POST /api/social/sync  (Syncs official Meta Insights for published posts)
router.post("/sync", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const accounts = await Social.listAccounts(orgId, { includeTokens: true });
  const connected = accounts.filter((a) => a.status === "CONNECTED");

  if (connected.length === 0) {
    return res.status(400).json({
      message: "Connect an authorized Facebook Page or Instagram Professional account before syncing metrics.",
      accounts: accounts.map((a) => ({ ...a, accessToken: undefined })),
    });
  }

  const accountMap = new Map(connected.map((a) => [a.platform, a]));
  const posts = await Social.listPosts(orgId);
  const published = posts.filter((p) => p.status === "PUBLISHED");

  let syncedPosts = 0;
  const errors = [];

  for (const post of published) {
    const extIds = post.externalPostIds || {};
    for (const [platform, externalPostId] of Object.entries(extIds)) {
      const account = accountMap.get(platform);
      if (!account || !externalPostId) continue;

      const resMetrics = await metaGraph.fetchPostMetrics({
        account,
        platform,
        externalPostId,
      });

      if (resMetrics.ok) {
        await Social.savePostMetrics(orgId, post.id, platform, resMetrics.metrics);
        syncedPosts += 1;
      } else {
        errors.push(`${platform}: ${resMetrics.error}`);
        await Social.upsertAccount(orgId, {
          ...account,
          status: resMetrics.isTokenExpired ? "TOKEN_EXPIRED" : account.status,
          syncError: resMetrics.error,
        });
      }
    }
  }

  for (const acc of connected) {
    if (!errors.some((e) => e.startsWith(`${acc.platform}:`))) {
      await Social.upsertAccount(orgId, {
        ...acc,
        lastSyncedAt: new Date().toISOString(),
        syncError: null,
      });
    }
  }

  res.json({
    syncedPosts,
    errors,
    accounts: await Social.listAccounts(orgId),
    posts: await Social.listPosts(orgId),
  });
});

// GET /api/social/analytics
router.get("/analytics", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const [accounts, posts, eventAnalytics] = await Promise.all([
    Social.listAccounts(orgId),
    Social.listPosts(orgId),
    Social.getOrganizationEventAnalytics(orgId),
  ]);

  const connectedAccounts = accounts.filter((a) => a.status === "CONNECTED");
  const syncedPosts = posts.filter((p) => p.metricsSynced);

  const totals = syncedPosts.reduce(
    (acc, p) => ({
      reach: acc.reach + p.engagement.reach,
      impressions: acc.impressions + p.engagement.impressions,
      likes: acc.likes + p.engagement.likes,
      comments: acc.comments + p.engagement.comments,
      shares: acc.shares + p.engagement.shares,
      clicks: acc.clicks + p.engagement.clicks,
    }),
    { reach: 0, impressions: 0, likes: 0, comments: 0, shares: 0, clicks: 0 }
  );

  let socialMetricsReason = null;
  if (connectedAccounts.length === 0) {
    socialMetricsReason = "Connect your Facebook or Instagram account via Meta Graph API to retrieve verified social metrics.";
  } else if (syncedPosts.length === 0) {
    socialMetricsReason = "No synced Meta Insights available yet. Publish a post through Meta and run Sync Metrics.";
  }

  res.json({
    accounts,
    posts,
    eventAnalytics,
    socialMetricsAvailable: connectedAccounts.length > 0 && syncedPosts.length > 0,
    socialMetricsReason,
    socialTotals: syncedPosts.length > 0 ? totals : null,
  });
});

module.exports = router;
