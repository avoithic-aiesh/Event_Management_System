// Email content. Each builder returns { subject, text, html }: a plain-text
// body for every mail client and a simple, inline-styled HTML body.
// All values placed in HTML are escaped.
const env = require("../config/env");

const BRAND = "Eventra";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function appLink(path) {
  return `${env.APP_URL}${path}`;
}

function formatWhen(date) {
  return new Date(date).toLocaleString("en-GB", {
    timeZone: env.APP_TIME_ZONE,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const FOOTER_SETTINGS = "You can turn off reminder and update emails in your Eventra profile.";
const FOOTER_SECURITY = "This is a security message, so it is sent even if you turned off other emails.";

/**
 * Wraps content in the shared layout.
 * lines: paragraphs (plain strings); action: { label, url } for one button.
 */
function layout({ subject, greetingName, lines, action, footer }) {
  const greeting = greetingName ? `Hi ${greetingName},` : "Hi,";
  const text = [
    greeting,
    "",
    ...lines.flatMap((line) => [line, ""]),
    ...(action ? [`${action.label}: ${action.url}`, ""] : []),
    `— ${BRAND}`,
    "",
    footer,
  ].join("\n");

  const paragraphs = lines
    .map((line) => `<p style="margin:0 0 16px;line-height:1.5">${escapeHtml(line)}</p>`)
    .join("");
  const button = action
    ? `<p style="margin:24px 0"><a href="${escapeHtml(action.url)}" style="display:inline-block;background:#702832;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 24px;border-radius:999px">${escapeHtml(action.label)}</a></p>
       <p style="margin:0 0 16px;font-size:13px;color:#78716c;line-height:1.5">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all">${escapeHtml(action.url)}</span></p>`
    : "";

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;background:#f8f5ee;font-family:Arial,Helvetica,sans-serif;color:#292524">
  <div style="max-width:560px;margin:0 auto;padding:32px 20px">
    <p style="margin:0 0 24px;font-size:22px;font-weight:700;color:#702832">${BRAND}</p>
    <div style="background:#ffffff;border:1px solid #e8e1d7;border-radius:16px;padding:28px">
      <p style="margin:0 0 16px">${escapeHtml(greeting)}</p>
      ${paragraphs}
      ${button}
    </div>
    <p style="margin:20px 0 0;font-size:12px;color:#78716c;line-height:1.5">${escapeHtml(footer)}</p>
  </div>
</body></html>`;

  return { subject, text, html };
}

function passwordReset({ name, url, minutes }) {
  return layout({
    subject: `Reset your ${BRAND} password`,
    greetingName: name,
    lines: [
      `Someone asked to reset the password for your ${BRAND} account.`,
      `The link below works once and expires in ${minutes} minutes.`,
      "If this was not you, ignore this email. Your password stays the same.",
    ],
    action: { label: "Choose a new password", url },
    footer: FOOTER_SECURITY,
  });
}

function passwordChanged({ name }) {
  return layout({
    subject: `Your ${BRAND} password was changed`,
    greetingName: name,
    lines: [
      `The password for your ${BRAND} account was just changed, and other devices were signed out.`,
      "If you did not do this, reset your password now and contact your organization's admin.",
    ],
    action: { label: "Reset password", url: appLink("/forgot-password") },
    footer: FOOTER_SECURITY,
  });
}

function registrationConfirmed({ name, eventTitle, startsAt, venue, eventId }) {
  return layout({
    subject: `You're registered: ${eventTitle}`,
    greetingName: name,
    lines: [
      `You are registered for ${eventTitle}.`,
      `When: ${formatWhen(startsAt)}`,
      ...(venue ? [`Where: ${venue}`] : []),
      "We will remind you before it starts.",
    ],
    action: { label: "View event", url: appLink(`/events/${eventId}`) },
    footer: FOOTER_SETTINGS,
  });
}

function eventReminder({ name, eventTitle, reminderTitle, message, startsAt, eventId }) {
  return layout({
    subject: `${reminderTitle}: ${eventTitle}`,
    greetingName: name,
    lines: [message, `${eventTitle} starts ${formatWhen(startsAt)}.`],
    action: { label: "View event", url: appLink(`/events/${eventId}`) },
    footer: FOOTER_SETTINGS,
  });
}

function taskReminder({ name, message }) {
  return layout({
    subject: message.length > 120 ? `${message.slice(0, 117)}...` : message,
    greetingName: name,
    lines: [message],
    action: { label: "Open My Tasks", url: appLink("/employee") },
    footer: FOOTER_SETTINGS,
  });
}

function postNeedsApproval({ name, postTitle, authorName }) {
  return layout({
    subject: `Post waiting for your approval: ${postTitle}`,
    greetingName: name,
    lines: [`${authorName} submitted the post "${postTitle}" and it is waiting for your approval.`],
    action: { label: "Review posts", url: appLink("/admin/content-approval") },
    footer: FOOTER_SETTINGS,
  });
}

module.exports = {
  escapeHtml,
  passwordReset,
  passwordChanged,
  registrationConfirmed,
  eventReminder,
  taskReminder,
  postNeedsApproval,
};
