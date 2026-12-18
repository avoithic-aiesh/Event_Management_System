const db = require("../config/db");

function fromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    eventId: row.event_id,
    title: row.title,
    description: row.description,
    itemType: row.item_type,
    speakerName: row.speaker_name ?? null,
    location: row.location ?? null,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function listByEvent(eventId) {
  const { rows } = await db.query(
    "SELECT * FROM event_agenda_items WHERE event_id = $1 ORDER BY starts_at ASC, created_at ASC",
    [eventId]
  );
  return rows.map(fromRow);
}

async function findById(id, eventId) {
  const sql = eventId
    ? "SELECT * FROM event_agenda_items WHERE id = $1 AND event_id = $2"
    : "SELECT * FROM event_agenda_items WHERE id = $1";
  const params = eventId ? [id, eventId] : [id];
  const { rows } = await db.query(sql, params);
  return fromRow(rows[0]);
}

async function countByEvent(eventId) {
  const { rows } = await db.query(
    "SELECT COUNT(*)::int AS count FROM event_agenda_items WHERE event_id = $1",
    [eventId]
  );
  return Number(rows[0].count);
}

async function create({
  eventId,
  title,
  description = "",
  itemType = "SESSION",
  speakerName = null,
  location = null,
  startsAt,
  endsAt,
}) {
  const { rows } = await db.query(
    `INSERT INTO event_agenda_items
       (event_id, title, description, item_type, speaker_name, location, starts_at, ends_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [eventId, title, description, itemType, speakerName, location, startsAt, endsAt]
  );
  return fromRow(rows[0]);
}

const UPDATABLE = {
  title: "title",
  description: "description",
  itemType: "item_type",
  speakerName: "speaker_name",
  location: "location",
  startsAt: "starts_at",
  endsAt: "ends_at",
};

async function update(itemId, eventId, changes) {
  const keys = Object.keys(changes).filter((k) => k in UPDATABLE);
  if (keys.length === 0) return findById(itemId, eventId);

  const sets = keys.map((k, i) => `${UPDATABLE[k]} = $${i + 3}`);
  sets.push("updated_at = now()");

  const { rows } = await db.query(
    `UPDATE event_agenda_items SET ${sets.join(", ")} WHERE id = $1 AND event_id = $2 RETURNING *`,
    [itemId, eventId, ...keys.map((k) => changes[k])]
  );
  return fromRow(rows[0]);
}

async function remove(itemId, eventId) {
  const { rowCount } = await db.query(
    "DELETE FROM event_agenda_items WHERE id = $1 AND event_id = $2",
    [itemId, eventId]
  );
  return rowCount > 0;
}

module.exports = { listByEvent, findById, countByEvent, create, update, remove };
