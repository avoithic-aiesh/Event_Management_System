const jwt = require("jsonwebtoken");
const env = require("../config/env");
const User = require("../models/User");
const httpError = require("../utils/httpError");

// A session from before the last password change carries an older version,
// so a password change or reset signs out every other session.
function isStaleSession(payload, user) {
  return (payload.tv ?? 0) !== user.tokenVersion;
}

// Step 1: who are you? Reads the token and loads the user into req.user.
// The user is loaded from the database each time, so a suspended account stops working at once.
async function verifyToken(req, _res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) throw httpError(401, "Login required");

  let payload;
  try {
    payload = jwt.verify(token, env.JWT_SECRET);
  } catch {
    throw httpError(401, "Invalid or expired token");
  }

  const user = await User.findById(payload.sub);
  if (!user || user.status !== "ACTIVE")
    throw httpError(401, "Account not available");
  if (isStaleSession(payload, user)) {
    throw httpError(401, "Your password was changed. Please log in again");
  }

  req.user = user;
  next();
}

// Same as verifyToken, but a missing, invalid or expired token is ignored
// instead of rejected, so the handler can treat the caller as a visitor.
// Used by GET /api/events/:id, which answers differently for admins.
async function optionalAuth(req, _res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return next();

  let payload;
  try {
    payload = jwt.verify(token, env.JWT_SECRET);
  } catch {
    return next();
  }

  const user = await User.findById(payload.sub);
  if (user && user.status === "ACTIVE" && !isStaleSession(payload, user)) req.user = user;
  next();
}

// Step 2: are you allowed? Use after verifyToken.
// Example: router.get("/", verifyToken, authorizeRoles("ADMIN", "SUPER_ADMIN"), handler);
function authorizeRoles(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      throw httpError(403, "You do not have permission to do this");
    }
    next();
  };
}

module.exports = { verifyToken, optionalAuth, authorizeRoles };
