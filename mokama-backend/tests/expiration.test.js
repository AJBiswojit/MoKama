/**
 * Phase 2 task 2.1 — expireJobRequests state race.
 *
 * The expiration cron must only reopen a job that is STILL in REQUEST_SENT for
 * the very worker whose request expired. If the job has since been accepted,
 * cancelled, completed, or reassigned, it must be left untouched. The request
 * is claimed EXPIRED atomically, so a concurrent accept can never be clobbered
 * and the worker is never double-penalised.
 *
 * The lifecycle automation itself is NOT activated — these tests call the
 * exported handler directly (as Phase 1 already did for the payment cron).
 */
const request = require('supertest');
const { createTestApp } = require('./helpers/app');
const { createWorker, createEmployer, createJob, authHeader } = require('./helpers/fixtures');
const Job = require('../models/Job');
const JobRequest = require('../models/JobRequest');
const Worker = require('../models/Worker');
const { JOB_STATUS } = require('../models/Job');
const { expireJobRequests } = require('../cron/jobExpiry');

const app = createTestApp();

const expiredAt = () => new Date(Date.now() - 60 * 1000);

async function setupRequestedJob(overrides = {}) {
  const employer = await createEmployer();
  const worker = await createWorker();
  const job = await createJob(employer._id, {
    status: JOB_STATUS.REQUEST_SENT,
    worker: worker._id,
    ...overrides,
  });
  const jobRequest = await JobRequest.create({
    job: job._id, worker: worker._id, employer: employer._id,
    expiresAt: expiredAt(),
  });
  return { employer, worker, job, jobRequest };
}

describe('expireJobRequests (task 2.1)', () => {
  test('valid expired request → job reopens, request EXPIRED, worker penalised once', async () => {
    const { worker, job, jobRequest } = await setupRequestedJob();

    await expireJobRequests();

    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.OPEN);
    expect(dbJob.worker).toBeNull();

    const dbReq = await JobRequest.findById(jobRequest._id);
    expect(dbReq.status).toBe('EXPIRED');

    const dbWorker = await Worker.findById(worker._id);
    expect(dbWorker.honourScore).toBe(45); // 50 − 5 (NO_RESPONSE)
  });

  test('already ACCEPTED job is NOT reopened by an expired request', async () => {
    // Simulate the legacy race: request B is still PENDING while the job was
    // already accepted by worker A (or any accepted state).
    const employer = await createEmployer();
    const workerA = await createWorker();
    const workerB = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.ACCEPTED, worker: workerA._id });
    await JobRequest.create({
      job: job._id, worker: workerB._id, employer: employer._id, expiresAt: expiredAt(),
    });

    await expireJobRequests();

    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.ACCEPTED); // untouched
    expect(dbJob.worker.toString()).toBe(workerA._id.toString());
  });

  test('CANCELLED job is NOT reopened', async () => {
    const employer = await createEmployer();
    const worker = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.CANCELLED, worker: null });
    await JobRequest.create({
      job: job._id, worker: worker._id, employer: employer._id, expiresAt: expiredAt(),
    });

    await expireJobRequests();

    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.CANCELLED);
    expect(dbJob.worker).toBeNull();
  });

  test('COMPLETED job is NOT reopened', async () => {
    const employer = await createEmployer();
    const worker = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.COMPLETED, worker: worker._id });
    await JobRequest.create({
      job: job._id, worker: worker._id, employer: employer._id, expiresAt: expiredAt(),
    });

    await expireJobRequests();

    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.COMPLETED);
  });

  test('multiple executions do not double-penalise (idempotent)', async () => {
    const { worker, job, jobRequest } = await setupRequestedJob();

    await expireJobRequests();
    await expireJobRequests();
    await expireJobRequests();

    const dbWorker = await Worker.findById(worker._id);
    expect(dbWorker.honourScore).toBe(45); // penalised exactly once

    const dbReq = await JobRequest.findById(jobRequest._id);
    expect(dbReq.status).toBe('EXPIRED');

    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.OPEN);
  });

  test('already-EXPIRED request is left untouched (no re-penalty)', async () => {
    const { worker, job, jobRequest } = await setupRequestedJob();
    await JobRequest.findByIdAndUpdate(jobRequest._id, { status: 'EXPIRED' });

    await expireJobRequests();

    const dbWorker = await Worker.findById(worker._id);
    expect(dbWorker.honourScore).toBe(50); // never penalised (request already EXPIRED)
    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.REQUEST_SENT); // job untouched — no valid claim
  });

  test('multiple workers / request records stay consistent', async () => {
    // Legacy double-request state: job assigned to A, requests for A and B.
    const employer = await createEmployer();
    const workerA = await createWorker();
    const workerB = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.REQUEST_SENT, worker: workerA._id });
    await JobRequest.create({ job: job._id, worker: workerA._id, employer: employer._id, expiresAt: expiredAt() });
    await JobRequest.create({ job: job._id, worker: workerB._id, employer: employer._id, expiresAt: expiredAt() });

    await expireJobRequests();

    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.OPEN);   // reopened once (via A)
    expect(dbJob.worker).toBeNull();

    const requests = await JobRequest.find({ job: job._id }).sort({ worker: 1 });
    expect(requests.every(r => r.status === 'EXPIRED')).toBe(true);
  });

  test('concurrent accept vs expiration is always consistent (accept wins while unexpired)', async () => {
    const employer = await createEmployer();
    const worker = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.REQUEST_SENT, worker: worker._id });
    const jobRequest = await JobRequest.create({
      job: job._id, worker: worker._id, employer: employer._id,
      expiresAt: new Date(Date.now() + 5000),
    });

    const [acceptRes] = await Promise.all([
      request(app).patch(`/api/jobs/request/${jobRequest._id}/accept`).set(authHeader(worker._id, 'worker')),
      expireJobRequests(), // not yet expired → no-op
    ]);

    expect(acceptRes.status).toBe(200);
    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.ACCEPTED);
    const dbReq = await JobRequest.findById(jobRequest._id);
    expect(dbReq.status).toBe('ACCEPTED');
  });

  test('concurrent accept vs expiration is always consistent (expiration wins once expired)', async () => {
    const employer = await createEmployer();
    const worker = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.REQUEST_SENT, worker: worker._id });
    const jobRequest = await JobRequest.create({
      job: job._id, worker: worker._id, employer: employer._id,
      expiresAt: expiredAt(),
    });

    const [acceptRes] = await Promise.all([
      request(app).patch(`/api/jobs/request/${jobRequest._id}/accept`).set(authHeader(worker._id, 'worker')),
      expireJobRequests(),
    ]);

    expect(acceptRes.status).toBe(400); // accept refused — request expired
    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.OPEN);
    const dbReq = await JobRequest.findById(jobRequest._id);
    expect(dbReq.status).toBe('EXPIRED');
  });
});
