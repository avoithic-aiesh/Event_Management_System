// Creates a platform SUPER_ADMIN account. This is the only way to create one:
// the API never lets anyone sign up as, or be promoted to, SUPER_ADMIN.
//
// Usage (from the backend folder):
//   node database/createSuperAdmin.js --email ops@example.com --name "Full Name"
//
// A strong random password is generated and printed once. Store it in a
// password manager and change it after the first login.
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const db = require("../config/db");
const User = require("../models/User");
const { ROLES } = require("../config/roles");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function main() {
  const email = String(readArg("email") || "").trim().toLowerCase();
  const fullName = String(readArg("name") || "").trim();

  if (!EMAIL_RE.test(email)) throw new Error('Pass a valid --email, e.g. --email ops@example.com');
  if (fullName.length < 2) throw new Error('Pass --name "Full Name" (at least 2 characters)');

  if (await User.findByEmail(email)) {
    throw new Error(`An account with ${email} already exists. Use a different email.`);
  }

  // 18 random bytes -> 24 URL-safe characters.
  const password = crypto.randomBytes(18).toString("base64url");
  const user = await User.create({
    fullName,
    email,
    passwordHash: await bcrypt.hash(password, 10),
    role: ROLES.SUPER_ADMIN,
    organizationId: null,
  });

  console.log(`Super admin created: ${user.fullName} <${user.email}>`);
  console.log(`Temporary password (shown once): ${password}`);
}

main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => db.end());
