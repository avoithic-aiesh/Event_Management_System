// Session tokens (JWT). A token carries the user's session version (tv);
// changing the password increments the version, so older tokens stop working.
const jwt = require("jsonwebtoken");
const env = require("../config/env");

function signSession(user) {
  return jwt.sign({ sub: user.id, tv: user.tokenVersion || 0 }, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN,
  });
}

module.exports = { signSession };
