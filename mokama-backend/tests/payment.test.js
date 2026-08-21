/**
 * Task 3 — payment-delay penalty idempotency (cron handler invoked directly;
 *          the lifecycle cron itself is NOT activated).
 * Task 4 — payAmount validation (per-day) and approvedHours validation (per-hour).
 */
const request = require('supertest');
const { createTestApp } = require('./helpers/app');
const { createWorker, createEmployer, createJob, authHeader } = require('./helpers/fixtures');
const Job = require('../models/Job');
const JobRequest = require('../models/JobRequest');
const HonourLog = require('../models/HonourLog');
const Employer = require('../models/Employer');
const { JOB_STATUS } = require('../models/Job');
const { HONOUR_EVENTS } = require('../utils/honour');

const app = createTestApp();

// ─── helpers ─────────────────────────────────────────────────────────────────
async function setupDayJob(wage = 500) {
  const employer = await createEmployer();
  const worker = await createWorker();
  const job = await createJob(employer._id, {
    jobType: 'per_day', wage, numberOfDays: 1,
    status: JOB_STATUS.ACCEPTED, worker: worker._id,
  });
  await request(app).patch(`/api/jobs/${job._id}/confirm-booking`).set(authHeader(employer._id, 'employer'));
  await request(app).patch(`/api/jobs/${job._id}/arrived`).set(authHeader(worker._id, 'worker'));
  await request(app).patch(`/api/jobs/${job._id}/confirm-arrival`).set(authHeader(employer._id, 'employer'));
  const fresh = await Job.findById(job._id);
  expect(fresh.status).toBe(JOB_STATUS.WORK_IN_PROGRESS); // precondition
  return { employer, worker, job: fresh };
}

async function setupHourlyJob(wage = 100, clockedHoursAgo = 2) {
  const employer = await createEmployer();
  const worker = await createWorker();
  const job = await createJob(employer._id, {
    jobType: 'per_hour', wage,
    status: JOB_STATUS.ACCEPTED, worker: worker._id,
  });
  await request(app).patch(`/api/jobs/${job._id}/confirm-booking`).set(authHeader(employer._id, 'employer'));
  await request(app).patch(`/api/jobs/${job._id}/on-the-way`).set(authHeader(worker._id, 'worker'));
  await request(app).patch(`/api/jobs/${job._id}/start-work`).set(authHeader(worker._id, 'worker'));
  // Backdate the clock-in so clocked hours ≈ clockedHoursAgo (recorded work info)
  await Job.updateOne({ _id: job._id }, { 'timeLog.startedAt': new Date(Date.now() - clockedHoursAgo * 3600 * 1000) });
  await request(app).patch(`/api/jobs/${job._id}/complete-work`).set(authHeader(worker._id, 'worker'));
  const fresh = await Job.findById(job._id);
  expect(fresh.status).toBe(JOB_STATUS.WORK_DONE); // precondition
  return { employer, worker, job: fresh };
}

const flushHonourLogs = async (expected, timeoutMs = 3000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await new Promise(r => setTimeout(r, 25));
    const count = await HonourLog.countDocuments({});
    if (count >= expected) return;
  }
};

// ─── Task 4a: per-day payAmount ──────────────────────────────────────────────
describe('logDayComplete — payAmount validation', () => {
  test('valid payment: no payAmount sent → releases the agreed wage', async () => {
    const { employer, worker, job } = await setupDayJob(500);
    const res = await request(app).patch(`/api/jobs/${job._id}/day-complete`).set(authHeader(employer._id, 'employer'));
    expect(res.status).toBe(200);
    const dbJob = await Job.findById(job._id);
    expect(dbJob.workLog[0].payAmount).toBe(500);
    expect(dbJob.workLog[0].paymentReleased).toBe(true);
    expect(dbJob.status).toBe(JOB_STATUS.WORK_DONE); // single-day job → final day
  });

  test('valid payment: payAmount exactly equal to the wage (boundary)', async () => {
    const { employer, job } = await setupDayJob(500);
    const res = await request(app).patch(`/api/jobs/${job._id}/day-complete`)
      .set(authHeader(employer._id, 'employer')).send({ payAmount: 500 });
    expect(res.status).toBe(200);
    expect((await Job.findById(job._id)).workLog[0].payAmount).toBe(500);
  });

  test('overpayment is allowed (employer bonus is legitimate)', async () => {
    const { employer, job } = await setupDayJob(500);
    const res = await request(app).patch(`/api/jobs/${job._id}/day-complete`)
      .set(authHeader(employer._id, 'employer')).send({ payAmount: 600 });
    expect(res.status).toBe(200);
    expect((await Job.findById(job._id)).workLog[0].payAmount).toBe(600);
  });

  test.each([
    ['underpayment', 499], ['heavy underpayment', 1], ['zero', 0], ['negative', -100],
  ])('rejects %s', async (_name, payAmount) => {
    const { employer, job } = await setupDayJob(500);
    const res = await request(app).patch(`/api/jobs/${job._id}/day-complete`)
      .set(authHeader(employer._id, 'employer')).send({ payAmount });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/payAmount/i);
    const dbJob = await Job.findById(job._id);
    expect(dbJob.workLog[0].paymentReleased).toBe(false); // nothing released
    expect(dbJob.workLog[0].payAmount).toBe(500);        // agreed wage untouched
  });

  test('rejects non-numeric payAmount', async () => {
    const { employer, job } = await setupDayJob(500);
    const res = await request(app).patch(`/api/jobs/${job._id}/day-complete`)
      .set(authHeader(employer._id, 'employer')).send({ payAmount: 'abc' });
    expect(res.status).toBe(400);
  });

  test('null/empty payAmount falls back to the agreed wage', async () => {
    const { employer, job } = await setupDayJob(450);
    for (const payAmount of [null, '']) {
      const res = await request(app).patch(`/api/jobs/${job._id}/day-complete`)
        .set(authHeader(employer._id, 'employer')).send({ payAmount });
      if (res.status === 200) {
        expect((await Job.findById(job._id)).workLog[0].payAmount).toBe(450);
        return;
      }
    }
    // day already completed in an earlier iteration is fine — the first call
    // must have succeeded with the wage fallback
    const dbJob = await Job.findById(job._id);
    expect(dbJob.workLog[0].payAmount).toBe(450);
    expect(dbJob.workLog[0].dayCompleted).toBe(true);
  });
});

// ─── Task 4b: per-hour approvedHours ─────────────────────────────────────────
describe('approveAndPayHourly — approvedHours validation (HOUR_ADJUSTMENT_THRESHOLD = 1.0)', () => {
  const clocked = (job) =>
    parseFloat(((new Date(job.timeLog.completedAt) - new Date(job.timeLog.startedAt)) / 3600000).toFixed(2));

  test('no approvedHours → clocked hours approved', async () => {
    const { employer, job } = await setupHourlyJob(100, 2);
    const res = await request(app).patch(`/api/jobs/${job._id}/approve-pay`).set(authHeader(employer._id, 'employer'));
    expect(res.status).toBe(200);
    const dbJob = await Job.findById(job._id);
    expect(Math.abs(dbJob.timeLog.approvedHours - 2)).toBeLessThan(0.05);
    expect(dbJob.timeLog.totalAmount).toBeCloseTo(dbJob.timeLog.approvedHours * 100, 1);
    expect(dbJob.status).toBe(JOB_STATUS.PAYMENT_PENDING);
  });

  test.each([
    ['upper boundary (+1.0h)', 3.0],
    ['lower boundary (−1.0h)', 1.0],
    ['small adjustment within threshold', 2.25],
  ])('allows %s', async (_name, approvedHours) => {
    const { employer, job } = await setupHourlyJob(100, 2);
    const res = await request(app).patch(`/api/jobs/${job._id}/approve-pay`)
      .set(authHeader(employer._id, 'employer')).send({ approvedHours });
    expect(res.status).toBe(200);
    const dbJob = await Job.findById(job._id);
    expect(dbJob.timeLog.approvedHours).toBe(approvedHours);
    expect(dbJob.timeLog.totalAmount).toBeCloseTo(approvedHours * 100, 1);
  });

  test.each([
    ['excessive upward adjustment', 3.5],
    ['excessive downward adjustment', 0.25],
    ['impossible huge value', 999],
    ['zero', 0],
    ['negative', -2],
  ])('rejects %s', async (_name, approvedHours) => {
    const { employer, job } = await setupHourlyJob(100, 2);
    const res = await request(app).patch(`/api/jobs/${job._id}/approve-pay`)
      .set(authHeader(employer._id, 'employer')).send({ approvedHours });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/approvedHours|recorded/i);
    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.WORK_DONE);            // unchanged
    expect(dbJob.timeLog.approvedHours).toBe(0);                // not written
    expect(dbJob.paymentConfirmedByEmployer).toBe(false);
  });

  test('rejects non-numeric approvedHours', async () => {
    const { employer, job } = await setupHourlyJob(100, 2);
    const res = await request(app).patch(`/api/jobs/${job._id}/approve-pay`)
      .set(authHeader(employer._id, 'employer')).send({ approvedHours: 'NaN' });
    expect(res.status).toBe(400);
  });

  test('normal per-hour completion flow end-to-end with default approval', async () => {
    const { employer, worker, job } = await setupHourlyJob(120, 2);
    await request(app).patch(`/api/jobs/${job._id}/approve-pay`).set(authHeader(employer._id, 'employer'));
    const confirm = await request(app).patch(`/api/jobs/${job._id}/confirm-hourly-pay`).set(authHeader(worker._id, 'worker'));
    expect(confirm.status).toBe(200);
    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.COMPLETED);
    expect(dbJob.totalAmountPaid).toBeCloseTo(dbJob.timeLog.totalAmount, 1);
  });
});

// ─── Task 3: payment-delay penalty idempotency ───────────────────────────────
describe('penalisePaymentDelays — idempotency (Task 3)', () => {
  const { penalisePaymentDelays } = require('../cron/jobExpiry');

  async function stuckJob(employerId, hoursAgo = 25, overrides = {}) {
    return createJob(employerId, {
      status: JOB_STATUS.PAYMENT_PENDING,
      workCompletedAt: new Date(Date.now() - hoursAgo * 3600 * 1000),
      ...overrides,
    });
  }

  test('a qualifying job is penalised exactly ONCE across repeated cron runs', async () => {
    const employer = await createEmployer({ honourScore: 50 });
    const job = await stuckJob(employer._id, 25);

    await penalisePaymentDelays();
    await penalisePaymentDelays();
    await penalisePaymentDelays();

    const dbEmployer = await Employer.findById(employer._id);
    expect(dbEmployer.honourScore).toBe(46); // 50 − 4, exactly one penalty

    const logs = await HonourLog.find({ userId: employer._id, reason: HONOUR_EVENTS.PAYMENT_DELAYED.reason });
    expect(logs).toHaveLength(1); // HonourLog consistent — one entry

    const dbJob = await Job.findById(job._id);
    expect(dbJob.paymentDelayPenalisedAt).not.toBeNull(); // marker written
  });

  test('concurrent cron executions cannot double-penalise', async () => {
    const employer = await createEmployer({ honourScore: 50 });
    await stuckJob(employer._id, 30);

    await Promise.all([penalisePaymentDelays(), penalisePaymentDelays(), penalisePaymentDelays()]);

    const dbEmployer = await Employer.findById(employer._id);
    expect(dbEmployer.honourScore).toBe(46);
  });

  test('jobs pending < 24h are NOT penalised (policy preserved)', async () => {
    const employer = await createEmployer({ honourScore: 50 });
    await stuckJob(employer._id, 23);
    await penalisePaymentDelays();
    expect((await Employer.findById(employer._id)).honourScore).toBe(50);
  });

  test('non-PAYMENT_PENDING jobs are never penalised', async () => {
    const employer = await createEmployer({ honourScore: 50 });
    await stuckJob(employer._id, 48, { status: JOB_STATUS.WORK_DONE });
    await stuckJob(employer._id, 48, { status: JOB_STATUS.WORK_IN_PROGRESS });
    await penalisePaymentDelays();
    expect((await Employer.findById(employer._id)).honourScore).toBe(50);
  });

  test('a job that already left PAYMENT_PENDING is not re-penalised', async () => {
    const employer = await createEmployer({ honourScore: 50 });
    const job = await stuckJob(employer._id, 25);
    await penalisePaymentDelays();
    // job gets resolved (worker confirms) but stays in the collection
    await Job.findByIdAndUpdate(job._id, { status: JOB_STATUS.COMPLETED });
    await penalisePaymentDelays();
    await penalisePaymentDelays();
    expect((await Employer.findById(employer._id)).honourScore).toBe(46);
  });

  test('unrelated honour events remain unaffected', async () => {
    const employerA = await createEmployer({ honourScore: 50 });
    const employerB = await createEmployer({ honourScore: 50 });
    await stuckJob(employerA._id, 25);

    const { updateHonourScore } = require('../utils/honour');
    await updateHonourScore(employerB._id, 'employer', 'TIMELY_PAYMENT'); // +3, unrelated

    await penalisePaymentDelays();

    expect((await Employer.findById(employerA._id)).honourScore).toBe(46);
    expect((await Employer.findById(employerB._id)).honourScore).toBe(53);
  });
});

// HonourLog entries are written fire-and-forget — give the final suite a beat
// to settle so --forceExit never truncates writes mid-flight.
afterAll(async () => {
  await new Promise(r => setTimeout(r, 150));
});
