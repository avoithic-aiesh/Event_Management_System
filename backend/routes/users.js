const router = require("express").Router();
const bcrypt = require("bcryptjs");
const User = require("../models/User");
const Notification = require("../models/Notification");
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { requireAdminOrg, requireOwner } = require("../middleware/orgAccess");
const { ADMIN_ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const adminOnly = [verifyToken, authorizeRoles(...ADMIN_ROLES)];

// Team rules inside an organization:
// - Any admin can manage employees.
// - Only the owner can add, promote, demote, suspend or reactivate admins.
// - Nobody can change the owner's role or status, and nobody changes their own.
async function loadManageableUser(req, orgId) {
  if (!UUID_RE.test(req.params.id)) throw httpError(400, "Invalid user id");
  if (req.params.id === req.user.id) {
    throw httpError(400, "You cannot change your own account here");
  }
  const target = await User.findInOrganization(req.params.id, orgId);
  if (!target) throw httpError(404, "User not found in your organization");
  if (target.isOwner) {
    throw httpError(403, "The organization owner's role and status cannot be changed");
  }
  return target;
}

// GET /api/users  (ADMIN — scoped to caller's organization)
router.get("/", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  res.json({ users: await User.list(orgId) });
});

// POST /api/users  (ADMIN — add an employee, or an admin when the caller is the owner)
router.post("/", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const { fullName, email, password, role } = req.body || {};

  if (typeof fullName !== "string" || fullName.trim().length < 2) {
    throw httpError(400, "Full name must be at least 2 characters");
  }
  if (typeof email !== "string" || !EMAIL_RE.test(email)) {
    throw httpError(400, "Valid email is required");
  }
  if (typeof password !== "string" || password.length < 8 || password.length > 72) {
    throw httpError(400, "Password must be 8 to 72 characters");
  }

  if (role !== undefined && !User.ORGANIZATION_ROLES.includes(role)) {
    throw httpError(400, `Role must be one of: ${User.ORGANIZATION_ROLES.join(", ")}`);
  }
  const assignedRole = role === "ADMIN" ? "ADMIN" : "EMPLOYEE";
  if (assignedRole === "ADMIN") requireOwner(req.user, "add admins");

  try {
    const user = await User.create({
      fullName: fullName.trim(),
      email: email.toLowerCase(),
      passwordHash: await bcrypt.hash(password, 10),
      role: assignedRole,
      organizationId: orgId,
    });

    await Notification.create({
      userId: user.id,
      message: `You were added to ${req.user.organizationName || "your organization"} on Eventra.`,
    }).catch(() => {});

    res.status(201).json({ user });
  } catch (err) {
    if (err.code === "23505") throw httpError(409, "Email already registered");
    throw err;
  }
});

// PATCH /api/users/:id/role  { role }  (ADMIN within same organization; admins: owner only)
router.patch("/:id/role", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const { role } = req.body || {};
  if (!User.ORGANIZATION_ROLES.includes(role)) {
    throw httpError(400, `Role must be one of: ${User.ORGANIZATION_ROLES.join(", ")}`);
  }

  const target = await loadManageableUser(req, orgId);
  if (target.role === "ADMIN" || role === "ADMIN") {
    requireOwner(req.user, "promote or demote admins");
  }

  const user = await User.updateRole(target.id, orgId, role);
  res.json({ user });
});

// PATCH /api/users/:id/status  { status }  (ADMIN within same organization; admins: owner only)
router.patch("/:id/status", ...adminOnly, async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const { status } = req.body || {};
  if (!["ACTIVE", "SUSPENDED"].includes(status)) {
    throw httpError(400, "Status must be ACTIVE or SUSPENDED");
  }

  const target = await loadManageableUser(req, orgId);
  if (target.role === "ADMIN") requireOwner(req.user, "suspend or reactivate admins");

  const user = await User.updateStatus(target.id, orgId, status);
  res.json({ user });
});

module.exports = router;
