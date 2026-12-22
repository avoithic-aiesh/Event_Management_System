const GRAPH_BASE = "https://graph.facebook.com/v21.0";

const REQUIRED_PERMISSIONS = {
  facebook: ["pages_manage_posts", "pages_read_engagement"],
  instagram: ["instagram_basic", "instagram_content_publish", "instagram_manage_insights"],
};

async function graphRequest(path, { method = "GET", accessToken, body } = {}) {
  const url = new URL(`${GRAPH_BASE}${path}`);
  if (method === "GET" && accessToken) {
    url.searchParams.set("access_token", accessToken);
  }

  const init = { method, headers: {} };
  if (method !== "GET") {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify({ ...(body || {}), access_token: accessToken });
  }

  let res;
  try {
    res = await fetch(url.toString(), init);
  } catch {
    return {
      ok: false,
      status: 502,
      error: "Could not reach official Meta Graph API (graph.facebook.com).",
    };
  }

  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }

  if (!res.ok || data.error) {
    const errMsg =
      data?.error?.message || `Meta Graph API returned HTTP ${res.status}.`;
    const code = data?.error?.code;
    return {
      ok: false,
      status: res.status,
      code,
      error: errMsg,
      isTokenExpired: code === 190 || res.status === 401,
    };
  }

  return { ok: true, data };
}

/**
 * Verifies an organization's Facebook Page or Instagram Professional account
 * directly against Meta Graph API and inspects granted token permissions.
 */
async function verifyMetaConnection({ platform, externalAccountId, accessToken }) {
  if (!accessToken || typeof accessToken !== "string" || accessToken.trim().length < 20) {
    return {
      ok: false,
      status: "DISCONNECTED",
      error: "A valid Meta Graph API access token is required.",
      permissions: [],
    };
  }
  if (!externalAccountId || typeof externalAccountId !== "string") {
    return {
      ok: false,
      status: "DISCONNECTED",
      error:
        platform === "facebook"
          ? "A valid Facebook Page ID is required."
          : "A valid Instagram Business/Creator Account ID is required.",
      permissions: [],
    };
  }

  const token = accessToken.trim();
  const targetId = encodeURIComponent(externalAccountId.trim());

  const fields = platform === "instagram" ? "id,username,name" : "id,name,username";
  const accountRes = await graphRequest(`/${targetId}?fields=${fields}`, { accessToken: token });
  if (!accountRes.ok) {
    return {
      ok: false,
      status: accountRes.isTokenExpired ? "TOKEN_EXPIRED" : "DISCONNECTED",
      error: accountRes.error,
      permissions: [],
    };
  }

  const permRes = await graphRequest("/me/permissions", { accessToken: token });
  let granted = [];
  if (permRes.ok && Array.isArray(permRes.data?.data)) {
    granted = permRes.data.data
      .filter((p) => p.status === "granted")
      .map((p) => p.permission);
  }

  const required = REQUIRED_PERMISSIONS[platform] || [];
  const missing = required.filter((reqPerm) => !granted.includes(reqPerm));

  if (granted.length > 0 && missing.length > 0) {
    return {
      ok: false,
      status: "MISSING_PERMISSIONS",
      error: `Missing required Meta permissions: ${missing.join(", ")}`,
      permissions: granted,
      accountName: accountRes.data.name || accountRes.data.username || externalAccountId,
      username: accountRes.data.username || null,
    };
  }

  return {
    ok: true,
    status: "CONNECTED",
    permissions: granted,
    accountName: accountRes.data.name || accountRes.data.username || externalAccountId,
    username: accountRes.data.username || null,
  };
}

/**
 * Publishes a post to an authorized Meta Facebook Page or Instagram Professional Account.
 * Returns { ok, externalPostId, error, status }. Never fakes success.
 */
async function publishToMetaPlatform({ account, post }) {
  if (!account || account.status !== "CONNECTED" || !account.accessToken || !account.externalAccountId) {
    return {
      ok: false,
      error: `${account?.platform || "Social"} account is not connected to Meta Graph API.`,
    };
  }

  const fullMessage = [post.caption, ...(post.hashtags || [])].filter(Boolean).join("\n\n");
  const accountId = encodeURIComponent(account.externalAccountId);

  if (account.platform === "facebook") {
    const res = await graphRequest(`/${accountId}/feed`, {
      method: "POST",
      accessToken: account.accessToken,
      body: {
        message: fullMessage,
        ...(post.mediaUrl && /^https?:\/\//i.test(post.mediaUrl) ? { link: post.mediaUrl } : {}),
      },
    });
    if (!res.ok) {
      return { ok: false, error: res.error, isTokenExpired: res.isTokenExpired };
    }
    return { ok: true, externalPostId: res.data.id };
  }

  if (account.platform === "instagram") {
    if (!post.mediaUrl || !/^https?:\/\//i.test(post.mediaUrl)) {
      return {
        ok: false,
        error: "Instagram Graph API requires a publicly accessible HTTPS image or video URL.",
      };
    }

    const mediaPayload =
      post.mediaType === "video"
        ? { media_type: "REELS", video_url: post.mediaUrl, caption: fullMessage }
        : { image_url: post.mediaUrl, caption: fullMessage };

    const container = await graphRequest(`/${accountId}/media`, {
      method: "POST",
      accessToken: account.accessToken,
      body: mediaPayload,
    });
    if (!container.ok || !container.data.id) {
      return { ok: false, error: container.error || "Failed to create Instagram media container.", isTokenExpired: container.isTokenExpired };
    }

    const published = await graphRequest(`/${accountId}/media_publish`, {
      method: "POST",
      accessToken: account.accessToken,
      body: { creation_id: container.data.id },
    });
    if (!published.ok || !published.data.id) {
      return { ok: false, error: published.error || "Failed to publish Instagram media.", isTokenExpired: published.isTokenExpired };
    }
    return { ok: true, externalPostId: published.data.id };
  }

  return { ok: false, error: `Unsupported platform: ${account.platform}` };
}

/**
 * Retrieves official post insights from Meta Graph API for a published post.
 */
async function fetchPostMetrics({ account, platform, externalPostId }) {
  if (!account || account.status !== "CONNECTED" || !account.accessToken || !externalPostId) {
    return {
      ok: false,
      error: "Account disconnected or post was not published via Meta API.",
    };
  }

  const metricNames =
    platform === "facebook"
      ? "post_impressions_unique,post_impressions,post_clicks"
      : "reach,impressions,likes,comments,shares";

  const insights = await graphRequest(
    `/${encodeURIComponent(externalPostId)}/insights?metric=${metricNames}`,
    { accessToken: account.accessToken }
  );

  if (!insights.ok) {
    return {
      ok: false,
      error: insights.error,
      isTokenExpired: insights.isTokenExpired,
    };
  }

  const values = {};
  for (const entry of insights.data?.data || []) {
    const val = entry?.values?.[0]?.value;
    if (typeof val === "number") values[entry.name] = val;
  }

  return {
    ok: true,
    metrics: {
      reach: values.post_impressions_unique ?? values.reach ?? null,
      impressions: values.post_impressions ?? values.impressions ?? null,
      likes: values.likes ?? null,
      comments: values.comments ?? null,
      shares: values.shares ?? null,
      clicks: values.post_clicks ?? null,
    },
  };
}

module.exports = {
  REQUIRED_PERMISSIONS,
  verifyMetaConnection,
  publishToMetaPlatform,
  fetchPostMetrics,
};
