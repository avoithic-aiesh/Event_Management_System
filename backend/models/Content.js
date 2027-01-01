const db = require("../config/db");

function mediaFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    eventId: row.event_id ?? "",
    eventTitle: row.event_title ?? "General",
    title: row.title,
    type: row.type,
    url: row.url,
    sizeLabel: row.size_label ?? undefined,
    dimensions: row.dimensions ?? undefined,
    duration: row.duration ?? undefined,
    tags: row.tags ?? [],
    featuredPoster: row.featured_poster === true,
    uploadedAt: row.uploaded_at,
  };
}

async function listMedia(organizationId) {
  const { rows } = await db.query(
    `SELECT m.*, e.title AS event_title
     FROM media_assets m
     LEFT JOIN events e ON e.id = m.event_id
     WHERE m.organization_id = $1
     ORDER BY m.uploaded_at DESC`,
    [organizationId]
  );
  return rows.map(mediaFromRow);
}

async function createMedia(organizationId, input, uploadedBy) {
  const { rows } = await db.query(
    `INSERT INTO media_assets
       (organization_id, event_id, title, type, url, size_label, dimensions, duration, tags, featured_poster, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING id`,
    [
      organizationId,
      input.eventId || null,
      input.title.trim(),
      input.type,
      input.url.trim(),
      input.sizeLabel || null,
      input.dimensions || null,
      input.duration || null,
      input.tags || [],
      Boolean(input.featuredPoster),
      uploadedBy,
    ]
  );
  const list = await listMedia(organizationId);
  return list.find((m) => m.id === rows[0].id);
}

async function deleteMedia(id, organizationId) {
  const { rowCount } = await db.query(
    "DELETE FROM media_assets WHERE id = $1 AND organization_id = $2",
    [id, organizationId]
  );
  return rowCount > 0;
}

async function setFeaturedPoster(id, eventId, organizationId) {
  await db.query(
    `UPDATE media_assets
     SET featured_poster = (id = $1)
     WHERE organization_id = $2 AND event_id = $3`,
    [id, organizationId, eventId]
  );
  return listMedia(organizationId);
}

async function getPromoCopy(eventId, organizationId) {
  const { rows } = await db.query(
    "SELECT * FROM event_promo_copies WHERE event_id = $1 AND organization_id = $2",
    [eventId, organizationId]
  );
  const row = rows[0];
  if (!row) return null;
  return {
    eventId: row.event_id,
    headline: row.headline,
    shortTeaser: row.short_teaser,
    fullDescription: row.full_description,
    instagramCaption: row.instagram_caption,
    facebookPost: row.facebook_post,
    callToAction: row.call_to_action,
    hashtags: row.hashtags ?? [],
    updatedAt: row.updated_at,
  };
}

async function savePromoCopy(eventId, organizationId, input) {
  const { rows } = await db.query(
    `INSERT INTO event_promo_copies
       (event_id, organization_id, headline, short_teaser, full_description, instagram_caption, facebook_post, call_to_action, hashtags, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     ON CONFLICT (event_id) DO UPDATE SET
       headline = EXCLUDED.headline,
       short_teaser = EXCLUDED.short_teaser,
       full_description = EXCLUDED.full_description,
       instagram_caption = EXCLUDED.instagram_caption,
       facebook_post = EXCLUDED.facebook_post,
       call_to_action = EXCLUDED.call_to_action,
       hashtags = EXCLUDED.hashtags,
       updated_at = now()
     RETURNING *`,
    [
      eventId,
      organizationId,
      input.headline || "",
      input.shortTeaser || "",
      input.fullDescription || "",
      input.instagramCaption || "",
      input.facebookPost || "",
      input.callToAction || "",
      Array.isArray(input.hashtags) ? input.hashtags : [],
    ]
  );
  const row = rows[0];
  return {
    eventId: row.event_id,
    headline: row.headline,
    shortTeaser: row.short_teaser,
    fullDescription: row.full_description,
    instagramCaption: row.instagram_caption,
    facebookPost: row.facebook_post,
    callToAction: row.call_to_action,
    hashtags: row.hashtags ?? [],
    updatedAt: row.updated_at,
  };
}

async function listIdeas(organizationId) {
  const { rows } = await db.query(
    `SELECT c.*, e.title AS event_title, u.full_name AS author_name
     FROM content_ideas c
     LEFT JOIN events e ON e.id = c.event_id
     LEFT JOIN users u ON u.id = c.created_by
     WHERE c.organization_id = $1
     ORDER BY c.created_at DESC`,
    [organizationId]
  );
  return rows.map((r) => ({
    id: r.id,
    organizationId: r.organization_id,
    eventId: r.event_id ?? null,
    eventTitle: r.event_title ?? null,
    title: r.title,
    notes: r.notes,
    status: r.status,
    authorName: r.author_name ?? "Organizer",
    createdAt: r.created_at,
  }));
}

async function createIdea(organizationId, input, createdBy) {
  const { rows } = await db.query(
    `INSERT INTO content_ideas (organization_id, event_id, title, notes, status, created_by)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      organizationId,
      input.eventId || null,
      input.title.trim(),
      (input.notes || "").trim(),
      input.status || "IDEA",
      createdBy,
    ]
  );
  const all = await listIdeas(organizationId);
  return all.find((i) => i.id === rows[0].id);
}

async function updateIdeaStatus(id, organizationId, status) {
  const { rows } = await db.query(
    "UPDATE content_ideas SET status = $3 WHERE id = $1 AND organization_id = $2 RETURNING id",
    [id, organizationId, status]
  );
  if (!rows[0]) return null;
  const all = await listIdeas(organizationId);
  return all.find((i) => i.id === id);
}

async function deleteIdea(id, organizationId) {
  const { rowCount } = await db.query(
    "DELETE FROM content_ideas WHERE id = $1 AND organization_id = $2",
    [id, organizationId]
  );
  return rowCount > 0;
}

async function getOrganizationSettings(organizationId) {
  const { rows } = await db.query(
    `SELECT o.id, o.name, o.slug, o.created_at,
            s.timezone, s.contact_email, s.updated_at
     FROM organizations o
     LEFT JOIN organization_settings s ON s.organization_id = o.id
     WHERE o.id = $1`,
    [organizationId]
  );
  const row = rows[0];
  if (!row) return null;
  return {
    organizationId: row.id,
    name: row.name,
    slug: row.slug,
    timezone: row.timezone || "Asia/Kathmandu",
    contactEmail: row.contact_email || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? null,
  };
}

async function updateOrganizationSettings(organizationId, { name, timezone, contactEmail }) {
  if (name && name.trim().length >= 2) {
    await db.query("UPDATE organizations SET name = $2 WHERE id = $1", [
      organizationId,
      name.trim(),
    ]);
  }
  await db.query(
    `INSERT INTO organization_settings (organization_id, timezone, contact_email, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (organization_id) DO UPDATE SET
       timezone = EXCLUDED.timezone,
       contact_email = EXCLUDED.contact_email,
       updated_at = now()`,
    [organizationId, timezone || "Asia/Kathmandu", contactEmail || null]
  );
  return getOrganizationSettings(organizationId);
}

module.exports = {
  listMedia,
  createMedia,
  deleteMedia,
  setFeaturedPoster,
  getPromoCopy,
  savePromoCopy,
  listIdeas,
  createIdea,
  updateIdeaStatus,
  deleteIdea,
  getOrganizationSettings,
  updateOrganizationSettings,
};
