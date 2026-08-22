/**
 * middlewares/errorHandler.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Global error middleware (audit §15.3 / Phase 2 task 2.2).
 *
 * Controller → throw AppError → asyncHandler → this middleware → envelope.
 *
 * Maps common low-level errors to the right status code and returns the
 * project's existing `{ success:false, message, code? }` envelope. In
 * production, unexpected (5xx) errors are masked to a generic message so no
 * stack trace or internal detail leaks (audit S4/S5); in development/test the
 * original message is preserved for diagnostics.
 *
 * Every 5xx is logged through the structured logger with the request id.
 */
const logger = require('../utils/logger');

const errorHandler = (err, req, res, _next) => {
  const isProd = process.env.NODE_ENV === 'production';
  let statusCode = err.statusCode || 500;
  let message    = err.message || 'Internal server error';
  let code       = err.code || null;

  // ── Map well-known library errors to sensible statuses ───────────────────
  if (err.name === 'CastError') {
    statusCode = 400;
    message    = 'Invalid identifier format';
  } else if (err.name === 'ValidationError') {
    statusCode = 400;
    message    = Object.values(err.errors || {}).map(e => e.message).join(', ') || 'Validation failed';
  } else if (err.name === 'MongoServerError' && err.code === 11000) {
    statusCode = 409;
    message    = 'A record with that value already exists';
  } else if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
    statusCode = 401;
    message    = 'Invalid or expired token';
  } else if (err.type === 'entity.parse.failed') {
    statusCode = 400;
    message    = 'Invalid JSON payload';
  }

  // ── Mask unexpected errors in production ──────────────────────────────────
  if (statusCode >= 500 && isProd) {
    message = 'Internal server error';
  }

  // ── Structured log (redacted) — only server-side, never the client ───────
  if (statusCode >= 500) {
    logger.error(
      { err: { message: err.message, stack: err.stack, name: err.name }, reqId: req.id, statusCode },
      'unhandled error'
    );
  }

  res.status(statusCode).json({
    success: false,
    message,
    ...(code && { code }),
  });
};

module.exports = errorHandler;
