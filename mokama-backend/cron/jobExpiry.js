const cron = require('node-cron');
const JobRequest = require('../models/JobRequest');
const Job = require('../models/Job');
const { JOB_STATUS } = require('../models/Job');
const { updateHonourScore } = require('../utils/honour');

// Expire old job requests — previously an anonymous inline handler.
// Behaviour is unchanged; it is named and exported so tests can exercise it.
//
// Task 2.1 (audit §12.2): the reopen is now conditional. The old code blindly
// set the job to OPEN/worker:null based on the *request*, so a job that had
// been accepted / cancelled / completed / reassigned since the request was
// created could be incorrectly reset to OPEN. The job is now reopened only
// while it is STILL in REQUEST_SENT for the very worker this request was sent
// to — and the request is claimed EXPIRED atomically (still PENDING), so a
// concurrent accept can never be clobbered nor double-penalise the worker.
async function expireJobRequests() {
  try {
    const now = new Date();
    const expiredRequests = await JobRequest.find({
      status: 'PENDING',
      expiresAt: { $lt: now }
    });

    let expiredCount = 0;
    for (const request of expiredRequests) {
      // Atomically mark the request EXPIRED only if it is still PENDING.
      // If a concurrent accept/reject already processed it, skip entirely.
      const claimed = await JobRequest.findOneAndUpdate(
        { _id: request._id, status: 'PENDING' },
        { $set: { status: 'EXPIRED' } },
        { new: true }
      );
      if (!claimed) continue;

      // Penalise worker for not responding (exactly once per claimed request)
      await updateHonourScore(request.worker, 'worker', 'NO_RESPONSE');

      // Reopen the job ONLY if it is still REQUEST_SENT for THIS worker.
      // Any other state (ACCEPTED, CANCELLED, COMPLETED, reassigned…) is left
      // untouched, so expiration can never resurrect or corrupt newer state.
      await Job.findOneAndUpdate(
        { _id: request.job, status: JOB_STATUS.REQUEST_SENT, worker: request.worker },
        { $set: { status: JOB_STATUS.OPEN, worker: null } }
      );

      expiredCount++;
    }

    if (expiredCount > 0) {
      console.log(`⏰ Expired ${expiredCount} job request(s)`);
    }
  } catch (err) {
    console.error('Cron error (job expiry):', err.message);
  }
}

// Check payment delays and penalise stuck employers.
// Idempotent (audit §4.26 / C12): the single payment-delay penalty for a job is
// claimed atomically via the `paymentDelayPenalisedAt` marker BEFORE the honour
// change is applied, so re-running the cron (or a concurrent execution) can
// never penalise the same job twice.
async function penalisePaymentDelays() {
  try {
    const stuckJobs = await Job.find({
      status: JOB_STATUS.PAYMENT_PENDING,
      workCompletedAt: { $lt: new Date(Date.now() - 24 * 60 * 60 * 1000) }, // 24 hours
      paymentDelayPenalisedAt: null,
    });

    let penalised = 0;
    for (const job of stuckJobs) {
      // Atomically claim this job's one-time penalty
      const claimed = await Job.findOneAndUpdate(
        { _id: job._id, paymentDelayPenalisedAt: null },
        { $set: { paymentDelayPenalisedAt: new Date() } },
        { new: true }
      );
      if (!claimed) continue; // another run claimed it first

      await updateHonourScore(job.employer, 'employer', 'PAYMENT_DELAYED');
      penalised++;
    }

    if (penalised > 0) {
      console.log(`⚠️ Penalised ${penalised} employer(s) for payment delay`);
    }
  } catch (err) {
    console.error('Cron error (payment check):', err.message);
  }
}

// ─── Scheduling (unchanged) ──────────────────────────────────────────────────
// These are the crons server.js already starts (jobExpiry only — the lifecycle
// engine in cron/jobLifecycle.js remains NOT started).
// Scheduling is skipped under NODE_ENV=test so tests can call the handlers
// directly without background ticks racing the assertions.
if (process.env.NODE_ENV !== 'test') {
  // Run every 2 minutes to expire old job requests
  cron.schedule('*/2 * * * *', expireJobRequests);

  // Run every hour to check payment delays
  cron.schedule('0 * * * *', penalisePaymentDelays);

  console.log('✅ Cron jobs registered');
}

module.exports = { expireJobRequests, penalisePaymentDelays };
