/**
 * middlewares/validate.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Request-validation foundation (audit §15.3 / Phase 2 task 2.3).
 *
 * Runs a Zod schema against `req.body` and, on failure, raises a 400 AppError
 * carrying the first validation message — so unsafe values never reach
 * business logic. On success it replaces `req.body` with the parsed (coerced)
 * data, giving controllers correctly-typed values.
 *
 *   router.post('/create', validate(jobCreationSchema), createJob);
 */
const AppError = require('../utils/AppError');

const validate = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path  = issue.path.join('.');
    const message = path ? `${path}: ${issue.message}` : issue.message;
    return next(new AppError(400, message));
  }
  req.body = result.data;
  next();
};

module.exports = validate;
