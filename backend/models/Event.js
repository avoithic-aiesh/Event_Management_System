const db = require("../config/db");

const STATUSES = ["DRAFT", "PUBLISHED", "CANCELLED"];

// Suggested event categories. Used by the AI draft assistant to pick a category.
// Event create/update does not enforce this list, so existing rows stay valid.
const EVENT_CATEGORIES = [
  "Workshop",
  "Seminar",
  "Cultural",
  "Concert",
  "Sports",
  "Competition",
  "Meetup",
  "Volunteering",
  "Other",
];

const READ_COLUMNS = `
  e.id, e.organization_id, o.name AS organization_name,
  o.verification_status AS organization_verification_status,
  e.title, e.description, e.venue, e.starts_at, e.ends_at,
  e.capacity, e.status, e.category, e.tags, e.image_url,
  e.address, e.city,
  e.created_by, e.created_at,
  (
    SELECT COUNT(*)::int
    FROM registrations r
    WHERE r.event_id = e.id
  ) AS registered_count
`;

const UPDATABLE = {
  title: "title",
  description: "description",
  venue: "venue",
  startsAt: "starts_at",
  endsAt: "ends_at",
  capacity: "capacity",
  status: "status",
  category: "category",
  tags: "tags",
  imageUrl: "image_url",
  address: "address",
  city: "city",
};

function fromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id ?? null,
    organizationName: row.organization_name ?? null,
    organizationVerified: row.organization_verification_status === "VERIFIED",
    title: row.title,
    description: row.description,
    venue: row.venue,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    capacity: row.capacity,
    registeredCount:
      row.registered_count === undefined
        ? undefined
        : Number(row.registered_count),
    status: row.status,
    category: row.category ?? null,
    tags: row.tags ?? [],
    imageUrl: row.image_url ?? null,
    address: row.address ?? null,
    city: row.city ?? null,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, "\\$&");
}

async function list({
  onlyPublished = true,
  organizationId,
  search,
  category,
  from,
  to,
  page,
  limit,
} = {}) {
  const where = [];
  const params = [];

  if (onlyPublished) {
    // Public listings: published events of verified organizations only.
    where.push("e.status = 'PUBLISHED'");
    where.push(
      `EXISTS (SELECT 1 FROM organizations vo
               WHERE vo.id = e.organization_id AND vo.verification_status = 'VERIFIED')`
    );
  }
  if (organizationId) {
    params.push(organizationId);
    where.push(`e.organization_id = $${params.length}`);
  }
  if (search) {
    params.push(`%${escapeLike(String(search))}%`);
    where.push(`(e.title ILIKE $${params.length} OR e.venue ILIKE $${params.length})`);
  }
  if (category) {
    params.push(category);
    where.push(`e.category = $${params.length}`);
  }
  if (from) {
    params.push(from);
    where.push(`e.starts_at >= $${params.length}`);
  }
  if (to) {
    params.push(to);
    where.push(`e.starts_at <= $${params.length}`);
  }

  const whereSql = where.length ? ` WHERE ${where.join(" AND ")}` : "";

  const counted = await db.query(
    `SELECT COUNT(*)::int AS total FROM events e${whereSql}`,
    params
  );
  const total = counted.rows[0].total;

  const readParams = [...params];
  let paging = "";
  if (limit !== undefined && limit !== null) {
    const currentPage = page && page > 0 ? page : 1;
    readParams.push(limit, (currentPage - 1) * limit);
    paging = ` LIMIT $${readParams.length - 1} OFFSET $${readParams.length}`;
  }

  const { rows } = await db.query(
    `SELECT ${READ_COLUMNS}
     FROM events e
     LEFT JOIN organizations o ON o.id = e.organization_id
     ${whereSql}
     ORDER BY e.starts_at ASC${paging}`,
    readParams
  );
  return { events: rows.map(fromRow), total };
}

async function findById(id, { publicOnly = false, organizationId = null } = {}) {
  const where = ["e.id = $1"];
  const params = [id];
  if (publicOnly) where.push("e.status <> 'DRAFT'");
  if (organizationId) {
    params.push(organizationId);
    where.push(`e.organization_id = $${params.length}`);
  }
  const { rows } = await db.query(
    `SELECT ${READ_COLUMNS}
     FROM events e
     LEFT JOIN organizations o ON o.id = e.organization_id
     WHERE ${where.join(" AND ")}`,
    params
  );
  return fromRow(rows[0]);
}

async function create({
  organizationId,
  title,
  description = "",
  venue,
  startsAt,
  endsAt,
  capacity,
  status = "DRAFT",
  category = null,
  tags = [],
  imageUrl = null,
  address = null,
  city = null,
  createdBy,
}) {
  const { rows } = await db.query(
    `INSERT INTO events
       (organization_id, title, description, venue, starts_at, ends_at, capacity, status, category, tags, image_url, address, city, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING id`,
    [
      organizationId,
      title,
      description,
      venue,
      startsAt,
      endsAt,
      capacity,
      status,
      category,
      tags,
      imageUrl,
      address,
      city,
      createdBy,
    ]
  );
  return findById(rows[0].id);
}

async function update(id, changes) {
  const keys = Object.keys(changes).filter((key) => key in UPDATABLE);
  if (keys.length === 0) return findById(id);

  const sets = keys.map((key, i) => `${UPDATABLE[key]} = $${i + 2}`).join(", ");
  await db.query(
    `UPDATE events SET ${sets} WHERE id = $1`,
    [id, ...keys.map((key) => changes[key])]
  );
  return findById(id);
}

async function remove(id) {
  const { rowCount } = await db.query("DELETE FROM events WHERE id = $1", [id]);
  return rowCount > 0;
}

// Events at the same venue (case-insensitive, not cancelled) whose time overlaps
// [startsAt, endsAt). Events of other organizations are reported without their id
// or title, so one organizer never learns another organizer's private plans.
async function findVenueConflicts({ venue, startsAt, endsAt, organizationId, excludeId = null }) {
  const { rows } = await db.query(
    `SELECT id, title, starts_at, ends_at, organization_id
     FROM events
     WHERE LOWER(TRIM(venue)) = LOWER(TRIM($1))
       AND status <> 'CANCELLED'
       AND starts_at < $3
       AND ends_at > $2
       AND ($4::uuid IS NULL OR id <> $4::uuid)
     ORDER BY starts_at`,
    [venue, startsAt, endsAt, excludeId]
  );
  return rows.map((row) => {
    const own = row.organization_id === organizationId;
    return {
      id: own ? row.id : null,
      title: own ? row.title : "Booked by another organization",
      startsAt: row.starts_at,
      endsAt: row.ends_at,
    };
  });
}

module.exports = {
  STATUSES,
  EVENT_CATEGORIES,
  list,
  findById,
  create,
  update,
  remove,
  findVenueConflicts,
};
