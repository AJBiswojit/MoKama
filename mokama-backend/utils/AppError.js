/**
 * utils/AppError.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Operational error class — the single way controllers signal an expected
 * failure to the global error middleware (audit §15.3, Phase 2 task 2.2).
 *
 *   throw new AppError(404, 'Job not found');
 *   throw new AppError(403, 'Account rejected', 'ACCOUNT_REJECTED');
 *
 * `statusCode` — HTTP status to return.
 * `message`    — safe, user-facing message (no internals).
 * `code`       — optional machine-readable code (preserves existing contract
 *                codes such as ACCOUNT_REJECTED / ACCOUNT_PENDING).
 * `isOperational` — marks expected errors; unknown/unexpected errors are the
 *                   ones the middleware treats as 500 (and masks in prod).
 */
class AppError extends Error {
  constructor(statusCode, message, code = null) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

module.exports = AppError;
