const router = require("express").Router();
const bcrypt = require("bcryptjs");
const User = require("../models/User");
const Notification = require("../models/Notification");
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { requireAdminOrg } = require("../middleware/orgAccess");
const httpError = require("../utils/httpError");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// GET /api/users  (ADMIN and SUPER_ADMIN — scoped to caller's organization)
router.get("/", verifyToken, authorizeRoles("ADMIN", "SUPER_ADMIN"), async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  res.json({ users: await User.list(orgId) });
});

// POST /api/users  (ADMIN and SUPER_ADMIN — add a team member/admin inside the caller's organization)
router.post("/", verifyToken, authorizeRoles("ADMIN", "SUPER_ADMIN"), async (req, res) => {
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

  const assignedRole = role === "ADMIN" ? "ADMIN" : "MEMBER";
  if (role !== undefined && !["MEMBER", "ADMIN"].includes(role)) {
    throw httpError(400, "Role must be MEMBER or ADMIN");
  }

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

// PATCH /api/users/:id/role  { role }  (ADMIN / SUPER_ADMIN within same organization)
router.patch("/:id/role", verifyToken, authorizeRoles("ADMIN", "SUPER_ADMIN"), async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const { role } = req.body || {};

  if (!UUID_RE.test(req.params.id)) throw httpError(400, "Invalid user id");
  const allowedRoles = req.user.role === "SUPER_ADMIN" ? User.ROLES : ["MEMBER", "ADMIN"];
  if (!allowedRoles.includes(role)) {
    throw httpError(400, `Role must be one of: ${allowedRoles.join(", ")}`);
  }
  if (req.params.id === req.user.id) throw httpError(400, "You cannot change your own role");

  const user = await User.updateRole(req.params.id, orgId, role);
  if (!user) throw httpError(404, "User not found in your organization");
  res.json({ user });
});

// PATCH /api/users/:id/status  { status }
router.patch("/:id/status", verifyToken, authorizeRoles("ADMIN", "SUPER_ADMIN"), async (req, res) => {
  const orgId = requireAdminOrg(req.user);
  const { status } = req.body || {};
  if (!UUID_RE.test(req.params.id)) throw httpError(400, "Invalid user id");
  if (!["ACTIVE", "SUSPENDED"].includes(status)) {
    throw httpError(400, "Status must be ACTIVE or SUSPENDED");
  }
  if (req.params.id === req.user.id) throw httpError(400, "You cannot change your own status");

  const user = await User.updateStatus(req.params.id, orgId, status);
  if (!user) throw httpError(404, "User not found in your organization");
  res.json({ user });
});

module.exports = router;
