/**
 * Task 6 — admin active-job statistic uses the real lifecycle statuses
 * (isolated in its own file/database because the stats endpoint counts
 * every job in the database, including the 60s in-memory cache).
 */
const request = require('supertest');
const { createTestApp } = require('./helpers/app');
const { createWorker, createEmployer, createAdmin, createJob, authHeader } = require('./helpers/fixtures');
const { JOB_STATUS } = require('../models/Job');

const app = createTestApp();

test('admin stats count active statuses correctly (previously undercounted via WORKING)', async () => {
  const admin = await createAdmin();
  const employer = await createEmployer();
  const worker = await createWorker();

  await createJob(employer._id, { status: JOB_STATUS.ACCEPTED, worker: worker._id });
  await createJob(employer._id, { status: JOB_STATUS.WORK_IN_PROGRESS, worker: worker._id });
  await createJob(employer._id, { status: JOB_STATUS.BOOKING_CONFIRMED, worker: worker._id });
  await createJob(employer._id, { status: JOB_STATUS.COMPLETED, worker: worker._id });
  await createJob(employer._id, { status: JOB_STATUS.CANCELLED, worker: worker._id });
  await createJob(employer._id, { status: JOB_STATUS.OPEN });

  const res = await request(app).get('/api/admin/stats').set(authHeader(admin._id, 'admin'));
  expect(res.status).toBe(200);
  expect(res.body.stats.activeJobs).toBe(3);   // ACCEPTED + WORK_IN_PROGRESS + BOOKING_CONFIRMED
  expect(res.body.stats.completedJobs).toBe(1);
  expect(res.body.stats.jobs).toBe(6);
});
