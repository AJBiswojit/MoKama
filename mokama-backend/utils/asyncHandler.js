/**
 * utils/asyncHandler.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Wraps an async route handler so rejected promises / thrown errors are
 * forwarded to Express's error middleware instead of being swallowed or
 * crashing the process (audit §15.2 "no global error handler", Phase 2 task 2.2).
 *
 *   router.get('/x', asyncHandler(async (req, res) => { ... }));
 */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

module.exports = asyncHandler;
