/**
 * middlewares/jobOwnership.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Centralised job-ownership checks (audit §16.9 / Phase 2 task 2.4).
 *
 * Replaces the ~16 duplicated `job.employer/worker.toString() !==
 * req.user._id.toString()` checks (and their redundant `Job.findById` calls)
 * scattered through jobController with one load + two guards.
 *
 * Expected chain:  protect → requireRole → checkApproval → loadJob →
 *                  requireJobEmployer|requireJobWorker → controller.
 *
 * Policy is unchanged: a missing job → 404, a non-owner or wrong role → 403.
 */
const Job = require('../models/Job');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');

// Load the job referenced by a route param onto req.job (404 when missing).
const loadJob = (param = 'jobId') =>
  asyncHandler(async (req, res, next) => {
    const job = await Job.findById(req.params[param]);
    if (!job) throw new AppError(404, 'Job not found');
    req.job = job;
    next();
  });

// Authenticated user must be the job's employer.
const requireJobEmployer = (req, res, next) => {
  if (req.userRole !== 'employer') return next(new AppError(403, 'Access denied'));
  if (!req.job || req.job.employer.toString() !== req.user._id.toString())
    return next(new AppError(403, 'Not your job'));
  next();
};

// Authenticated user must be the job's assigned worker.
const requireJobWorker = (req, res, next) => {
  if (req.userRole !== 'worker') return next(new AppError(403, 'Access denied'));
  if (!req.job || !req.job.worker || req.job.worker.toString() !== req.user._id.toString())
    return next(new AppError(403, 'Not your job'));
  next();
};

module.exports = { loadJob, requireJobEmployer, requireJobWorker };
