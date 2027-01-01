// Converts between a wall-clock date and time in a named time zone (what an
// organizer picks in a form) and a real instant (what the database stores).
// Uses the built-in Intl API, so daylight-saving rules come from the runtime.

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const formatters = new Map();

function formatterFor(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(
      timeZone,
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    );
  }
  return formatters.get(timeZone);
}

// The wall-clock parts of an instant in the time zone.
function partsInZone(instant, timeZone) {
  const parts = {};
  for (const { type, value } of formatterFor(timeZone).formatToParts(instant)) {
    parts[type] = value;
  }
  return parts;
}

// Milliseconds the time zone is ahead of UTC at the instant.
function offsetAt(instantMs, timeZone) {
  const p = partsInZone(new Date(instantMs), timeZone);
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

function isValidDate(value) {
  const m = DATE_RE.exec(value || "");
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function isValidTime(value) {
  return TIME_RE.test(value || "");
}

/** "2026-12-25" + "18:30" in the zone -> Date, or null when either is malformed. */
function zonedDateTimeToDate(date, time, timeZone) {
  if (!isValidDate(date) || !isValidTime(time)) return null;
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const wallAsUtc = Date.UTC(y, mo - 1, d, h, mi);
  // Second pass corrects the offset when the first guess crosses a DST change.
  let instant = wallAsUtc - offsetAt(wallAsUtc, timeZone);
  instant = wallAsUtc - offsetAt(instant, timeZone);
  return new Date(instant);
}

/** Date -> { date: "YYYY-MM-DD", time: "HH:mm" } as shown on a clock in the zone. */
function dateToZonedParts(instant, timeZone) {
  const p = partsInZone(instant, timeZone);
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

module.exports = { isValidDate, isValidTime, zonedDateTimeToDate, dateToZonedParts };
