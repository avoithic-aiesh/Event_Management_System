// Event reminders: delivery over the reminder's channel (in-app and/or email),
// used by the "Send Reminder Now" button and by the job that sends each
// enabled "72h / 24h / 2h before" reminder once for the event's start time.
const Participant = require("../models/Participant");
const mailer = require("./mailer");
const emailTemplates = require("./emailTemplates");

// Reminders sent per job run; the rest wait for the next run.
const REMINDERS_PER_RUN = 50;

/**
 * Sends one reminder and queues its emails.
 * Returns { reminder, sentCount, emailedCount }, or null when it does not exist.
 */
async function deliverReminder(eventId, reminderId) {
  const delivered = await Participant.deliverReminder(eventId, reminderId);
  if (!delivered) return null;

  const { reminder, event, emailRecipients } = delivered;
  if (emailRecipients.length > 0) {
    await mailer.queue(
      emailRecipients.map((person) => ({
        to: person.email,
        kind: "EVENT_REMINDER",
        ...emailTemplates.eventReminder({
          name: person.fullName,
          eventTitle: event.title,
          reminderTitle: reminder.title,
          message: reminder.messagePreview,
          startsAt: event.startsAt,
          eventId: event.id,
        }),
      }))
    );
  }
  return { reminder, sentCount: delivered.sentCount, emailedCount: emailRecipients.length };
}

/** Returns { reminders, people } reached in this run. */
async function sendDueEventReminders() {
  const claimed = await Participant.claimDueReminders(REMINDERS_PER_RUN);
  let people = 0;
  for (const { id, eventId } of claimed) {
    const delivered = await deliverReminder(eventId, id);
    if (delivered) people += delivered.sentCount;
  }
  return { reminders: claimed.length, people };
}

module.exports = { deliverReminder, sendDueEventReminders };
