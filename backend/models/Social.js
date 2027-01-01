const db = require("../config/db");
const env = require("../config/env");
const { dateToZonedParts } = require("../utils/timeZone");

const PLATFORMS = ["facebook", "instagram"];
const POST_STATUSES = ["DRAFT", "PENDING_APPROVAL", "SCHEDULED", "PUBLISHED", "FAILED"];

function accountFromRow(row, includeToken = false) {
  if (!row) return null;
  const out = {
    id: row.id,
    organizationId: row.organization_id,
    platform: row.platform,
    externalAccountId: row.external_account_id ?? null,
    accountName: row.account_name ?? null,
    username: row.username ?? null,
    permissions: row.permissions ?? [],
    status: row.status,
    connected: row.status === "CONNECTED",
    lastSyncedAt: row.last_synced_at ?? null,
    syncError: row.sync_error ?? null,
    updatedAt: row.updated_at,
  };
  if (includeToken) out.accessToken = row.access_token ?? null;
  return out;
}

async function listAccounts(organizationId, { includeTokens = false } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM social_accounts WHERE organization_id = $1 ORDER BY platform ASC`,
    [organizationId]
  );
  const byPlatform = new Map(rows.map((r) => [r.platform, accountFromRow(r, includeTokens)]));
  return PLATFORMS.map((platform) => {
    return (
      byPlatform.get(platform) || {
        id: null,
        organizationId,
        platform,
        externalAccountId: null,
        accountName: null,
        username: null,
        permissions: [],
        status: "DISCONNECTED",
        connected: false,
        lastSyncedAt: null,
        syncError: null,
        updatedAt: null,
      }
    );
  });
}

async function upsertAccount(organizationId, data) {
  const { rows } = await db.query(
    `INSERT INTO social_accounts
       (organization_id, platform, external_account_id, account_name, username, access_token, permissions, status, last_synced_at, sync_error, connected_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
     ON CONFLICT (organization_id, platform) DO UPDATE SET
       external_account_id = EXCLUDED.external_account_id,
       account_name = EXCLUDED.account_name,
       username = EXCLUDED.username,
       access_token = COALESCE(EXCLUDED.access_token, social_accounts.access_token),
       permissions = EXCLUDED.permissions,
       status = EXCLUDED.status,
       last_synced_at = COALESCE(EXCLUDED.last_synced_at, social_accounts.last_synced_at),
       sync_error = EXCLUDED.sync_error,
       connected_by = COALESCE(EXCLUDED.connected_by, social_accounts.connected_by),
       updated_at = now()
     RETURNING *`,
    [
      organizationId,
      data.platform,
      data.externalAccountId ?? null,
      data.accountName ?? null,
      data.username ?? null,
      data.accessToken ?? null,
      data.permissions ?? [],
      data.status,
      data.lastSyncedAt ?? null,
      data.syncError ?? null,
      data.connectedBy ?? null,
    ]
  );
  return accountFromRow(rows[0], false);
}

async function disconnectAccount(organizationId, platform) {
  await db.query(
    `INSERT INTO social_accounts (organization_id, platform, status, access_token, permissions, sync_error, updated_at)
     VALUES ($1, $2, 'DISCONNECTED', NULL, '{}', NULL, now())
     ON CONFLICT (organization_id, platform) DO UPDATE SET
       status = 'DISCONNECTED',
       access_token = NULL,
       permissions = '{}',
       sync_error = NULL,
       updated_at = now()`,
    [organizationId, platform]
  );
}

function postFromRow(row) {
  if (!row) return null;
  const reach = row.reach_sum !== null && row.reach_sum !== undefined ? Number(row.reach_sum) : null;
  const impressions = row.impressions_sum !== null && row.impressions_sum !== undefined ? Number(row.impressions_sum) : null;
  const likes = row.likes_sum !== null && row.likes_sum !== undefined ? Number(row.likes_sum) : null;
  const comments = row.comments_sum !== null && row.comments_sum !== undefined ? Number(row.comments_sum) : null;
  const shares = row.shares_sum !== null && row.shares_sum !== undefined ? Number(row.shares_sum) : null;
  const clicks = row.clicks_sum !== null && row.clicks_sum !== undefined ? Number(row.clicks_sum) : null;
  const hasMetrics = row.metrics_synced_at !== null && row.metrics_synced_at !== undefined;

  // Date and time as organizers picked them, on the organization's clock.
  const sched = new Date(row.scheduled_at);
  const zoned = Number.isNaN(sched.getTime()) ? null : dateToZonedParts(sched, env.APP_TIME_ZONE);
  const scheduledDate = zoned ? zoned.date : "";
  const scheduledTime = zoned ? zoned.time : "09:00";

  return {
    id: row.id,
    organizationId: row.organization_id,
    eventId: row.event_id ?? undefined,
    eventTitle: row.event_title ?? undefined,
    title: row.title,
    caption: row.caption,
    hashtags: row.hashtags ?? [],
    platforms: row.platforms ?? [],
    format: row.format,
    mediaAssetId: row.media_asset_id ?? undefined,
    mediaUrl: row.media_url ?? undefined,
    mediaType: row.media_type ?? undefined,
    scheduledAt: row.scheduled_at,
    scheduledDate,
    scheduledTime,
    status: row.status,
    author: row.author_name ?? "Organizer",
    authorId: row.author_id ?? null,
    approvedBy: row.approved_by ?? null,
    createdAt: row.created_at,
    publishedAt: row.published_at ?? undefined,
    externalPostIds: row.external_post_ids ?? {},
    errorReason: row.error_reason ?? undefined,
    metricsSynced: hasMetrics,
    metricsSyncedAt: row.metrics_synced_at ?? null,
    engagement: {
      reach: reach ?? 0,
      impressions: impressions ?? 0,
      likes: likes ?? 0,
      comments: comments ?? 0,
      shares: shares ?? 0,
      clicks: clicks ?? 0,
    },
  };
}

const POST_SELECT = `
  SELECT p.*,
         e.title AS event_title,
         u.full_name AS author_name,
         SUM(m.reach)::int AS reach_sum,
         SUM(m.impressions)::int AS impressions_sum,
         SUM(m.likes)::int AS likes_sum,
         SUM(m.comments)::int AS comments_sum,
         SUM(m.shares)::int AS shares_sum,
         SUM(m.clicks)::int AS clicks_sum,
         MAX(m.synced_at) AS metrics_synced_at
  FROM social_posts p
  LEFT JOIN events e ON e.id = p.event_id
  LEFT JOIN users u ON u.id = p.author_id
  LEFT JOIN social_post_metrics m ON m.social_post_id = p.id
`;

async function listPosts(organizationId) {
  const { rows } = await db.query(
    `${POST_SELECT}
     WHERE p.organization_id = $1
     GROUP BY p.id, e.title, u.full_name
     ORDER BY p.scheduled_at ASC`,
    [organizationId]
  );
  return rows.map(postFromRow);
}

async function findPostById(id, organizationId) {
  const { rows } = await db.query(
    `${POST_SELECT}
     WHERE p.id = $1 AND p.organization_id = $2
     GROUP BY p.id, e.title, u.full_name`,
    [id, organizationId]
  );
  return postFromRow(rows[0]);
}

async function createPost(organizationId, input, authorId) {
  const { rows } = await db.query(
    `INSERT INTO social_posts
       (organization_id, event_id, title, caption, hashtags, platforms, format, media_asset_id, media_url, media_type, scheduled_at, status, author_id, approved_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING id`,
    [
      organizationId,
      input.eventId || null,
      input.title.trim(),
      input.caption.trim(),
      input.hashtags || [],
      input.platforms || [],
      input.format || "Post",
      input.mediaAssetId || null,
      input.mediaUrl || null,
      input.mediaType || null,
      input.scheduledAt,
      input.status,
      authorId,
      input.approvedBy || null,
    ]
  );
  return findPostById(rows[0].id, organizationId);
}

async function updatePost(id, organizationId, changes) {
  const sets = ["updated_at = now()"];
  const params = [id, organizationId];

  if (changes.status !== undefined) {
    params.push(changes.status);
    sets.push(`status = $${params.length}`);
    // A status change ends any publishing attempt in progress.
    sets.push("publish_claimed_at = NULL");
  }
  if (changes.approvedBy !== undefined) {
    params.push(changes.approvedBy);
    sets.push(`approved_by = $${params.length}`);
  }
  if (changes.publishedAt !== undefined) {
    params.push(changes.publishedAt);
    sets.push(`published_at = $${params.length}`);
  }
  if (changes.scheduledAt !== undefined) {
    params.push(changes.scheduledAt);
    sets.push(`scheduled_at = $${params.length}`);
  }
  if (changes.externalPostIds !== undefined) {
    params.push(JSON.stringify(changes.externalPostIds));
    sets.push(`external_post_ids = $${params.length}`);
  }
  if (changes.errorReason !== undefined) {
    params.push(changes.errorReason);
    sets.push(`error_reason = $${params.length}`);
  }

  const { rows } = await db.query(
    `UPDATE social_posts SET ${sets.join(", ")} WHERE id = $1 AND organization_id = $2 RETURNING id`,
    params
  );
  if (!rows[0]) return null;
  return findPostById(rows[0].id, organizationId);
}

// Marks one post as being published. False when a publish is already running,
// so the same post is never sent to Meta twice at once.
async function claimForPublishing(id, organizationId) {
  const { rowCount } = await db.query(
    `UPDATE social_posts SET publish_claimed_at = now()
     WHERE id = $1 AND organization_id = $2 AND publish_claimed_at IS NULL`,
    [id, organizationId]
  );
  return rowCount > 0;
}

// Claims approved posts whose time has come (at most a day late), oldest
// first. SKIP LOCKED lets several servers run this at once without overlap.
async function claimDuePosts(limit) {
  const { rows } = await db.query(
    `UPDATE social_posts SET publish_claimed_at = now()
     WHERE id IN (
       SELECT id FROM social_posts
       WHERE status = 'SCHEDULED'
         AND approved_by IS NOT NULL
         AND publish_claimed_at IS NULL
         AND scheduled_at <= now()
         AND scheduled_at > now() - interval '24 hours'
       ORDER BY scheduled_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING id, organization_id`,
    [limit]
  );
  return rows.map((r) => ({ id: r.id, organizationId: r.organization_id }));
}

// Fails posts that can no longer be published safely: approved posts more than
// a day past their time (for example while the server was down), and publishes
// interrupted mid-way (the post may or may not be live, so it is not retried).
async function failStalePosts() {
  const { rows } = await db.query(
    `UPDATE social_posts
     SET status = 'FAILED',
         error_reason = CASE
           WHEN publish_claimed_at IS NULL
             THEN 'Missed its scheduled time by more than a day. Reschedule it or publish it now.'
           ELSE 'Publishing was interrupted. Check your Facebook or Instagram page before publishing again.'
         END,
         publish_claimed_at = NULL,
         updated_at = now()
     WHERE status <> 'PUBLISHED'
       AND (
         publish_claimed_at < now() - interval '15 minutes'
         OR (status = 'SCHEDULED' AND approved_by IS NOT NULL AND publish_claimed_at IS NULL
             AND scheduled_at <= now() - interval '24 hours')
       )
     RETURNING id, organization_id, event_id, title, author_id, approved_by, error_reason`
  );
  return rows.map((r) => ({
    id: r.id,
    organizationId: r.organization_id,
    eventId: r.event_id,
    title: r.title,
    authorId: r.author_id,
    approvedBy: r.approved_by,
    errorReason: r.error_reason,
  }));
}

async function deletePost(id, organizationId) {
  const { rowCount } = await db.query(
    "DELETE FROM social_posts WHERE id = $1 AND organization_id = $2",
    [id, organizationId]
  );
  return rowCount > 0;
}

async function savePostMetrics(organizationId, socialPostId, platform, metrics) {
  await db.query(
    `INSERT INTO social_post_metrics
       (organization_id, social_post_id, platform, reach, impressions, likes, comments, shares, clicks, synced_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     ON CONFLICT (social_post_id, platform) DO UPDATE SET
       reach = EXCLUDED.reach,
       impressions = EXCLUDED.impressions,
       likes = EXCLUDED.likes,
       comments = EXCLUDED.comments,
       shares = EXCLUDED.shares,
       clicks = EXCLUDED.clicks,
       synced_at = now()`,
    [
      organizationId,
      socialPostId,
      platform,
      metrics.reach,
      metrics.impressions,
      metrics.likes,
      metrics.comments,
      metrics.shares,
      metrics.clicks,
    ]
  );
}

async function getOrganizationEventAnalytics(organizationId) {
  const { rows } = await db.query(
    `SELECT e.id, e.title, e.starts_at, e.ends_at, e.capacity, e.status,
            COALESCE(reg.reg_count, 0)::int AS registration_count,
            COALESCE(reg.reg_attended, 0)::int AS reg_attended_count,
            COALESCE(gst.guest_count, 0)::int AS guest_count,
            COALESCE(gst.guest_attended, 0)::int AS guest_attended_count,
            COALESCE(gst.vip_count, 0)::int AS vip_count
     FROM events e
     LEFT JOIN (
       SELECT event_id,
              COUNT(*)::int AS reg_count,
              COUNT(*) FILTER (WHERE attended = true)::int AS reg_attended
       FROM registrations
       GROUP BY event_id
     ) reg ON reg.event_id = e.id
     LEFT JOIN (
       SELECT event_id,
              COUNT(*)::int AS guest_count,
              COUNT(*) FILTER (WHERE attended = true)::int AS guest_attended,
              COUNT(*) FILTER (WHERE category = 'VIP Guest')::int AS vip_count
       FROM event_guests
       GROUP BY event_id
     ) gst ON gst.event_id = e.id
     WHERE e.organization_id = $1
     ORDER BY e.starts_at ASC`,
    [organizationId]
  );

  return rows.map((r) => ({
    eventId: r.id,
    title: r.title,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    capacity: Number(r.capacity),
    status: r.status,
    registrationsCount: Number(r.registration_count) + Number(r.guest_count),
    registeredUsersCount: Number(r.registration_count),
    manualGuestsCount: Number(r.guest_count),
    checkedInCount: Number(r.reg_attended_count) + Number(r.guest_attended_count),
    vipCount: Number(r.vip_count),
  }));
}

module.exports = {
  PLATFORMS,
  POST_STATUSES,
  listAccounts,
  upsertAccount,
  disconnectAccount,
  listPosts,
  findPostById,
  createPost,
  updatePost,
  claimForPublishing,
  claimDuePosts,
  failStalePosts,
  deletePost,
  savePostMetrics,
  getOrganizationEventAnalytics,
};
