const router = require("express").Router();
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const env = require("../config/env");
const User = require("../models/User");
const { verifyToken } = require("../middleware/auth");
const httpError = require("../utils/httpError");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// POST /api/auth/signup  { fullName, email, password }
// Public signup creates a MEMBER account.
router.post("/signup", async (req, res) => {
  const { fullName, email, password } = req.body || {};

  if (typeof fullName !== "string" || fullName.trim().length < 2) {
    throw httpError(400, "Name is too short");
  }
  if (typeof email !== "string" || !EMAIL_RE.test(email)) {
    throw httpError(400, "Enter a valid email");
  }
  if (typeof password !== "string" || password.length < 8) {
    throw httpError(400, "Password must be at least 8 characters");
  }
  if (password.length > 72) throw httpError(400, "Password is too long");

  try {
    const user = await User.create({
      fullName: fullName.trim(),
      email: email.toLowerCase(),
      passwordHash: await bcrypt.hash(password, 10),
    });
    res.status(201).json({ user });
  } catch (err) {
    if (err.code === "23505") throw httpError(409, "Email already registered");
    throw err;
  }
});

// POST /api/auth/register-organization  { organizationName, fullName, email, password }
// Creates an isolated organization workspace and its primary ADMIN user.
router.post("/register-organization", async (req, res) => {
  const { organizationName, fullName, email, password } = req.body || {};

  if (typeof organizationName !== "string" || organizationName.trim().length < 2) {
    throw httpError(400, "Organization name must be at least 2 characters");
  }
  if (typeof fullName !== "string" || fullName.trim().length < 2) {
    throw httpError(400, "Full name is too short");
  }
  if (typeof email !== "string" || !EMAIL_RE.test(email)) {
    throw httpError(400, "Enter a valid email");
  }
  if (typeof password !== "string" || password.length < 8) {
    throw httpError(400, "Password must be at least 8 characters");
  }
  if (password.length > 72) throw httpError(400, "Password is too long");

  try {
    const { organization, user } = await User.createOrganizationAndAdmin({
      organizationName: organizationName.trim(),
      fullName: fullName.trim(),
      email: email.toLowerCase(),
      passwordHash: await bcrypt.hash(password, 10),
    });
    const token = jwt.sign({ sub: user.id }, env.JWT_SECRET, {
      expiresIn: env.JWT_EXPIRES_IN,
    });
    res.status(201).json({ token, user: User.toPublic(user), organization });
  } catch (err) {
    if (err.code === "23505") throw httpError(409, "Email already registered");
    throw err;
  }
});

// POST /api/auth/login  { email, password }  ->  { token, user }
router.post("/login", async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== "string" || typeof password !== "string") {
    throw httpError(400, "Email and password are required");
  }

  const user = await User.findByEmail(email.toLowerCase());
  const passwordOk = user && (await bcrypt.compare(password, user.passwordHash));

  if (!passwordOk) throw httpError(401, "Wrong email or password");
  if (user.status !== "ACTIVE") throw httpError(403, "Account suspended");

  const token = jwt.sign({ sub: user.id }, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN,
  });
  res.json({ token, user: User.toPublic(user) });
});

// GET /api/auth/me  (any logged-in user)
router.get("/me", verifyToken, (req, res) => {
  res.json({ user: req.user });
});

module.exports = router;
