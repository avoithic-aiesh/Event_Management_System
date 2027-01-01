const httpError = require("../utils/httpError");

/**
 * Simple per-IP limit for sensitive public endpoints (password reset).
 * In memory, so each server counts separately; enough to stop scripted abuse
 * without an extra service. Behind a proxy, set Express "trust proxy" so
 * req.ip is the visitor's address.
 */
function rateLimit({ windowMs, max, message }) {
  const hits = new Map();

  // Forget old entries now and then so the map cannot grow without bound.
  setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, times] of hits) {
      const recent = times.filter((t) => t > cutoff);
      if (recent.length === 0) hits.delete(key);
      else hits.set(key, recent);
    }
  }, windowMs).unref();

  return (req, _res, next) => {
    const now = Date.now();
    const key = req.ip || "unknown";
    const recent = (hits.get(key) || []).filter((t) => t > now - windowMs);
    if (recent.length >= max) throw httpError(429, message);
    recent.push(now);
    hits.set(key, recent);
    next();
  };
}

module.exports = { rateLimit };
