require("dotenv").config({ quiet: true });
const path = require("path");

const env = {
  NODE_ENV: process.env.NODE_ENV || "development",
  PORT: process.env.PORT || 5000,
  CORS_ORIGIN: process.env.CORS_ORIGIN || "http://localhost:5173",
  DATABASE_URL: process.env.DATABASE_URL,
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || "1d",

  // Private file storage (verification documents). Never inside a public folder.
  // In production point this at a persistent disk or volume.
  STORAGE_DIR: path.resolve(process.env.STORAGE_DIR || path.join(__dirname, "..", "storage")),

  // Background jobs (task due-date reminders). On by default; set
  // JOBS_ENABLED=false on extra server instances or in tests.
  JOBS_ENABLED: process.env.JOBS_ENABLED !== "false",

  // Time zone in which organizers pick dates and times (post scheduling).
  // Stored times are always UTC; this only says how a picked "18:30" is read.
  APP_TIME_ZONE: (process.env.APP_TIME_ZONE || "Asia/Kathmandu").trim(),

  // Public address of the web app, for links in emails (password reset etc.).
  APP_URL: (process.env.APP_URL || (process.env.CORS_ORIGIN || "http://localhost:3000").split(",")[0])
    .trim()
    .replace(/\/+$/, ""),

  // Email. "smtp" sends for real (e.g. Gmail with an app password); "log"
  // only prints messages to the console (development without SMTP).
  // Defaults to smtp when SMTP_USER is set, otherwise log.
  MAIL_TRANSPORT: (process.env.MAIL_TRANSPORT || (process.env.SMTP_USER ? "smtp" : "log")).trim().toLowerCase(),
  SMTP_HOST: (process.env.SMTP_HOST || "smtp.gmail.com").trim(),
  SMTP_PORT: positiveInt(process.env.SMTP_PORT, 465),
  SMTP_USER: (process.env.SMTP_USER || "").trim(),
  SMTP_PASS: process.env.SMTP_PASS || "",
  MAIL_FROM: (process.env.MAIL_FROM || "").trim(),

  // AI draft assistant. Optional: the server starts without these, and the
  // AI endpoint answers 503 until a provider is configured.
  LLM_PROVIDER: (process.env.LLM_PROVIDER || "mock").trim().toLowerCase(),
  LLM_API_KEY: process.env.LLM_API_KEY || "",
  LLM_MODEL: (process.env.LLM_MODEL || "").trim(),
  LLM_TIMEOUT_MS: positiveInt(process.env.LLM_TIMEOUT_MS, 20000),
  LLM_MAX_OUTPUT_TOKENS: positiveInt(process.env.LLM_MAX_OUTPUT_TOKENS, 800),
};

// Falls back to the default when the value is missing or not a positive whole number.
function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

// Stop at startup with a clear message instead of failing later.
if (!env.DATABASE_URL) {
  console.error("Missing DATABASE_URL. Copy .env.example to .env and fill it in.");
  process.exit(1);
}
try {
  new Intl.DateTimeFormat("en-US", { timeZone: env.APP_TIME_ZONE });
} catch {
  console.error(`APP_TIME_ZONE "${env.APP_TIME_ZONE}" is not a valid IANA time zone (e.g. Asia/Kathmandu).`);
  process.exit(1);
}
// json: messages are built but not sent (automated tests).
if (!["smtp", "log", "json"].includes(env.MAIL_TRANSPORT)) {
  console.error(`MAIL_TRANSPORT must be smtp, log or json (got "${env.MAIL_TRANSPORT}").`);
  process.exit(1);
}
if (env.MAIL_TRANSPORT === "smtp" && (!env.SMTP_USER || !env.SMTP_PASS)) {
  console.error("MAIL_TRANSPORT=smtp needs SMTP_USER and SMTP_PASS in .env.");
  process.exit(1);
}
if (env.MAIL_TRANSPORT !== "smtp" && env.NODE_ENV === "production") {
  console.warn("Warning: email is not being sent (MAIL_TRANSPORT is not smtp). Password reset will not work.");
}
if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) {
  console.error("JWT_SECRET must be set in .env and be at least 32 characters long.");
  process.exit(1);
}

module.exports = env;
