const db = require("../config/db");
const AuditLog = require("./AuditLog");

const ROLES = ["MEMBER", "EMPLOYEE", "ADMIN", "SUPER_ADMIN"];

// Roles an organization admin may give to people in their organization.
const ORGANIZATION_ROLES = ["EMPLOYEE", "ADMIN"];

const PUBLIC_SELECT = `
  u.id, u.organization_id, o.name AS organization_name,
  o.verification_status AS organization_verification_status,
  u.full_name, u.email, u.role, u.status, u.is_owner, u.created_at,
  u.phone, u.avatar_image_id, u.email_notifications, u.token_version
`;

function fromRow(row) {
  if (!row) return null;
  const user = {
    id: row.id,
    organizationId: row.organization_id ?? null,
    organizationName: row.organization_name ?? null,
    organizationVerificationStatus: row.organization_verification_status ?? null,
    fullName: row.full_name,
    email: row.email,
    role: row.role,
    status: row.status,
    isOwner: row.is_owner === true,
    // Private contact detail: returned to the user, their organization's admins
    // and platform admins only (never on public pages).
    phone: row.phone ?? null,
    avatarUrl: row.avatar_image_id ? `/api/media/images/${row.avatar_image_id}` : null,
    emailNotifications: row.email_notifications !== false,
    createdAt: row.created_at,
    passwordHash: row.password_hash,
  };
  // Session version (see utils/authToken). Not enumerable, so it never
  // appears in API responses.
  Object.defineProperty(user, "tokenVersion", { value: Number(row.token_version || 0) });
  return user;
}

function toPublic(user) {
  if (!user) return null;
  const { passwordHash, ...safe } = user;
  return safe;
}

async function findByEmail(email) {
  const { rows } = await db.query(
    `SELECT u.*, o.name AS organization_name,
            o.verification_status AS organization_verification_status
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

    // The person who registers the organization becomes its owner.
    const { rows: userRows } = await client.query(
      `INSERT INTO users (full_name, email, password_hash, role, organization_id, is_owner)
       VALUES ($1, $2, $3, 'ADMIN', $4, true) RETURNING id`,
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
     WHERE u.organization_id = $1 AND u.status = 'ACTIVE' AND u.role = 'ADMIN'`,
    [organizationId]
  );
  return rows.map(fromRow);
}

// The user with `id`, only if they belong to `organizationId`.
async function findInOrganization(id, organizationId) {
  const { rows } = await db.query(
    `SELECT ${PUBLIC_SELECT}
     FROM users u
     LEFT JOIN organizations o ON o.id = u.organization_id
     WHERE u.id = $1 AND u.organization_id = $2`,
    [id, organizationId]
  );
  return fromRow(rows[0]);
}

// The organization's owner, or null when it has none.
async function findOwner(organizationId) {
  const { rows } = await db.query(
    `SELECT ${PUBLIC_SELECT}
     FROM users u
     LEFT JOIN organizations o ON o.id = u.organization_id
     WHERE u.organization_id = $1 AND u.is_owner`,
    [organizationId]
  );
  return fromRow(rows[0]);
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

// Active platform operators (for review notifications).
async function listActiveSuperAdmins() {
  const { rows } = await db.query(
    `SELECT ${PUBLIC_SELECT}
     FROM users u
     LEFT JOIN organizations o ON o.id = u.organization_id
     WHERE u.role = 'SUPER_ADMIN' AND u.status = 'ACTIVE'`
  );
  return rows.map(fromRow);
}

// The stored bcrypt hash, for checking the current password. Never returned by the API.
async function findPasswordHash(id) {
  const { rows } = await db.query("SELECT password_hash FROM users WHERE id = $1", [id]);
  return rows[0] ? rows[0].password_hash : null;
}

// Changes the user's own profile details.
async function updateProfile(id, { fullName, phone, emailNotifications }) {
  const sets = [];
  const params = [id];
  if (fullName !== undefined) {
    params.push(fullName);
    sets.push(`full_name = $${params.length}`);
  }
  if (phone !== undefined) {
    params.push(phone);
    sets.push(`phone = $${params.length}`);
  }
  if (emailNotifications !== undefined) {
    params.push(emailNotifications);
    sets.push(`email_notifications = $${params.length}`);
  }
  if (sets.length > 0) {
    await db.query(`UPDATE users SET ${sets.join(", ")} WHERE id = $1`, params);
  }
  return findById(id);
}

// Sets (or clears, with null) the profile photo. Returns the previous photo's
// image id so the caller can delete it.
async function setAvatar(id, imageId) {
  const { rows } = await db.query(
    `UPDATE users u
     SET avatar_image_id = $2
     FROM (SELECT avatar_image_id AS previous FROM users WHERE id = $1 FOR UPDATE) old
     WHERE u.id = $1
     RETURNING old.previous`,
    [id, imageId]
  );
  return rows[0] ? rows[0].previous : null;
}

// Also bumps the session version, which ends every session issued before.
// Returns the new version.
async function updatePasswordHash(id, passwordHash, client = db) {
  const { rows } = await client.query(
    `UPDATE users SET password_hash = $2, token_version = token_version + 1
     WHERE id = $1 RETURNING token_version`,
    [id, passwordHash]
  );
  return rows[0] ? rows[0].token_version : null;
}

// Platform-wide status change made by a SUPER_ADMIN, recorded in the audit log
// in the same transaction. Platform (SUPER_ADMIN) accounts are never changed.
// Returns the updated user, or null when no such non-platform user exists.
async function setStatusAcrossPlatform(id, status, { actorId, reason = null }) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT status FROM users WHERE id = $1 AND role <> 'SUPER_ADMIN' FOR UPDATE`,
      [id]
    );
    if (!rows[0]) {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query("UPDATE users SET status = $2 WHERE id = $1", [id, status]);
    await AuditLog.record(
      {
        actorId,
        action: AuditLog.ACTIONS.USER_STATUS_CHANGED,
        targetType: AuditLog.TARGET_TYPES.USER,
        targetId: id,
        details: { from: rows[0].status, to: status, reason },
      },
      client
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  return findById(id);
}

module.exports = {
  ROLES,
  ORGANIZATION_ROLES,
  toPublic,
  findByEmail,
  findById,
  findInOrganization,
  findOwner,
  create,
  createOrganizationAndAdmin,
  list,
  listAdminsByOrganization,
  updateRole,
  updateStatus,
  listActiveSuperAdmins,
  findPasswordHash,
  updateProfile,
  setAvatar,
  updatePasswordHash,
  setStatusAcrossPlatform,
};
