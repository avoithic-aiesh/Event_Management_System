// Email delivery. Messages are queued in email_outbox (see models/EmailOutbox)
// and sent from there, so a slow or failing mail server never slows down or
// fails a request, and failed sends are retried.
const nodemailer = require("nodemailer");
const env = require("../config/env");
const EmailOutbox = require("../models/EmailOutbox");

// Messages sent per run. Keeps well inside Gmail's daily sending limit and
// avoids bursts that mail providers treat as spam.
const BATCH_SIZE = 20;

let transporter = null;

function getTransporter() {
  if (!transporter) {
    transporter =
      env.MAIL_TRANSPORT === "smtp"
        ? nodemailer.createTransport({
            host: env.SMTP_HOST,
            port: env.SMTP_PORT,
            secure: env.SMTP_PORT === 465,
            auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
            connectionTimeout: 15000,
            socketTimeout: 30000,
          })
        : nodemailer.createTransport({ jsonTransport: true });
  }
  return transporter;
}

function sender() {
  return env.MAIL_FROM || `Eventra <${env.SMTP_USER || "no-reply@eventra.local"}>`;
}

async function deliver(message) {
  if (env.MAIL_TRANSPORT === "log") {
    // Development without SMTP: show the message instead of sending it.
    // The recipient address is not printed.
    console.log(`[email not sent: MAIL_TRANSPORT=log] ${message.kind}: ${message.subject}`);
    if (env.NODE_ENV !== "production") console.log(message.text);
    return;
  }
  await getTransporter().sendMail({
    from: sender(),
    to: message.to,
    subject: message.subject,
    text: message.text,
    html: message.html,
  });
}

/** Sends due queued messages. Returns { sent, failed }. */
async function processOutbox() {
  const batch = await EmailOutbox.claimBatch(BATCH_SIZE);
  let sent = 0;
  let failed = 0;
  for (const message of batch) {
    try {
      await deliver(message);
      await EmailOutbox.markSent(message.id);
      sent += 1;
    } catch (err) {
      const gaveUp = await EmailOutbox.markFailed(message.id, message.attempts, err.message);
      if (gaveUp) {
        failed += 1;
        console.error(`Email ${message.id} (${message.kind}) failed after ${message.attempts} attempts: ${err.message}`);
      }
    }
  }
  return { sent, failed };
}

// Sends soon instead of waiting for the next job run (e.g. a reset link).
let kickPending = false;
function kick() {
  if (kickPending) return;
  kickPending = true;
  setImmediate(async () => {
    kickPending = false;
    try {
      await processOutbox();
    } catch (err) {
      console.error("Sending queued email failed:", err.message);
    }
  });
}

/**
 * Queues messages ([{ to, subject, text, html, kind, sensitive? }]).
 * With a transaction client the caller commits, then calls kick().
 */
async function queue(messages, { client } = {}) {
  const count = await EmailOutbox.enqueue(messages, client);
  if (!client && count > 0) kick();
  return count;
}

module.exports = { BATCH_SIZE, queue, kick, processOutbox };
