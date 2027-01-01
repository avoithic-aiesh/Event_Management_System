const db = require("../config/db");

// How far back an overdue reminder is still worth sending (avoids a flood of
// notices for tasks that were overdue long before reminders existed).
const OVERDUE_LOOKBACK_DAYS = 7;

// Sends every due-date reminder that is owed, in one statement:
//   DUE_SOON  for open tasks due today or tomorrow,
//   OVERDUE   for open tasks whose due date passed in the last week.
// Each reminder is claimed in task_reminders_sent before its notification is
// written, and both happen together, so a reminder is never sent twice (even
// with several servers) and never marked sent without a notification.
// Dates follow the database's time zone. Returns the reminders sent as
// [{ userId, message }].
async function sendDueReminders() {
  const { rows } = await db.query(
    `WITH due AS (
       SELECT t.id, t.title, t.event_id, t.assigned_to, t.due_date, e.title AS event_title,
              CASE WHEN t.due_date < CURRENT_DATE THEN 'OVERDUE' ELSE 'DUE_SOON' END AS kind
       FROM event_tasks t
       JOIN events e ON e.id = t.event_id
       JOIN users u ON u.id = t.assigned_to
       WHERE t.status <> 'COMPLETED'
         AND t.due_date BETWEEN CURRENT_DATE - $1::int AND CURRENT_DATE + 1
         AND e.status <> 'CANCELLED'
         AND u.status = 'ACTIVE'
     ),
     claimed AS (
       INSERT INTO task_reminders_sent (task_id, kind, due_date)
       SELECT id, kind, due_date FROM due
       ON CONFLICT DO NOTHING
       RETURNING task_id, kind
     )
     INSERT INTO notifications (user_id, event_id, message)
     SELECT d.assigned_to, d.event_id,
            CASE
              WHEN d.kind = 'OVERDUE' THEN 'Overdue: "' || d.title || '" for ' || d.event_title || ' was due ' || to_char(d.due_date, 'FMMon FMDD') || '.'
              WHEN d.due_date = CURRENT_DATE THEN 'Due today: "' || d.title || '" for ' || d.event_title || '.'
              ELSE 'Due tomorrow: "' || d.title || '" for ' || d.event_title || '.'
            END
     FROM due d
     JOIN claimed c ON c.task_id = d.id AND c.kind = d.kind
     RETURNING user_id, message`,
    [OVERDUE_LOOKBACK_DAYS]
  );
  return rows.map((r) => ({ userId: r.user_id, message: r.message }));
}

module.exports = { OVERDUE_LOOKBACK_DAYS, sendDueReminders };
