const cron = require('node-cron');
const JobRequest = require('../models/JobRequest');
const Job = require('../models/Job');
const { JOB_STATUS } = require('../models/Job');
const { updateHonourScore } = require('../utils/honour');

// Expire old job requests — previously an anonymous inline handler.
// Behaviour is unchanged; it is named and exported so tests can exercise it.
async function expireJobRequests() {
  try {
    const expiredRequests = await JobRequest.find({
      status: 'PENDING',
      expiresAt: { $lt: new Date() }
    });

    for (const request of expiredRequests) {
      request.status = 'EXPIRED';
      await request.save();

      // Penalise worker for not responding
      await updateHonourScore(request.worker, 'worker', 'NO_RESPONSE');

      // Reopen the job
      await Job.findByIdAndUpdate(request.job, {
        status: JOB_STATUS.OPEN,
        worker: null
      });
    }

    if (expiredRequests.length > 0) {
      console.log(`⏰ Expired ${expiredRequests.length} job request(s)`);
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
