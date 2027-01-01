// In-process background jobs. No extra service or dependency: each job runs on
// a timer inside the API process. Jobs are written so that running them twice,
// or on several servers at once, is safe.
const { sendTaskReminders } = require("../services/taskReminders");
const mailer = require("../services/mailer");
const EmailOutbox = require("../models/EmailOutbox");
const PasswordReset = require("../models/PasswordReset");
const { publishDuePosts } = require("../services/socialPublisher");
const { sendDueEventReminders } = require("../services/eventReminders");

const MINUTE = 60 * 1000;

const JOBS = [
  {
    name: "task due-date reminders",
    everyMs: 60 * MINUTE,
    firstRunAfterMs: MINUTE,
    run: async () => {
      const sent = await sendTaskReminders();
      if (sent > 0) console.log(`Sent ${sent} task reminder(s)`);
    },
  },
  {
    name: "scheduled post publishing",
    everyMs: MINUTE,
    firstRunAfterMs: 30 * 1000,
    run: async () => {
      const { published, failed } = await publishDuePosts();
      if (published + failed > 0) {
        console.log(`Scheduled posts: ${published} published, ${failed} failed`);
      }
    },
  },
  {
    name: "event reminders",
    everyMs: 5 * MINUTE,
    firstRunAfterMs: 45 * 1000,
    run: async () => {
      const { reminders, people } = await sendDueEventReminders();
      if (reminders > 0) {
        console.log(`Sent ${reminders} event reminder(s) to ${people} attendee(s)`);
      }
    },
  },
  {
    name: "email delivery",
    everyMs: MINUTE,
    firstRunAfterMs: 15 * 1000,
    run: async () => {
      const { sent, failed } = await mailer.processOutbox();
      if (sent + failed > 0) console.log(`Emails: ${sent} sent, ${failed} failed`);
    },
  },
  {
    name: "cleanup",
    everyMs: 24 * 60 * MINUTE,
    firstRunAfterMs: 10 * MINUTE,
    run: async () => {
      await EmailOutbox.purgeFinished();
      await PasswordReset.purgeExpired();
    },
  },
];

function schedule(job) {
  let running = false;
  const tick = async () => {
    if (running) return; // a slow run is never overlapped by the next one
    running = true;
    try {
      await job.run();
    } catch (err) {
      console.error(`Background job "${job.name}" failed:`, err.message);
    } finally {
      running = false;
    }
  };
  // unref: timers never keep the process alive on shutdown.
  setTimeout(tick, job.firstRunAfterMs).unref();
  setInterval(tick, job.everyMs).unref();
}

function startJobs() {
  JOBS.forEach(schedule);
  console.log(`Background jobs started: ${JOBS.map((job) => job.name).join(", ")}`);
}

module.exports = { startJobs };
