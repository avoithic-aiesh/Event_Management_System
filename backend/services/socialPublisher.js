// Publishing social posts to Meta, shared by the "Publish" button and the
// background job that publishes approved posts at their scheduled time.
const Social = require("../models/Social");
const User = require("../models/User");
const Notification = require("../models/Notification");
const metaGraph = require("./metaGraph");

// Posts published per job run; the rest wait for the next minute.
const POSTS_PER_RUN = 10;

/**
 * Sends a post (already claimed with Social.claimForPublishing or
 * claimDuePosts) to each of its platforms and records the outcome.
 * Returns { post, failures }; the post ends PUBLISHED or FAILED.
 */
async function publishPost(post, organizationId) {
  const accounts = await Social.listAccounts(organizationId, { includeTokens: true });
  const accountMap = new Map(accounts.map((a) => [a.platform, a]));

  const externalIds = { ...(post.externalPostIds || {}) };
  const failures = [];

  for (const platform of post.platforms) {
    const account = accountMap.get(platform);
    let result;
    try {
      result = await metaGraph.publishToMetaPlatform({ account, post });
    } catch (err) {
      console.error(`Publishing post ${post.id} to ${platform} failed:`, err.message);
      result = { ok: false, error: "Unexpected error while publishing" };
    }

    if (result.ok) {
      externalIds[platform] = result.externalPostId;
    } else {
      failures.push(`${platform}: ${result.error}`);
      if (result.isTokenExpired && account) {
        await Social.upsertAccount(organizationId, {
          ...account,
          status: "TOKEN_EXPIRED",
          syncError: result.error,
        });
      }
    }
  }

  if (failures.length > 0) {
    const failed = await Social.updatePost(post.id, organizationId, {
      status: "FAILED",
      externalPostIds: externalIds,
      errorReason: failures.join(" | "),
    });
    return { post: failed, failures };
  }

  const published = await Social.updatePost(post.id, organizationId, {
    status: "PUBLISHED",
    publishedAt: new Date().toISOString(),
    externalPostIds: externalIds,
    errorReason: null,
  });
  return { post: published, failures };
}

// Tells the author and approver (and the owner, on failure) once each.
async function notifyOutcome({ organizationId, eventId, authorId, approvedBy }, message, { includeOwner }) {
  const recipients = new Set([authorId, approvedBy].filter(Boolean));
  if (includeOwner) {
    const owner = await User.findOwner(organizationId).catch(() => null);
    if (owner) recipients.add(owner.id);
  }
  await Promise.all(
    [...recipients].map((userId) =>
      Notification.create({ userId, eventId: eventId || null, message }).catch(() => {})
    )
  );
}

/** Background job: fail stale posts, then publish approved posts that are due. */
async function publishDuePosts() {
  const stale = await Social.failStalePosts();
  for (const post of stale) {
    await notifyOutcome(post, `Scheduled post "${post.title}" was not published: ${post.errorReason}`, {
      includeOwner: true,
    });
  }

  const claimed = await Social.claimDuePosts(POSTS_PER_RUN);
  let published = 0;
  let failed = stale.length;
  for (const { id, organizationId } of claimed) {
    const post = await Social.findPostById(id, organizationId);
    if (!post) continue;
    const result = await publishPost(post, organizationId);
    if (result.failures.length === 0) {
      published += 1;
      await notifyOutcome(post, `Your scheduled post "${post.title}" was published.`, { includeOwner: false });
    } else {
      failed += 1;
      await notifyOutcome(
        post,
        `Scheduled post "${post.title}" failed to publish: ${result.failures.join(" | ")}`,
        { includeOwner: true }
      );
    }
  }
  return { published, failed };
}

module.exports = { publishPost, publishDuePosts };
