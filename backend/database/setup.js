// Applies database schema and optionally creates dev demo accounts.
// Run schema setup: npm run db:setup
// Seed dev demo accounts: SEED_DEMO_ACCOUNTS=true npm run db:setup
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const env = require("../config/env");
const db = require("../config/db");

async function main() {
  await db.query(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"));
  console.log("tables are ready");

  if (env.NODE_ENV === "production" || process.env.SEED_DEMO_ACCOUNTS !== "true") {
    console.log("Demo accounts were NOT seeded (pass SEED_DEMO_ACCOUNTS=true in dev to seed test accounts).");
    return;
  }

  let orgId;
  const existingOrg = await db.query(
    "SELECT id FROM organizations WHERE slug = 'eventra-default' LIMIT 1"
  );
  if (existingOrg.rows[0]) {
    orgId = existingOrg.rows[0].id;
  } else {
    const created = await db.query(
      "INSERT INTO organizations (name, slug) VALUES ('Eventra Demo Org', 'eventra-default') RETURNING id"
    );
    orgId = created.rows[0].id;
    await db.query(
      "INSERT INTO organization_settings (organization_id) VALUES ($1) ON CONFLICT DO NOTHING",
      [orgId]
    );
  }

  const password = process.env.SEED_PASSWORD || "Password123!";
  const passwordHash = await bcrypt.hash(password, 10);
  // The demo admin owns the demo organization unless it already has an owner.
  // The demo super admin is a platform account, so it has no organization.
  const ownerCheck = await db.query(
    "SELECT 1 FROM users WHERE organization_id = $1 AND is_owner LIMIT 1",
    [orgId]
  );
  const demoAdminIsOwner = ownerCheck.rows.length === 0;

  const demoUsers = [
    ["Demo Member", "member@example.com", "MEMBER", null, false],
    ["Demo Admin", "admin@example.com", "ADMIN", orgId, demoAdminIsOwner],
    ["Demo Super Admin", "superadmin@example.com", "SUPER_ADMIN", null, false],
  ];

  for (const [fullName, email, role, userOrgId, isOwner] of demoUsers) {
    await db.query(
      `INSERT INTO users (full_name, email, password_hash, role, organization_id, is_owner)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (email) DO NOTHING`,
      [fullName, email, passwordHash, role, userOrgId, isOwner]
    );
  }
  console.log("Dev test accounts verified.");
}

main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => db.end());
