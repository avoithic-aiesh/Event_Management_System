const router = require("express").Router();
const bcrypt = require("bcryptjs");
const { signSession } = require("../utils/authToken");
const env = require("../config/env");
const User = require("../models/User");
const { verifyToken } = require("../middleware/auth");
const { rawFileBody } = require("../middleware/rawFileBody");
const UploadedImage = require("../models/UploadedImage");
const PasswordReset = require("../models/PasswordReset");
const mailer = require("../services/mailer");
const emailTemplates = require("../services/emailTemplates");
const { rateLimit } = require("../middleware/rateLimit");
const fileStorage = require("../services/fileStorage");
const httpError = require("../utils/httpError");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Digits with optional leading +, spaces, dashes and brackets; 7 to 15 digits.
const PHONE_RE = /^\+?[0-9\s\-()]{7,20}$/;
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const AVATAR_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_AVATARS_PER_DAY = 20;
// Reset links one account can request per hour (beyond this, requests are
// accepted but no email is sent, so the answer never reveals anything).
const MAX_RESETS_PER_HOUR = 3;
const FORGOT_RESPONSE = {
  message: `If an account exists for that email, we sent a link to reset the password. It expires in ${PasswordReset.TOKEN_TTL_MINUTES} minutes.`,
};
const forgotLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: "Too many reset requests. Try again in 15 minutes",
});
const resetLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many attempts. Try again in 15 minutes",
});

function checkNewPassword(newPassword) {
  if (typeof newPassword !== "string" || newPassword.length < 8) {
    throw httpError(400, "New password must be at least 8 characters");
  }
  if (newPassword.length > 72) throw httpError(400, "New password is too long");
}

// Security notice; never fails the request that triggered it.
async function sendPasswordChangedEmail(user) {
  try {
    await mailer.queue([
      { to: user.email, kind: "PASSWORD_CHANGED", ...emailTemplates.passwordChanged({ name: user.fullName }) },
    ]);
  } catch (err) {
    console.warn("Could not queue the password-changed email:", err.message);
  }
}

// "" or null clears the phone number; anything else must look like one.
function normalizePhone(value) {
  if (value === null || (typeof value === "string" && value.trim() === "")) return null;
  if (typeof value !== "string") throw httpError(400, "Enter a valid phone number");
  const phone = value.trim().replace(/\s+/g, " ");
  const digits = phone.replace(/\D/g, "").length;
  if (!PHONE_RE.test(phone) || digits < 7 || digits > 15) {
    throw httpError(400, "Enter a valid phone number, for example +977 9812345678");
  }
  return phone;
}

// Deletes a replaced profile photo (record and file). Failures only leave an
// orphan file, so they never fail the request.
async function removeOldAvatar(imageId, userId) {
  if (!imageId) return;
  try {
    const storageKey = await UploadedImage.removeAvatar(imageId, userId);
    if (storageKey) await fileStorage.remove(storageKey);
  } catch (err) {
    console.warn("Could not delete an old profile photo:", err.message);
  }
}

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
    const token = signSession(user);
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

  const token = signSession(user);
  res.json({ token, user: User.toPublic(user) });
});

// GET /api/auth/me  (any logged-in user)
router.get("/me", verifyToken, (req, res) => {
  res.json({ user: req.user });
});

// PATCH /api/auth/me  { fullName?, phone?, emailNotifications? }  (any logged-in user; edits their own profile)
router.patch("/me", verifyToken, async (req, res) => {
  const { fullName, phone, emailNotifications } = req.body || {};
  const changes = {};
  if (fullName !== undefined) {
    if (typeof fullName !== "string" || fullName.trim().length < 2 || fullName.trim().length > 100) {
      throw httpError(400, "Name must be 2 to 100 characters");
    }
    changes.fullName = fullName.trim();
  }
  if (phone !== undefined) changes.phone = normalizePhone(phone);
  if (emailNotifications !== undefined) {
    if (typeof emailNotifications !== "boolean") throw httpError(400, "emailNotifications must be true or false");
    changes.emailNotifications = emailNotifications;
  }
  if (Object.keys(changes).length === 0) throw httpError(400, "Nothing to update");

  const user = await User.updateProfile(req.user.id, changes);
  res.json({ user });
});

// PUT /api/auth/me/password  { currentPassword, newPassword }  (any logged-in user)
router.put("/me/password", verifyToken, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (typeof currentPassword !== "string" || !currentPassword) {
    throw httpError(400, "Enter your current password");
  }
  checkNewPassword(newPassword);
  if (newPassword === currentPassword) {
    throw httpError(400, "New password must be different from the current one");
  }

  const storedHash = await User.findPasswordHash(req.user.id);
  if (!storedHash || !(await bcrypt.compare(currentPassword, storedHash))) {
    throw httpError(400, "Current password is incorrect");
  }
  // Every other session ends; this one continues with a fresh token.
  const tokenVersion = await User.updatePasswordHash(req.user.id, await bcrypt.hash(newPassword, 10));
  await sendPasswordChangedEmail(req.user);
  res.json({ token: signSession({ id: req.user.id, tokenVersion }) });
});

// POST /api/auth/forgot-password  { email }  (public)
// Always the same answer, so it cannot be used to find out who has an account.
router.post("/forgot-password", forgotLimit, async (req, res) => {
  const { email } = req.body || {};
  if (typeof email !== "string" || !EMAIL_RE.test(email.trim())) {
    throw httpError(400, "Enter a valid email");
  }

  const user = await User.findByEmail(email.trim().toLowerCase());
  if (user && user.status === "ACTIVE" && (await PasswordReset.countRecent(user.id, 60)) < MAX_RESETS_PER_HOUR) {
    const token = await PasswordReset.create(user.id);
    // The token is in the URL fragment (#), which browsers never send to a server.
    const url = `${env.APP_URL}/reset-password#token=${token}`;
    await mailer.queue([
      {
        to: user.email,
        kind: "PASSWORD_RESET",
        sensitive: true,
        ...emailTemplates.passwordReset({ name: user.fullName, url, minutes: PasswordReset.TOKEN_TTL_MINUTES }),
      },
    ]);
  }
  res.json(FORGOT_RESPONSE);
});

// POST /api/auth/reset-password  { token, newPassword }  (public)
// Sets the new password and signs out every session. The user then logs in.
router.post("/reset-password", resetLimit, async (req, res) => {
  const { token, newPassword } = req.body || {};
  checkNewPassword(newPassword);
  const userId = await PasswordReset.resetPassword(token, await bcrypt.hash(newPassword, 10));
  if (!userId) {
    throw httpError(400, "This reset link is invalid, already used or expired. Request a new one");
  }
  const user = await User.findById(userId);
  if (user) await sendPasswordChangedEmail(user);
  res.json({ message: "Your password has been reset. You can log in now." });
});

// PUT /api/auth/me/avatar   Body: the photo's raw bytes (JPEG, PNG or WebP, up to 2 MB).
// Replaces the user's profile photo. -> { user }
router.put("/me/avatar", verifyToken, ...rawFileBody(MAX_AVATAR_BYTES), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    throw httpError(400, "Choose a photo to upload");
  }
  const fileType = fileStorage.detectFileType(req.body);
  if (!fileType || !AVATAR_MIME_TYPES.includes(fileType.mimeType)) {
    throw httpError(400, "Only JPEG, PNG or WebP images are accepted");
  }
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  if ((await UploadedImage.countByUploaderSince(req.user.id, "AVATAR", since)) >= MAX_AVATARS_PER_DAY) {
    throw httpError(429, "You have changed your photo too often today. Try again tomorrow");
  }

  const storageKey = await fileStorage.save(req.body, { folder: "avatars", extension: fileType.extension });
  let image;
  try {
    image = await UploadedImage.create({
      kind: "AVATAR",
      mimeType: fileType.mimeType,
      sizeBytes: req.body.length,
      storageKey,
      uploadedBy: req.user.id,
    });
  } catch (err) {
    await fileStorage.remove(storageKey).catch(() => {});
    throw err;
  }

  const previous = await User.setAvatar(req.user.id, image.id);
  await removeOldAvatar(previous, req.user.id);
  res.json({ user: await User.findById(req.user.id) });
});

// DELETE /api/auth/me/avatar   Removes the profile photo. -> { user }
router.delete("/me/avatar", verifyToken, async (req, res) => {
  const previous = await User.setAvatar(req.user.id, null);
  await removeOldAvatar(previous, req.user.id);
  res.json({ user: await User.findById(req.user.id) });
});

module.exports = router;
