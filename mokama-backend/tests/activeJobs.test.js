/**
 * Phase 2 task 2.5 — Employer.activeJobs counter correctness.
 *
 * Canonical invariant: activeJobs == number of the employer's jobs in an
 * ACTIVE_JOB_STATUSES state. Incremented once on entry (acceptJob), decremented
 * once on exit to a terminal state, clamped at zero.
 */
const request = require('supertest');
const { createTestApp } = require('./helpers/app');
const { createWorker, createEmployer, createJob, authHeader } = require('./helpers/fixtures');
const Job = require('../models/Job');
const Employer = require('../models/Employer');
const { JOB_STATUS } = require('../models/Job');
const { decrementActiveJobs } = require('../utils/activeJobs');
const { expireJobRequests } = require('../cron/jobExpiry');

const app = createTestApp();

const activeJobsOf = async (id) => (await Employer.findById(id)).activeJobs;

async function fullPerDaySetup(employer, worker) {
  const create = await request(app).post('/api/jobs/create').set(authHeader(employer._id, 'employer')).send({
    title: 'Counter Job', workerTypeName: 'Carpenter', jobType: 'per_day',
    address: '1 Counter St', district: 'Patna', pincode: '800001',
    startDate: new Date().toISOString(), numberOfDays: 1,
    workingDays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], wage: 500,
  });
  expect(create.status).toBe(201);
  const jobId = create.body.job._id;

  const sent = await request(app).post('/api/jobs/send-request')
    .set(authHeader(employer._id, 'employer')).send({ jobId, workerId: worker._id });
  expect(sent.status).toBe(200);
  const requestId = sent.body.jobRequest._id;
  return { jobId, requestId };
}

describe('activeJobs counter (task 2.5)', () => {
  test('normal lifecycle: OPEN → REQUEST_SENT → ACCEPTED → … → COMPLETED is balanced', async () => {
    const employer = await createEmployer({ activeJobs: 0 });
    const worker = await createWorker();
    const { jobId, requestId } = await fullPerDaySetup(employer, worker);

    expect(await activeJobsOf(employer._id)).toBe(0); // OPEN / REQUEST_SENT not active

    await request(app).patch(`/api/jobs/request/${requestId}/accept`).set(authHeader(worker._id, 'worker'));
    expect(await activeJobsOf(employer._id)).toBe(1); // entry to ACCEPTED

    await request(app).patch(`/api/jobs/${jobId}/confirm-booking`).set(authHeader(employer._id, 'employer'));
    await request(app).patch(`/api/jobs/${jobId}/arrived`).set(authHeader(worker._id, 'worker'));
    await request(app).patch(`/api/jobs/${jobId}/confirm-arrival`).set(authHeader(employer._id, 'employer'));
    expect(await activeJobsOf(employer._id)).toBe(1); // still active through work

    await request(app).patch(`/api/jobs/${jobId}/day-complete`).set(authHeader(employer._id, 'employer'));
    const job = await Job.findById(jobId);
    const dayLogId = job.workLog[0]._id;
    await request(app).patch(`/api/jobs/${jobId}/day-pay/${dayLogId}/confirm`).set(authHeader(worker._id, 'worker'));

    expect((await Job.findById(jobId)).status).toBe(JOB_STATUS.COMPLETED);
    expect(await activeJobsOf(employer._id)).toBe(0); // exit to terminal
  });

  test('cancellation from OPEN / REQUEST_SENT never decrements below the baseline', async () => {
    const employer = await createEmployer({ activeJobs: 0 });
    const job = await createJob(employer._id, { status: JOB_STATUS.OPEN });
    const res = await request(app).patch(`/api/jobs/${job._id}/cancel`).set(authHeader(employer._id, 'employer'));
    expect(res.status).toBe(200);
    expect(await activeJobsOf(employer._id)).toBe(0); // OPEN was never counted
  });

  test('expiration of a REQUEST_SENT job does not touch the counter', async () => {
    const employer = await createEmployer({ activeJobs: 0 });
    const worker = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.REQUEST_SENT, worker: worker._id });
    await require('../models/JobRequest').create({
      job: job._id, worker: worker._id, employer: employer._id,
      expiresAt: new Date(Date.now() - 1000),
    });

    await expireJobRequests();

    expect((await Job.findById(job._id)).status).toBe(JOB_STATUS.OPEN);
    expect(await activeJobsOf(employer._id)).toBe(0);
  });

  test('per-hour completion returns the counter to zero', async () => {
    const employer = await createEmployer({ activeJobs: 0 });
    const worker = await createWorker();
    const job = await createJob(employer._id, {
      jobType: 'per_hour', status: JOB_STATUS.ACCEPTED, worker: worker._id,
    });

    // accept is simulated by direct state; mark entry to active explicitly
    await Employer.updateOne({ _id: employer._id }, { $inc: { activeJobs: 1 } });
    expect(await activeJobsOf(employer._id)).toBe(1);

    await request(app).patch(`/api/jobs/${job._id}/confirm-booking`).set(authHeader(employer._id, 'employer'));
    await request(app).patch(`/api/jobs/${job._id}/on-the-way`).set(authHeader(worker._id, 'worker'));
    await request(app).patch(`/api/jobs/${job._id}/start-work`).set(authHeader(worker._id, 'worker'));
    await Job.updateOne({ _id: job._id }, { 'timeLog.startedAt': new Date(Date.now() - 0.5 * 3600 * 1000) });
    await request(app).patch(`/api/jobs/${job._id}/complete-work`).set(authHeader(worker._id, 'worker'));
    await request(app).patch(`/api/jobs/${job._id}/approve-pay`).set(authHeader(employer._id, 'employer')).send({ approvedHours: 0.5 });
    await request(app).patch(`/api/jobs/${job._id}/confirm-hourly-pay`).set(authHeader(worker._id, 'worker'));

    expect((await Job.findById(job._id)).status).toBe(JOB_STATUS.COMPLETED);
    expect(await activeJobsOf(employer._id)).toBe(0);
  });

  test('failed accept does not increment the counter', async () => {
    const employer = await createEmployer({ activeJobs: 0 });
    const worker = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.OPEN }); // not REQUEST_SENT
    const jobRequest = await require('../models/JobRequest').create({
      job: job._id, worker: worker._id, employer: employer._id,
    });

    const res = await request(app).patch(`/api/jobs/request/${jobRequest._id}/accept`).set(authHeader(worker._id, 'worker'));
    expect(res.status).toBe(400); // job not REQUEST_SENT
    expect(await activeJobsOf(employer._id)).toBe(0);
  });

  test('decrement is clamped at zero (never drifts negative)', async () => {
    const employer = await createEmployer({ activeJobs: 0 });
    await decrementActiveJobs(employer._id);
    await decrementActiveJobs(employer._id);
    expect(await activeJobsOf(employer._id)).toBe(0);
  });
});
