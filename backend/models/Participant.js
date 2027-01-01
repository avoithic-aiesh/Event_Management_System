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

// Reminders with these timings are sent automatically, this many minutes
// before the event starts. "custom" reminders are sent by hand only.
const REMINDER_OFFSET_MINUTES = {
  "72h_before": 72 * 60,
  "24h_before": 24 * 60,
  "2h_before": 2 * 60,
};

// Who a reminder audience covers:
//   All Confirmed  registered attendees + guests who confirmed
//   Pending RSVPs  guests who were invited or have not answered
//   VIP Guests     VIP guests who did not decline
// Guests are matched to accounts by email; only active accounts count.
const AUDIENCE_SQL = `
  SELECT DISTINCT u.id, u.email, u.full_name, u.email_notifications
  FROM users u
  WHERE u.status = 'ACTIVE' AND u.id IN (
    SELECT rg.user_id FROM registrations rg
    WHERE rg.event_id = $1 AND $2 = 'All Confirmed'
    UNION
    SELECT gu.id
    FROM event_guests g
    JOIN users gu ON gu.email = LOWER(TRIM(g.email))
    WHERE g.event_id = $1
      AND (($2 = 'All Confirmed' AND g.rsvp_status = 'CONFIRMED')
        OR ($2 = 'Pending RSVPs' AND g.rsvp_status IN ('INVITED', 'PENDING'))
        OR ($2 = 'VIP Guests' AND g.category = 'VIP Guest' AND g.rsvp_status <> 'DECLINED'))
  )`;

function reminderFromRow(row) {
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

/**
 * Sends one reminder to its audience over its channel ("In-App", "Email" or
 * "Email + In-App"), in one transaction: in-app notifications are written and
 * the count recorded. Email is only for people who allow email; this returns
 * them (emailRecipients) for the caller to queue (services/eventReminders).
 * sentCount = people reached by at least one channel.
 * Returns null when the reminder does not exist.
 */
async function deliverReminder(eventId, reminderId) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows: targets } = await client.query(
      `SELECT r.*, e.title AS event_title, e.starts_at AS event_starts_at
       FROM event_reminders r
       JOIN events e ON e.id = r.event_id
       WHERE r.id = $1 AND r.event_id = $2
       FOR UPDATE OF r`,
      [reminderId, eventId]
    );
    const target = targets[0];
    if (!target) {
      await client.query("ROLLBACK");
      return null;
    }

    const { rows: people } = await client.query(AUDIENCE_SQL, [eventId, target.audience]);
    const inApp = target.channel !== "Email";
    const byEmail = target.channel === "Email" || target.channel === "Email + In-App";
    const emailRecipients = byEmail
      ? people.filter((p) => p.email_notifications).map((p) => ({ email: p.email, fullName: p.full_name }))
      : [];

    if (inApp && people.length > 0) {
      await client.query(
        `INSERT INTO notifications (user_id, event_id, message)
         SELECT unnest($1::uuid[]), $2, $3`,
        [people.map((p) => p.id), eventId, `${target.event_title} — ${target.title}: ${target.message_preview}`]
      );
    }
    const sentCount = inApp ? people.length : emailRecipients.length;

    const { rows } = await client.query(
      `UPDATE event_reminders
       SET last_sent_at = now(), sent_count = sent_count + $3
       WHERE id = $1 AND event_id = $2
       RETURNING *`,
      [reminderId, eventId, sentCount]
    );
    await client.query("COMMIT");

    return {
      reminder: reminderFromRow(rows[0]),
      sentCount,
      event: { id: eventId, title: target.event_title, startsAt: target.event_starts_at },
      emailRecipients,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// Claims enabled automatic reminders that are due for published, upcoming
// events and not yet sent for the event's current start time. SKIP LOCKED
// keeps several servers from claiming the same reminder.
async function claimDueReminders(limit) {
  const { rows } = await db.query(
    `UPDATE event_reminders r
     SET auto_sent_for_start = e.starts_at
     FROM events e
     WHERE e.id = r.event_id
       AND r.id IN (
         SELECT r2.id
         FROM event_reminders r2
         JOIN events e2 ON e2.id = r2.event_id
         WHERE r2.enabled
           AND r2.timing IN ('72h_before', '24h_before', '2h_before')
           AND e2.status = 'PUBLISHED'
           AND e2.starts_at > now()
           AND now() >= e2.starts_at - make_interval(mins => CASE r2.timing
                 WHEN '72h_before' THEN $2::int
                 WHEN '24h_before' THEN $3::int
                 ELSE $4::int END)
           AND r2.auto_sent_for_start IS DISTINCT FROM e2.starts_at
         ORDER BY e2.starts_at
         LIMIT $1
         FOR UPDATE OF r2 SKIP LOCKED
       )
     RETURNING r.id, r.event_id`,
    [
      limit,
      REMINDER_OFFSET_MINUTES["72h_before"],
      REMINDER_OFFSET_MINUTES["24h_before"],
      REMINDER_OFFSET_MINUTES["2h_before"],
    ]
  );
  return rows.map((r) => ({ id: r.id, eventId: r.event_id }));
}

// Gives a newly published event a "24 hours before" reminder for its
// attendees, unless the organizer already set up reminders.
async function ensureDefaultReminder(eventId) {
  await db.query(
    `INSERT INTO event_reminders
       (event_id, title, timing, timing_label, channel, audience, message_preview, enabled)
     SELECT $1, 'Event reminder', '24h_before', '24 hours before event', 'Email + In-App', 'All Confirmed',
            'Starts in about 24 hours. We look forward to seeing you!', true
     WHERE NOT EXISTS (SELECT 1 FROM event_reminders WHERE event_id = $1)`,
    [eventId]
  );
}

module.exports = {
  RSVP_STATUSES,
  REMINDER_OFFSET_MINUTES,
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
  deliverReminder,
  claimDueReminders,
  ensureDefaultReminder,
};
