/**
 * Phase 2 task 2.4 — centralised job-ownership checks.
 *
 * loadJob + requireJobEmployer / requireJobWorker must:
 *   • allow the owner / assigned worker,
 *   • block a non-owner (403),
 *   • block the wrong role (403),
 *   • 404 on a missing job,
 *   • 401 when unauthenticated.
 */
const request = require('supertest');
const { createTestApp } = require('./helpers/app');
const { createWorker, createEmployer, createJob, authHeader } = require('./helpers/fixtures');
const mongoose = require('mongoose');
const { JOB_STATUS } = require('../models/Job');

const app = createTestApp();

describe('job ownership middleware', () => {
  test('owner employer can access their own job detail', async () => {
    const employer = await createEmployer();
    const job = await createJob(employer._id);
    const res = await request(app).get(`/api/jobs/${job._id}/detail`).set(authHeader(employer._id, 'employer'));
    expect(res.status).toBe(200);
    expect(res.body.job._id).toBe(job._id.toString());
  });

  test('a DIFFERENT employer is blocked (403 Not your job)', async () => {
    const owner = await createEmployer();
    const other = await createEmployer();
    const job = await createJob(owner._id);
    const res = await request(app).get(`/api/jobs/${job._id}/detail`).set(authHeader(other._id, 'employer'));
    expect(res.status).toBe(403);
    expect(res.body.message).toBe('Not your job');
  });

  test('wrong role (worker on employer endpoint) is blocked (403)', async () => {
    const employer = await createEmployer();
    const worker = await createWorker();
    const job = await createJob(employer._id);
    const res = await request(app).get(`/api/jobs/${job._id}/detail`).set(authHeader(worker._id, 'worker'));
    expect(res.status).toBe(403);
  });

  test('missing job → 404', async () => {
    const employer = await createEmployer();
    const id = new mongoose.Types.ObjectId().toString();
    const res = await request(app).get(`/api/jobs/${id}/detail`).set(authHeader(employer._id, 'employer'));
    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Job not found');
  });

  test('unauthenticated request → 401', async () => {
    const employer = await createEmployer();
    const job = await createJob(employer._id);
    const res = await request(app).get(`/api/jobs/${job._id}/detail`);
    expect(res.status).toBe(401);
  });

  test('assigned worker can access their own job (worker ownership)', async () => {
    const employer = await createEmployer();
    const worker = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.BOOKING_CONFIRMED, worker: worker._id });
    // markArrived requires BOOKING_CONFIRMED + worker ownership
    const res = await request(app).patch(`/api/jobs/${job._id}/arrived`).set(authHeader(worker._id, 'worker'));
    expect(res.status).toBe(200);
  });

  test('a DIFFERENT worker is blocked from a worker-owned job (403)', async () => {
    const employer = await createEmployer();
    const assigned = await createWorker();
    const intruder = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.BOOKING_CONFIRMED, worker: assigned._id });
    const res = await request(app).patch(`/api/jobs/${job._id}/arrived`).set(authHeader(intruder._id, 'worker'));
    expect(res.status).toBe(403);
    expect(res.body.message).toBe('Not your job');
  });

  test('employer cannot act on a worker-owned endpoint (403)', async () => {
    const employer = await createEmployer();
    const worker = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.BOOKING_CONFIRMED, worker: worker._id });
    const res = await request(app).patch(`/api/jobs/${job._id}/arrived`).set(authHeader(employer._id, 'employer'));
    expect(res.status).toBe(403);
  });
});
