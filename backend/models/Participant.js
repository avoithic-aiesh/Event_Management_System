const db = require("../config/db");

const RSVP_STATUSES = ["INVITED", "CONFIRMED", "PENDING", "DECLINED", "WAITLISTED"];

function guestFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    eventId: row.event_id,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone ?? undefined,
    category: row.category,
    rsvpStatus: row.rsvp_status,
    plusOneCount: Number(row.plus_one_count || 0),
    dietary: row.dietary ?? undefined,
    notes: row.notes ?? "",
    attended: row.attended === true,
    attendedAt: row.attended_at ?? null,
    registeredAt: row.created_at,
    source: row.source,
    customAnswers: row.custom_answers ?? {},
  };
}

async function listGuests(eventId) {
  const { rows } = await db.query(
    `SELECT * FROM event_guests WHERE event_id = $1 ORDER BY created_at DESC`,
    [eventId]
  );
  return rows.map(guestFromRow);
}

async function addGuest(eventId, input) {
  const { rows } = await db.query(
    `INSERT INTO event_guests
       (event_id, full_name, email, phone, category, rsvp_status, plus_one_count, dietary, notes, source, custom_answers)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING *`,
    [
      eventId,
      input.fullName.trim(),
      input.email.trim().toLowerCase(),
      input.phone ? input.phone.trim() : null,
      input.category || "General",
      input.rsvpStatus || "INVITED",
      Number.isInteger(input.plusOneCount) ? Math.max(0, input.plusOneCount) : 0,
      input.dietary ? input.dietary.trim() : null,
      input.notes ? input.notes.trim() : "",
      input.source || "vip-manual",
      JSON.stringify(input.customAnswers || {}),
    ]
  );
  return guestFromRow(rows[0]);
}

async function updateGuest(eventId, guestId, changes) {
  const sets = [];
  const params = [guestId, eventId];

  if (changes.rsvpStatus !== undefined) {
    params.push(changes.rsvpStatus);
    sets.push(`rsvp_status = $${params.length}`);
  }
  if (changes.category !== undefined) {
    params.push(changes.category);
    sets.push(`category = $${params.length}`);
  }
  if (changes.attended !== undefined) {
    params.push(Boolean(changes.attended));
    sets.push(`attended = $${params.length}`);
    sets.push(
      changes.attended
        ? "attended_at = COALESCE(attended_at, now()), rsvp_status = 'CONFIRMED'"
        : "attended_at = NULL"
    );
  }

  if (sets.length === 0) return null;
  const { rows } = await db.query(
    `UPDATE event_guests SET ${sets.join(", ")} WHERE id = $1 AND event_id = $2 RETURNING *`,
    params
  );
  return guestFromRow(rows[0]);
}

async function removeGuest(eventId, guestId) {
  const { rowCount } = await db.query(
    "DELETE FROM event_guests WHERE id = $1 AND event_id = $2",
    [guestId, eventId]
  );
  return rowCount > 0;
}

async function getFormConfig(eventId) {
  const { rows } = await db.query(
    "SELECT * FROM event_registration_forms WHERE event_id = $1",
    [eventId]
  );
  const row = rows[0];
  if (!row) {
    return {
      eventId,
      enabled: true,
      requireConfirmation: true,
      collectDietary: false,
      allowPlusOne: false,
      confirmationMessage: "Namaste! Your registration is confirmed.",
      fields: [],
      updatedAt: null,
    };
  }
  return {
    eventId: row.event_id,
    enabled: row.enabled,
    requireConfirmation: row.require_confirmation,
    collectDietary: row.collect_dietary,
    allowPlusOne: row.allow_plus_one,
    confirmationMessage: row.confirmation_message,
    fields: Array.isArray(row.fields) ? row.fields : [],
    updatedAt: row.updated_at,
  };
}

async function saveFormConfig(eventId, config) {
  const { rows } = await db.query(
    `INSERT INTO event_registration_forms
       (event_id, enabled, require_confirmation, collect_dietary, allow_plus_one, confirmation_message, fields, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (event_id) DO UPDATE SET
       enabled = EXCLUDED.enabled,
       require_confirmation = EXCLUDED.require_confirmation,
       collect_dietary = EXCLUDED.collect_dietary,
       allow_plus_one = EXCLUDED.allow_plus_one,
       confirmation_message = EXCLUDED.confirmation_message,
       fields = EXCLUDED.fields,
       updated_at = now()
     RETURNING *`,
    [
      eventId,
      config.enabled !== false,
      config.requireConfirmation !== false,
      Boolean(config.collectDietary),
      Boolean(config.allowPlusOne),
      String(config.confirmationMessage || "Namaste! Your registration is confirmed."),
      JSON.stringify(Array.isArray(config.fields) ? config.fields : []),
    ]
  );
  const row = rows[0];
  return {
    eventId: row.event_id,
    enabled: row.enabled,
    requireConfirmation: row.require_confirmation,
    collectDietary: row.collect_dietary,
    allowPlusOne: row.allow_plus_one,
    confirmationMessage: row.confirmation_message,
    fields: Array.isArray(row.fields) ? row.fields : [],
    updatedAt: row.updated_at,
  };
}

function submissionFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    eventId: row.event_id,
    userId: row.user_id,
    email: row.email,
    phone: row.phone ?? undefined,
    dietary: row.dietary ?? undefined,
    plusOneName: row.plus_one_name ?? undefined,
    notes: row.notes ?? undefined,
    customAnswers: row.custom_answers ?? {},
    rsvpStatus: row.rsvp_status,
    category: row.category,
    submittedAt: row.submitted_at,
  };
}

async function listSubmissions(eventId) {
  const { rows } = await db.query(
    "SELECT * FROM participant_submissions WHERE event_id = $1",
    [eventId]
  );
  return rows.map(submissionFromRow);
}

async function upsertSubmission(eventId, userId, email, data) {
  const { rows } = await db.query(
    `INSERT INTO participant_submissions
       (event_id, user_id, email, phone, dietary, plus_one_name, notes, custom_answers, rsvp_status, category, submitted_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
     ON CONFLICT (event_id, email) DO UPDATE SET
       user_id = COALESCE(EXCLUDED.user_id, participant_submissions.user_id),
       phone = COALESCE(EXCLUDED.phone, participant_submissions.phone),
       dietary = COALESCE(EXCLUDED.dietary, participant_submissions.dietary),
       plus_one_name = COALESCE(EXCLUDED.plus_one_name, participant_submissions.plus_one_name),
       notes = COALESCE(EXCLUDED.notes, participant_submissions.notes),
       custom_answers = COALESCE(EXCLUDED.custom_answers, participant_submissions.custom_answers),
       rsvp_status = COALESCE(EXCLUDED.rsvp_status, participant_submissions.rsvp_status),
       category = COALESCE(EXCLUDED.category, participant_submissions.category),
       submitted_at = now()
     RETURNING *`,
    [
      eventId,
      userId,
      email.trim().toLowerCase(),
      data.phone ?? null,
      data.dietary ?? null,
      data.plusOneName ?? null,
      data.notes ?? null,
      JSON.stringify(data.customAnswers || {}),
      data.rsvpStatus || "CONFIRMED",
      data.category || "General",
    ]
  );
  return submissionFromRow(rows[0]);
}

async function listInvitations(eventId) {
  const { rows } = await db.query(
    "SELECT * FROM event_invitations WHERE event_id = $1 ORDER BY sent_at DESC",
    [eventId]
  );
  return rows.map((row) => ({
    id: row.id,
    eventId: row.event_id,
    recipientName: row.recipient_name,
    recipientEmail: row.recipient_email,
    category: row.category,
    channel: row.channel,
    subject: row.subject,
    message: row.message,
    status: row.status,
    rsvpCode: row.rsvp_code,
    sentAt: row.sent_at,
  }));
}

async function createInvitations(eventId, recipients, options, sentBy) {
  const created = [];
  for (const r of recipients) {
    const code = `EVT-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const { rows } = await db.query(
      `INSERT INTO event_invitations
         (event_id, recipient_name, recipient_email, category, channel, subject, message, status, rsvp_code, sent_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'Sent', $8, $9)
       RETURNING *`,
      [
        eventId,
        r.name || r.email.split("@")[0],
        r.email.trim().toLowerCase(),
        options.category || "General",
        options.channel || "In-App",
        options.subject,
        options.message,
        code,
        sentBy,
      ]
    );
    const row = rows[0];
    created.push({
      id: row.id,
      eventId: row.event_id,
      recipientName: row.recipient_name,
      recipientEmail: row.recipient_email,
      category: row.category,
      channel: row.channel,
      subject: row.subject,
      message: row.message,
      status: row.status,
      rsvpCode: row.rsvp_code,
      sentAt: row.sent_at,
    });
  }
  return created;
}

async function listReminders(eventId) {
  const { rows } = await db.query(
    "SELECT * FROM event_reminders WHERE event_id = $1 ORDER BY created_at DESC",
    [eventId]
  );
  return rows.map((row) => ({
    id: row.id,
    eventId: row.event_id,
    title: row.title,
    timing: row.timing,
    timingLabel: row.timing_label,
    channel: row.channel,
    audience: row.audience,
    messagePreview: row.message_preview,
    enabled: row.enabled,
    lastSentAt: row.last_sent_at,
    sentCount: Number(row.sent_count || 0),
  }));
}

async function createReminder(eventId, input) {
  const { rows } = await db.query(
    `INSERT INTO event_reminders
       (event_id, title, timing, timing_label, channel, audience, message_preview, enabled)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      eventId,
      input.title.trim(),
      input.timing || "custom",
      input.timingLabel || "Custom trigger",
      input.channel || "In-App",
      input.audience || "All Confirmed",
      input.messagePreview.trim(),
      input.enabled !== false,
    ]
  );
  const row = rows[0];
  return {
    id: row.id,
    eventId: row.event_id,
    title: row.title,
    timing: row.timing,
    timingLabel: row.timing_label,
    channel: row.channel,
    audience: row.audience,
    messagePreview: row.message_preview,
    enabled: row.enabled,
    lastSentAt: row.last_sent_at,
    sentCount: Number(row.sent_count || 0),
  };
}

async function toggleReminder(eventId, reminderId) {
  const { rows } = await db.query(
    `UPDATE event_reminders SET enabled = NOT enabled
     WHERE id = $1 AND event_id = $2 RETURNING *`,
    [reminderId, eventId]
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    eventId: row.event_id,
    title: row.title,
    timing: row.timing,
    timingLabel: row.timing_label,
    channel: row.channel,
    audience: row.audience,
    messagePreview: row.message_preview,
    enabled: row.enabled,
    lastSentAt: row.last_sent_at,
    sentCount: Number(row.sent_count || 0),
  };
}

async function recordReminderSent(eventId, reminderId, recipientCount) {
  const { rows } = await db.query(
    `UPDATE event_reminders
     SET last_sent_at = now(), sent_count = sent_count + $3
     WHERE id = $1 AND event_id = $2 RETURNING *`,
    [reminderId, eventId, recipientCount]
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    eventId: row.event_id,
    title: row.title,
    timing: row.timing,
    timingLabel: row.timing_label,
    channel: row.channel,
    audience: row.audience,
    messagePreview: row.message_preview,
    enabled: row.enabled,
    lastSentAt: row.last_sent_at,
    sentCount: Number(row.sent_count || 0),
  };
}

module.exports = {
  RSVP_STATUSES,
  listGuests,
  addGuest,
  updateGuest,
  removeGuest,
  getFormConfig,
  saveFormConfig,
  listSubmissions,
  upsertSubmission,
  listInvitations,
  createInvitations,
  listReminders,
  createReminder,
  toggleReminder,
  recordReminderSent,
};
