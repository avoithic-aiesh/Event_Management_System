const crypto = require("crypto");
const db = require("../config/db");
const User = require("./User");

const TOKEN_TTL_MINUTES = 30;
// 32 random bytes, base64url: 43 characters.
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

// How many reset links were requested for the user in the last `minutes`.
async function countRecent(userId, minutes) {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS total FROM password_reset_tokens
     WHERE user_id = $1 AND created_at > now() - make_interval(mins => $2::int)`,
    [userId, minutes]
  );
  return rows[0].total;
}

/**
 * Creates a reset token for the user and returns it. Only its hash is stored.
 * Earlier unused links of the user stop working.
 */
async function create(userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "UPDATE password_reset_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL",
      [userId]
    );
    await client.query(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + make_interval(mins => $3::int))`,
      [userId, hashToken(token), TOKEN_TTL_MINUTES]
    );
    await client.query("COMMIT");
    return token;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Sets a new password with a valid, unused, unexpired token of an active
 * account, in one transaction: the token is used up (with any other open
 * links) and every existing session ends. Returns the user id, or null.
 */
async function resetPassword(token, passwordHash) {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT t.user_id
       FROM password_reset_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > now()
         AND u.status = 'ACTIVE'
       FOR UPDATE OF t`,
      [hashToken(token)]
    );
    if (!rows[0]) {
      await client.query("ROLLBACK");
      return null;
    }
    const userId = rows[0].user_id;
    await client.query(
      "UPDATE password_reset_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL",
      [userId]
    );
    await User.updatePasswordHash(userId, passwordHash, client);
    await client.query("COMMIT");
    return userId;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// Deletes tokens that expired more than a day ago.
async function purgeExpired() {
  const { rowCount } = await db.query(
    "DELETE FROM password_reset_tokens WHERE expires_at < now() - interval '1 day'"
  );
  return rowCount;
}

module.exports = { TOKEN_TTL_MINUTES, countRecent, create, resetPassword, purgeExpired };
