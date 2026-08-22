/**
 * validators/payment.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Zod schemas for payment/work action payloads (Phase 2 task 2.3, priority 3).
 *
 * These mirror the Phase 1 business rules at the route boundary. A missing,
 * null or empty value is treated as "not provided" (so the controller's
 * existing agreed-wage / clocked-hours fallback still applies); any provided
 * value must be a positive number. This is strictly additive — it does not
 * change the existing business contract.
 */
const { z } = require('zod');

// positive when provided, absent otherwise
const positiveAmount = z.preprocess(
  (v) => (v === undefined || v === null || v === '') ? undefined : v,
  z.coerce.number('must be a number').positive('must be a positive number').optional()
);

// payAmount — per-day logDayComplete
const dayCompleteSchema = z.object({ payAmount: positiveAmount }).passthrough();

// approvedHours — per-hour approveAndPayHourly
const approvePaySchema = z.object({ approvedHours: positiveAmount }).passthrough();

module.exports = { dayCompleteSchema, approvePaySchema };
