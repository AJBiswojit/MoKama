/**
 * Task 6 — WORKING/ACTIVE status queries replaced with the statuses the real
 * lifecycle produces (worker active-job widget, availability toggle, employer
 * active-job counter, admin active-job statistic).
 */
const request = require('supertest');
const { createTestApp } = require('./helpers/app');
const { createWorker, createEmployer, createAdmin, createJob, authHeader } = require('./helpers/fixtures');
const { JOB_STATUS } = require('../models/Job');

const app = createTestApp();

describe('Worker dashboard active-job widget (GET /worker/dashboard)', () => {
  test.each([
    JOB_STATUS.ACCEPTED,
    JOB_STATUS.BOOKING_CONFIRMED,
    JOB_STATUS.ARRIVED,
    JOB_STATUS.WORK_IN_PROGRESS, // the status the real flow sets (was: legacy WORKING)
    JOB_STATUS.WORK_DONE,
    JOB_STATUS.PAYMENT_PENDING,
  ])('shows the job when status = %s', async (status) => {
    const worker = await createWorker();
    await createJob((await createEmployer())._id, { status, worker: worker._id });
    const res = await request(app).get('/api/worker/dashboard').set(authHeader(worker._id, 'worker'));
    expect(res.status).toBe(200);
    expect(res.body.stats.activeJob).toBeTruthy();
    expect(res.body.stats.activeJob._id).toBeDefined();
  });

  test('no widget for COMPLETED/CANCELLED/OPEN jobs', async () => {
    const worker = await createWorker();
    const employer = await createEmployer();
    await createJob(employer._id, { status: JOB_STATUS.COMPLETED, worker: worker._id });
    await createJob(employer._id, { status: JOB_STATUS.CANCELLED, worker: worker._id });
    await createJob(employer._id, { status: JOB_STATUS.OPEN });
    const res = await request(app).get('/api/worker/dashboard').set(authHeader(worker._id, 'worker'));
    expect(res.status).toBe(200);
    expect(res.body.stats.activeJob).toBeNull();
  });
});

describe('Worker availability toggle (PATCH /worker/availability)', () => {
  test.each([
    JOB_STATUS.ACCEPTED,
    JOB_STATUS.BOOKING_CONFIRMED,
    JOB_STATUS.ARRIVED,
    JOB_STATUS.WORK_IN_PROGRESS,
    JOB_STATUS.PAYMENT_PENDING,
  ])('blocked while an active job exists (%s)', async (status) => {
    const worker = await createWorker();
    await createJob((await createEmployer())._id, { status, worker: worker._id });
    const res = await request(app).patch('/api/worker/availability')
      .set(authHeader(worker._id, 'worker')).send({ availabilityStatus: true });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/active job/i);
  });

  test('allowed once the job is completed', async () => {
    const worker = await createWorker();
    await createJob((await createEmployer())._id, { status: JOB_STATUS.COMPLETED, worker: worker._id });
    const res = await request(app).patch('/api/worker/availability')
      .set(authHeader(worker._id, 'worker')).send({ availabilityStatus: true });
    expect(res.status).toBe(200);
    expect(res.body.availabilityStatus).toBe(true);
  });
});

describe('Employer dashboard counters (GET /employer/dashboard)', () => {
  test('counts ACCEPTED and WORK_IN_PROGRESS as active; COMPLETED separately', async () => {
    const employer = await createEmployer();
    const worker = await createWorker();
    await createJob(employer._id, { status: JOB_STATUS.ACCEPTED, worker: worker._id });
    await createJob(employer._id, { status: JOB_STATUS.WORK_IN_PROGRESS, worker: worker._id });
    await createJob(employer._id, { status: JOB_STATUS.COMPLETED, worker: worker._id });
    await createJob(employer._id, { status: JOB_STATUS.OPEN });

    const res = await request(app).get('/api/employer/dashboard').set(authHeader(employer._id, 'employer'));
    expect(res.status).toBe(200);
    expect(res.body.stats.activeJobs).toBe(2);
    expect(res.body.stats.completedJobs).toBe(1);
    expect(res.body.stats.openJobs).toBe(1);
  });
});

// NOTE: the admin activeJobs statistic is verified precisely in
// tests/admin.stats.test.js, which runs against its own isolated database
// (the stats endpoint counts ALL jobs in the database).
