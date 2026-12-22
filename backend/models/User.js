const db = require("../config/db");

const ROLES = ["MEMBER", "ADMIN", "SUPER_ADMIN"];

const PUBLIC_SELECT = `
  u.id, u.organization_id, o.name AS organization_name,
  u.full_name, u.email, u.role, u.status, u.created_at
`;

function fromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id ?? null,
    organizationName: row.organization_name ?? null,
    fullName: row.full_name,
    email: row.email,
    role: row.role,
    status: row.status,
    createdAt: row.created_at,
    passwordHash: row.password_hash,
  };
}

function toPublic(user) {
  if (!user) return null;
  const { passwordHash, ...safe } = user;
  return safe;
}

async function findByEmail(email) {
  const { rows } = await db.query(
    `SELECT u.*, o.name AS organization_name
     FROM users u
     LEFT JOIN organizations o ON o.id = u.organization_id
     WHERE u.email = $1`,
    [email]
  );
  return fromRow(rows[0]);
}

async function findById(id) {
  const { rows } = await db.query(
    `SELECT ${PUBLIC_SELECT}
     FROM users u
     LEFT JOIN organizations o ON o.id = u.organization_id
     WHERE u.id = $1`,
    [id]
  );
  return fromRow(rows[0]);
}

async function create({ fullName, email, passwordHash, role = "MEMBER", organizationId = null }) {
  const { rows } = await db.query(
    `INSERT INTO users (full_name, email, password_hash, role, organization_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [fullName, email, passwordHash, role, organizationId]
  );
  return findById(rows[0].id);
}

function slugifyOrg(name) {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 80) || "org";
  const suffix = Math.random().toString(36).slice(2, 7);
  return `${base}-${suffix}`;
}

async function createOrganizationAndAdmin({ organizationName, fullName, email, passwordHash }) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const slug = slugifyOrg(organizationName);
    const { rows: orgRows } = await client.query(
      `INSERT INTO organizations (name, slug)
       VALUES ($1, $2) RETURNING id, name, slug, created_at`,
      [organizationName.trim(), slug]
    );
    const org = orgRows[0];

    await client.query(
      `INSERT INTO organization_settings (organization_id, contact_email)
       VALUES ($1, $2)`,
      [org.id, email]
    );

    const { rows: userRows } = await client.query(
      `INSERT INTO users (full_name, email, password_hash, role, organization_id)
       VALUES ($1, $2, $3, 'ADMIN', $4) RETURNING id`,
      [fullName, email, passwordHash, org.id]
    );

    await client.query("COMMIT");
    const user = await findById(userRows[0].id);
    return { organization: org, user };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function list(organizationId) {
  const { rows } = await db.query(
    `SELECT ${PUBLIC_SELECT}
     FROM users u
     LEFT JOIN organizations o ON o.id = u.organization_id
     WHERE u.organization_id = $1
     ORDER BY u.created_at DESC`,
    [organizationId]
  );
  return rows.map(fromRow);
}

async function listAdminsByOrganization(organizationId) {
  const { rows } = await db.query(
    `SELECT ${PUBLIC_SELECT}
     FROM users u
     LEFT JOIN organizations o ON o.id = u.organization_id
     WHERE u.organization_id = $1 AND u.status = 'ACTIVE' AND u.role IN ('ADMIN', 'SUPER_ADMIN')`,
    [organizationId]
  );
  return rows.map(fromRow);
}

async function updateRole(id, organizationId, role) {
  const { rows } = await db.query(
    `UPDATE users SET role = $3
     WHERE id = $1 AND organization_id = $2
     RETURNING id`,
    [id, organizationId, role]
  );
  if (!rows[0]) return null;
  return findById(rows[0].id);
}

async function updateStatus(id, organizationId, status) {
  const { rows } = await db.query(
    `UPDATE users SET status = $3
     WHERE id = $1 AND organization_id = $2
     RETURNING id`,
    [id, organizationId, status]
  );
  if (!rows[0]) return null;
  return findById(rows[0].id);
}

module.exports = {
  ROLES,
  toPublic,
  findByEmail,
  findById,
  create,
  createOrganizationAndAdmin,
  list,
  listAdminsByOrganization,
  updateRole,
  updateStatus,
};
