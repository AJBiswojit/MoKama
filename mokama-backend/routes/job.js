const express = require('express');
const router  = express.Router();
const {
  // Core
  createJob, sendJobRequest,
  // Worker — request
  acceptJob, rejectJob,
  // Employer — booking
  confirmBooking,
  // Per Day — daily loop
  markArrived, confirmArrival,
  logDayComplete, confirmDailyPayReceived,
  // Per Hour — clock flow
  markOnTheWay, startHourlyWork,
  completeHourlyWork, approveAndPayHourly,
  confirmHourlyPayReceived,
  // Queries
  getWorkerJobs, getWorkerRequests,
  getEmployerJobs, searchWorkers,
  cancelJob, getJobDetail,
} = require('../controllers/jobController');

const { protect, requireRole } = require('../middlewares/auth');
const checkApproval            = require('../middlewares/checkApproval');
const { loadJob, requireJobEmployer, requireJobWorker } = require('../middlewares/jobOwnership');
const validate                 = require('../middlewares/validate');
const { jobCreationSchema }    = require('../validators/job');
const { dayCompleteSchema, approvePaySchema } = require('../validators/payment');

// ── Employer: Job creation & request ──────────────────────────────────────────
router.post('/create',           protect, requireRole('employer'), checkApproval, validate(jobCreationSchema), createJob);
router.post('/send-request',     protect, requireRole('employer'), checkApproval, sendJobRequest);

// ── Employer: Booking confirmation ────────────────────────────────────────────
router.patch('/:jobId/confirm-booking',  protect, requireRole('employer'), checkApproval, loadJob(), requireJobEmployer, confirmBooking);

// ── Per Day — Employer side ───────────────────────────────────────────────────
router.patch('/:jobId/confirm-arrival',  protect, requireRole('employer'), loadJob(), requireJobEmployer, confirmArrival);
router.patch('/:jobId/day-complete',     protect, requireRole('employer'), validate(dayCompleteSchema), loadJob(), requireJobEmployer, logDayComplete);

// ── Per Day — Worker side ─────────────────────────────────────────────────────
router.patch('/:jobId/arrived',          protect, requireRole('worker'), checkApproval, loadJob(), requireJobWorker, markArrived);
router.patch('/:jobId/day-pay/:dayLogId/confirm', protect, requireRole('worker'), loadJob(), requireJobWorker, confirmDailyPayReceived);

// ── Per Hour — Worker side ────────────────────────────────────────────────────
router.patch('/:jobId/on-the-way',       protect, requireRole('worker'), checkApproval, loadJob(), requireJobWorker, markOnTheWay);
router.patch('/:jobId/start-work',       protect, requireRole('worker'), checkApproval, loadJob(), requireJobWorker, startHourlyWork);
router.patch('/:jobId/complete-work',    protect, requireRole('worker'), loadJob(), requireJobWorker, completeHourlyWork);

// ── Per Hour — Employer side ──────────────────────────────────────────────────
router.patch('/:jobId/approve-pay',      protect, requireRole('employer'), validate(approvePaySchema), loadJob(), requireJobEmployer, approveAndPayHourly);

// ── Per Hour — Worker confirm payment ─────────────────────────────────────────
router.patch('/:jobId/confirm-hourly-pay', protect, requireRole('worker'), loadJob(), requireJobWorker, confirmHourlyPayReceived);

// ── Worker: request accept / reject ──────────────────────────────────────────
router.patch('/request/:requestId/accept', protect, requireRole('worker'), checkApproval, acceptJob);
router.patch('/request/:requestId/reject', protect, requireRole('worker'), rejectJob);

// ── Queries ───────────────────────────────────────────────────────────────────
router.get('/employer',         protect, requireRole('employer'), getEmployerJobs);
router.get('/worker',           protect, requireRole('worker'),   getWorkerJobs);
router.get('/worker/requests',  protect, requireRole('worker'),   getWorkerRequests);
router.get('/search-workers',   protect, requireRole('employer'), checkApproval, searchWorkers);

// ── Employer: cancel/delete an OPEN job ──────────────────────────────────────
router.patch('/:jobId/cancel',        protect, requireRole('employer'), loadJob(), requireJobEmployer, cancelJob);

// ── Employer: get single job full detail ─────────────────────────────────────
router.get('/:jobId/detail',          protect, requireRole('employer'), loadJob(), requireJobEmployer, getJobDetail);

module.exports = router;
