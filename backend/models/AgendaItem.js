const db = require('../config/db');

function fromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    eventId: row.event_id,
    title: row.title,
    description: row.description,
    itemType: row.item_type,
    speakerName: row.speaker_name,
    location: row.location,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    position: row.position,
    createdAt: row.created_at,
  };
}

async function listByEvent(eventId) {
  const { rows } = await db.query(
    "SELECT * FROM event_agenda_items WHERE event_id = $1 ORDER BY position ASC, starts_at ASC",
    [eventId]
  );
  return rows.map(fromRow);
}

async function create({ eventId, title, description, itemType, speakerName, location, startsAt, endsAt, position }) {
  const { rows } = await db.query(
    "INSERT INTO event_agenda_items (event_id, title, description, item_type, speaker_name, location, starts_at, ends_at, position, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now()) RETURNING *",
    [eventId, title, description || "", itemType || "SESSION", speakerName || null, location || null, startsAt, endsAt, position || 0]
  );
  return fromRow(rows[0]);
}

async function update(itemId, changes) {
  const fields = [];
  const params = [itemId];
  let p = 2;

  if (changes.title !== undefined) {
    fields.push("title = $" + p);
    params.push(changes.title);
    p++;
  }
  if (changes.description !== undefined) {
    fields.push("description = $" + p);
    params.push(changes.description);
    p++;
  }
  if (changes.itemType !== undefined) {
    fields.push("item_type = $" + p);
    params.push(changes.itemType);
    p++;
  }
  if (changes.speakerName !== undefined) {
    fields.push("speaker_name = $" + p);
    params.push(changes.speakerName);
    p++;
  }
  if (changes.location !== undefined) {
    fields.push("location = $" + p);
    params.push(changes.location);
    p++;
  }
  if (changes.startsAt !== undefined) {
    fields.push("starts_at = $" + p);
    params.push(changes.startsAt);
    p++;
  }
  if (changes.endsAt !== undefined) {
    fields.push("ends_at = $" + p);
    params.push(changes.endsAt);
    p++;
  }
  if (changes.position !== undefined) {
    fields.push("position = $" + p);
    params.push(changes.position);
    p++;
  }

  if (fields.length === 0) return findById(itemId);

  fields.push("updated_at = now()");
  const sql = "UPDATE event_agenda_items SET " + fields.join(", ") + " WHERE id = $1 RETURNING *";
  const { rows } = await db.query(sql, params);
  return fromRow(rows[0]);
}

async function remove(itemId) {
  const { rowCount } = await db.query("DELETE FROM event_agenda_items WHERE id = $1", [itemId]);
  return rowCount > 0;
}

async function reorder(orderedIds) {
  const values = orderedIds.map((id, i) => "($" + (i + 1) + ", " + (i + 1) + ")").join(", ");
  const { rows } = await db.query(
    "UPDATE event_agenda_items SET position = v.position FROM (VALUES " + values + ") AS v(id, position) WHERE event_agenda_items.id = v.id RETURNING *",
    orderedIds.flat()
  );
  return rows.map(fromRow);
}

async function findById(id) {
  const { rows } = await db.query("SELECT * FROM event_agenda_items WHERE id = $1", [id]);
  return fromRow(rows[0]);
}

module.exports = { listByEvent, create, update, remove, reorder, findById };