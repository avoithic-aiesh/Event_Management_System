// Task due-date reminders: in-app (models/TaskReminder) plus an email to
// assignees who allow email. Run hourly by the job scheduler.
const TaskReminder = require("../models/TaskReminder");
const User = require("../models/User");
const mailer = require("./mailer");
const emailTemplates = require("./emailTemplates");

/** Returns how many reminders were sent. */
async function sendTaskReminders() {
  const sent = await TaskReminder.sendDueReminders();
  const messages = [];
  for (const { userId, message } of sent) {
    const user = await User.findById(userId);
    if (user && user.status === "ACTIVE" && user.emailNotifications) {
      messages.push({
        to: user.email,
        kind: "TASK_REMINDER",
        ...emailTemplates.taskReminder({ name: user.fullName, message }),
      });
    }
  }
  if (messages.length > 0) await mailer.queue(messages);
  return sent.length;
}

module.exports = { sendTaskReminders };
