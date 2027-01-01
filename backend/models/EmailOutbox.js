const db = require("../config/db");

// A message is tried this many times before it is given up as FAILED.
const MAX_ATTEMPTS = 5;
// A claim older than this is treated as abandoned (the sender crashed).
const CLAIM_TIMEOUT_MINUTES = 10;

/**
 * Queues messages: [{ to, subject, text, html, kind, sensitive? }].
 * Pass a transaction client to queue them atomically with other writes.
 */
async function enqueue(messages, client = db) {
  if (messages.length === 0) return 0;
  const { rowCount } = await client.query(
    `INSERT INTO email_outbox (to_email, subject, body_text, body_html, kind, sensitive)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::boolean[])`,
    [
      messages.map((m) => m.to),
      messages.map((m) => m.subject.slice(0, 200)),
      messages.map((m) => m.text),
      messages.map((m) => m.html),
      messages.map((m) => m.kind),
      messages.map((m) => m.sensitive === true),
    ]
  );
  return rowCount;
}

// Claims due messages for sending, oldest first. SKIP LOCKED lets several
// servers send at once without picking the same message.
async function claimBatch(limit) {
  const { rows } = await db.query(
    `UPDATE email_outbox
     SET claimed_at = now(), attempts = attempts + 1
     WHERE id IN (
       SELECT id FROM email_outbox
       WHERE status = 'PENDING'
         AND send_after <= now()
         AND (claimed_at IS NULL OR claimed_at < now() - make_interval(mins => $2::int))
       ORDER BY created_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING id, to_email, subject, body_text, body_html, kind, attempts`,
    [limit, CLAIM_TIMEOUT_MINUTES]
  );
  return rows.map((r) => ({
    id: r.id,
    to: r.to_email,
    subject: r.subject,
    text: r.body_text,
    html: r.body_html,
    kind: r.kind,
    attempts: r.attempts,
  }));
}

async function markSent(id) {
  await db.query(
    `UPDATE email_outbox
     SET status = 'SENT', sent_at = now(), claimed_at = NULL, last_error = NULL,
         body_text = CASE WHEN sensitive THEN '' ELSE body_text END,
         body_html = CASE WHEN sensitive THEN '' ELSE body_html END
     WHERE id = $1`,
    [id]
  );
}

// Schedules a retry with growing delays (2, 4, 8, 16 minutes), or gives up.
async function markFailed(id, attempts, error) {
  const giveUp = attempts >= MAX_ATTEMPTS;
  await db.query(
    `UPDATE email_outbox
     SET status = CASE WHEN $2 THEN 'FAILED' ELSE 'PENDING' END,
         claimed_at = NULL,
         last_error = $3,
         send_after = now() + make_interval(mins => $4::int),
         body_text = CASE WHEN $2 AND sensitive THEN '' ELSE body_text END,
         body_html = CASE WHEN $2 AND sensitive THEN '' ELSE body_html END
     WHERE id = $1`,
    [id, giveUp, String(error || "Unknown error").slice(0, 500), 2 ** attempts]
  );
  return giveUp;
}

// Removes finished messages after the retention period.
async function purgeFinished(olderThanDays = 30) {
  const { rowCount } = await db.query(
    `DELETE FROM email_outbox
     WHERE status IN ('SENT', 'FAILED') AND created_at < now() - make_interval(days => $1::int)`,
    [olderThanDays]
  );
  return rowCount;
}

module.exports = { MAX_ATTEMPTS, enqueue, claimBatch, markSent, markFailed, purgeFinished };
