const db = require("../config/db");
const AuditLog = require("./AuditLog");

const VERIFICATION_STATUSES = ["PENDING", "VERIFIED", "REJECTED", "SUSPENDED"];

// Which verification statuses a SUPER_ADMIN may move an organization to.
const VERIFICATION_MOVES = Object.freeze({
  PENDING: ["VERIFIED", "REJECTED"],
  REJECTED: ["VERIFIED"],
  VERIFIED: ["SUSPENDED"],
  SUSPENDED: ["VERIFIED"],
});

// Moves that must explain themselves to the organization.
const STATUSES_REQUIRING_NOTE = ["REJECTED", "SUSPENDED"];

const ORGANIZATION_TYPES = ["COMPANY", "NGO", "EDUCATIONAL", "CLUB", "GOVERNMENT", "INDIVIDUAL", "OTHER"];

// Application fields the owner fills in: API name -> column.
const APPLICATION_FIELDS = {
  organizationType: "organization_type",
  registrationNumber: "registration_number",
  panNumber: "pan_number",
  contactPhone: "contact_phone",
  address: "address",
  website: "website",
};

const SUMMARY_COLUMNS = `
  o.id, o.name, o.slug, o.created_at,
  o.verification_status, o.verification_note, o.reviewed_at, o.verification_submitted_at,
  o.organization_type, o.registration_number, o.pan_number, o.contact_phone, o.address, o.website,
  reviewer.full_name AS reviewer_name,
  owner.id AS owner_id, owner.full_name AS owner_name, owner.email AS owner_email,
  (SELECT COUNT(*)::int FROM users au
    WHERE au.organization_id = o.id AND au.role = 'ADMIN') AS admin_count,
  (SELECT COUNT(*)::int FROM events ev
    WHERE ev.organization_id = o.id) AS event_count,
  (SELECT COUNT(*)::int FROM events ev
    WHERE ev.organization_id = o.id AND ev.status = 'PUBLISHED') AS published_event_count
`;

const SUMMARY_FROM = `
  FROM organizations o
  LEFT JOIN users owner ON owner.organization_id = o.id AND owner.is_owner
  LEFT JOIN users reviewer ON reviewer.id = o.reviewed_by
`;

function fromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    createdAt: row.created_at,
    verificationStatus: row.verification_status,
    verificationNote: row.verification_note ?? null,
    reviewedAt: row.reviewed_at ?? null,
    reviewerName: row.reviewer_name ?? null,
    submittedAt: row.verification_submitted_at ?? null,
    application: {
      organizationType: row.organization_type ?? null,
      registrationNumber: row.registration_number ?? null,
      panNumber: row.pan_number ?? null,
      contactPhone: row.contact_phone ?? null,
      address: row.address ?? null,
      website: row.website ?? null,
    },
    owner: row.owner_id
      ? { id: row.owner_id, fullName: row.owner_name, email: row.owner_email }
      : null,
    adminCount: Number(row.admin_count ?? 0),
    eventCount: Number(row.event_count ?? 0),
    publishedEventCount: Number(row.published_event_count ?? 0),
  };
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, "\\$&");
}

// Organizations for the platform review queue: submitted applications first,
// oldest submission first, then organizations that have not submitted yet.
async function list({ status, search } = {}) {
  const where = [];
  const params = [];
  if (status) {
    params.push(status);
    where.push(`o.verification_status = $${params.length}`);
  }
  if (search) {
    params.push(`%${escapeLike(String(search))}%`);
    where.push(`(o.name ILIKE $${params.length} OR owner.email ILIKE $${params.length})`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const { rows } = await db.query(
    `SELECT ${SUMMARY_COLUMNS} ${SUMMARY_FROM} ${whereSql}
     ORDER BY o.verification_submitted_at ASC NULLS LAST, o.created_at ASC`,
    params
  );
  return rows.map(fromRow);
}

// Number of organizations in each verification status, e.g. { PENDING: 3, ... }.
async function countByStatus() {
  const { rows } = await db.query(
    `SELECT verification_status, COUNT(*)::int AS total
     FROM organizations
     GROUP BY verification_status`
  );
  const counts = Object.fromEntries(VERIFICATION_STATUSES.map((status) => [status, 0]));
  for (const row of rows) counts[row.verification_status] = row.total;
  return counts;
}

async function findById(id) {
  const { rows } = await db.query(
    `SELECT ${SUMMARY_COLUMNS} ${SUMMARY_FROM} WHERE o.id = $1`,
    [id]
  );
  return fromRow(rows[0]);
}

// Just the verification status; null when the organization does not exist.
async function getVerificationStatus(id) {
  const { rows } = await db.query(
    "SELECT verification_status FROM organizations WHERE id = $1",
    [id]
  );
  return rows[0] ? rows[0].verification_status : null;
}

// The owner can edit the application until it is submitted, and again after a rejection.
function isApplicationEditable(organization) {
  return (
    !organization.submittedAt &&
    ["PENDING", "REJECTED"].includes(organization.verificationStatus)
  );
}

// Saves the owner's application details (only the fields given).
async function updateApplication(id, fields) {
  const keys = Object.keys(fields).filter((key) => key in APPLICATION_FIELDS);
  if (keys.length > 0) {
    const sets = keys.map((key, i) => `${APPLICATION_FIELDS[key]} = $${i + 2}`).join(", ");
    await db.query(`UPDATE organizations SET ${sets} WHERE id = $1`, [
      id,
      ...keys.map((key) => fields[key]),
    ]);
  }
  return findById(id);
}

// Submits (or resubmits after a rejection) the application for review, in one
// transaction with its audit entry. Returns { result, organization }, where
// result is one of: OK, NOT_FOUND, NOT_EDITABLE.
async function submitApplication(id, { actorId }) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT verification_status, verification_submitted_at
       FROM organizations WHERE id = $1 FOR UPDATE`,
      [id]
    );
    if (!rows[0]) {
      await client.query("ROLLBACK");
      return { result: "NOT_FOUND" };
    }
    const from = rows[0].verification_status;
    if (rows[0].verification_submitted_at || !["PENDING", "REJECTED"].includes(from)) {
      await client.query("ROLLBACK");
      return { result: "NOT_EDITABLE" };
    }

    await client.query(
      `UPDATE organizations
       SET verification_status = 'PENDING', verification_submitted_at = now()
       WHERE id = $1`,
      [id]
    );
    await AuditLog.record(
      {
        actorId,
        action: AuditLog.ACTIONS.ORGANIZATION_VERIFICATION_SUBMITTED,
        targetType: AuditLog.TARGET_TYPES.ORGANIZATION,
        targetId: id,
        details: { from, to: "PENDING" },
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
  return { result: "OK", organization: await findById(id) };
}

// Applies a verification decision and records it in the audit log, in one
// transaction. Returns { result, organization }, where result is one of:
// OK, NOT_FOUND, INVALID_MOVE (from -> to is not allowed),
// NOT_SUBMITTED (a pending organization has not submitted its application).
// A rejection clears the submission so the owner can correct and resubmit.
async function setVerificationStatus(id, { status, note = null, reviewerId }) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT verification_status, verification_submitted_at
       FROM organizations WHERE id = $1 FOR UPDATE`,
      [id]
    );
    if (!rows[0]) {
      await client.query("ROLLBACK");
      return { result: "NOT_FOUND" };
    }

    const from = rows[0].verification_status;
    if (!(VERIFICATION_MOVES[from] || []).includes(status)) {
      await client.query("ROLLBACK");
      return { result: "INVALID_MOVE", from };
    }
    if (from === "PENDING" && !rows[0].verification_submitted_at) {
      await client.query("ROLLBACK");
      return { result: "NOT_SUBMITTED" };
    }

    await client.query(
      `UPDATE organizations
       SET verification_status = $2::text, verification_note = $3,
           reviewed_by = $4, reviewed_at = now(),
           verification_submitted_at = CASE WHEN $2::text = 'REJECTED' THEN NULL
                                            ELSE verification_submitted_at END
       WHERE id = $1`,
      [id, status, note, reviewerId]
    );
    await AuditLog.record(
      {
        actorId: reviewerId,
        action: AuditLog.ACTIONS.ORGANIZATION_VERIFICATION_CHANGED,
        targetType: AuditLog.TARGET_TYPES.ORGANIZATION,
        targetId: id,
        details: { from, to: status, note },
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
  return { result: "OK", organization: await findById(id) };
}

module.exports = {
  VERIFICATION_STATUSES,
  VERIFICATION_MOVES,
  STATUSES_REQUIRING_NOTE,
  ORGANIZATION_TYPES,
  list,
  countByStatus,
  findById,
  getVerificationStatus,
  isApplicationEditable,
  updateApplication,
  submitApplication,
  setVerificationStatus,
};
