/**
 * utils/activeJobs.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Single source of truth for the denormalised `Employer.activeJobs` counter.
 *
 * Canonical invariant (audit §11.3 / Phase 2 task 2.5): the counter equals the
 * number of the employer's jobs currently in an ACTIVE_JOB_STATUSES state
 * (ACCEPTED → PAYMENT_PENDING). It is:
 *   • incremented exactly once, on entry to an active state (acceptJob), and
 *   • decremented exactly once, on exit to a terminal state (COMPLETED /
 *     CANCELLED via completion or dispute resolution).
 *
 * The decrement is clamped at zero so a failed/duplicate transition can never
 * drive the counter negative (the audit's "drifts negative" defect).
 */
const Employer = require('../models/Employer');

const incrementActiveJobs = (employerId) =>
  Employer.updateOne({ _id: employerId }, { $inc: { activeJobs: 1 } });

const decrementActiveJobs = (employerId) =>
  Employer.updateOne(
    { _id: employerId },
    [{ $set: { activeJobs: { $max: [0, { $add: [{ $ifNull: ['$activeJobs', 0] }, -1] }] } } }]
  );

module.exports = { incrementActiveJobs, decrementActiveJobs };
