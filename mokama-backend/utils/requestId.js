/**
 * utils/requestId.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Tiny Express middleware that assigns a per-request identifier, exposed as
 * `req.id`. The structured logger and the global error middleware attach it to
 * their output so a failing request can be traced through the logs (Phase 2
 * task 2.7 — "request identifier where appropriate").
 */
const crypto = require('crypto');

const requestId = (req, res, next) => {
  req.id = req.get('x-request-id') || crypto.randomUUID();
  res.setHeader('x-request-id', req.id);
  next();
};

module.exports = requestId;
