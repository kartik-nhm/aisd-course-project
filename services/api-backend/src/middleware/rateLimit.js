/**
 * Minimal in-memory fixed-window rate limiter (no dependencies).
 * Good enough for a single API instance; use a shared store (e.g. Redis) if you run several.
 *
 * Usage:
 *   const { createRateLimiter } = require('../middleware/rateLimit');
 *   router.post('/login', createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10, keyFn: (req) => req.ip }), handler);
 */
function createRateLimiter({ windowMs, max, keyFn = (req) => req.ip || 'unknown', message = 'Too many requests. Please wait and try again.' }) {
  const hits = new Map();
  let lastSweep = Date.now();

  return function rateLimit(req, res, next) {
    const now = Date.now();
    if (now - lastSweep > windowMs) {
      for (const [key, entry] of hits) {
        if (now >= entry.resetAt) hits.delete(key);
      }
      lastSweep = now;
    }
    const key = String(keyFn(req) || 'unknown');
    let entry = hits.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    const remaining = Math.max(0, max - entry.count);
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(remaining));
    if (entry.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return res.status(429).json({ error: message });
    }
    return next();
  };
}

module.exports = { createRateLimiter };
