/**
 * Regression requirement — the core flows must still work end-to-end after the
 * Phase 1 changes (worker flow, employer flow, admin flow). The lifecycle
 * automation stays inactive throughout (no cron ticks in tests).
 *
 * Uses exactly 2 OTP sends (worker register + employer register), well under
 * the 5/15min OTP rate limit.
 */
const request = require('supertest');
const { createTestApp } = require('./helpers/app');
const { createWorker, createAdmin, authHeader } = require('./helpers/fixtures');
const Worker = require('../models/Worker');
const Employer = require('../models/Employer');
const Job = require('../models/Job');
const { JOB_STATUS } = require('../models/Job');

const app = createTestApp();

describe('REGRESSION — Worker flow: register → OTP → login → profile → request → accept → job → payment', () => {
  let workerToken, workerId, adminId, employerId, jobId, requestId;
  const mobile = '9999888877';
  const email = 'regression.worker@test.local';

  test('register + OTP verification issue tokens (account pending approval)', async () => {
    const reg = await request(app).post('/api/auth/worker/register').send({
      name: 'Regression Worker', fatherName: 'F', gender: 'female', dob: '1993-03-03',
      mobile, email, address: '10 Test St', state: 'Bihar', district: 'Patna', block: 'Sampatchak',
      pincode: '800001', workerType: 'Carpenter', experience: 3,
    });
    expect(reg.status).toBe(200);

    const ver = await request(app).post('/api/auth/worker/verify-otp').send({ mobile, otp: reg.body.devOtp });
    expect(ver.status).toBe(200);
    expect(ver.body.token).toBeDefined();
    workerToken = ver.body.token;
    workerId = ver.body.user._id;
    expect(ver.body.accountStatus).toBe('pending');
  });

  test('admin approves the worker (existing admin functionality)', async () => {
    adminId = (await createAdmin())._id;
    const res = await request(app).patch(`/api/admin/users/worker/${workerId}/approve`)
      .set(authHeader(adminId, 'admin'));
    expect(res.status).toBe(200);
    expect(res.body.user.status).toBe('approved');

    // worker makes themselves available for search (fresh accounts are unavailable)
    const avail = await request(app).patch('/api/worker/availability')
      .set('Authorization', `Bearer ${workerToken}`).send({ availabilityStatus: true });
    expect(avail.status).toBe(200);
  });

  test('worker profile read/update works and stays OTP-free', async () => {
    const get = await request(app).get('/api/worker/profile').set('Authorization', `Bearer ${workerToken}`);
    expect(get.status).toBe(200);
    expect(get.body.worker.name).toBe('Regression Worker');

    const put = await request(app).put('/api/worker/profile').set('Authorization', `Bearer ${workerToken}`)
      .send({ address: '11 Updated St', experience: 4 });
    expect(put.status).toBe(200);
    expect(put.body.worker.address).toBe('11 Updated St');
    expect(JSON.stringify(put.body)).not.toContain('emailOtp');
  });

  test('employer creates a per-day job; worker appears in search', async () => {
    employerId = (await require('./helpers/fixtures').createEmployer({ activeJobs: 0 }))._id;
    const create = await request(app).post('/api/jobs/create').set(authHeader(employerId, 'employer')).send({
      title: 'Regression Carpentry Job', workerTypeName: 'Carpenter',
      jobType: 'per_day', address: '20 Site St', district: 'Patna', block: 'Sampatchak',
      pincode: '800001', startDate: new Date().toISOString(), numberOfDays: 1,
      workingDays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
      wage: 500,
    });
    expect(create.status).toBe(201);
    jobId = create.body.job._id;
    expect(create.body.job.status).toBe(JOB_STATUS.OPEN);

    const search = await request(app).get('/api/jobs/search-workers')
      .set(authHeader(employerId, 'employer')).query({ workerType: 'carp' });
    expect(search.status).toBe(200);
    expect(search.body.workers.some(w => w._id === workerId)).toBe(true);
  });

  test('employer sends request; worker sees and accepts it', async () => {
    const sent = await request(app).post('/api/jobs/send-request')
      .set(authHeader(employerId, 'employer')).send({ jobId, workerId });
    expect(sent.status).toBe(200);
    requestId = sent.body.jobRequest._id;

    const inbox = await request(app).get('/api/jobs/worker/requests').set('Authorization', `Bearer ${workerToken}`);
    expect(inbox.status).toBe(200);
    expect(inbox.body.requests.some(r => r._id === requestId)).toBe(true);

    const accept = await request(app).patch(`/api/jobs/request/${requestId}/accept`)
      .set('Authorization', `Bearer ${workerToken}`);
    expect(accept.status).toBe(200);
    expect(accept.body.job.status).toBe(JOB_STATUS.ACCEPTED);
  });

  test('booking → arrival → confirmation → day log → payment confirmation completes the job', async () => {
    const worker = { Authorization: `Bearer ${workerToken}` };
    const employer = authHeader(employerId, 'employer');

    expect((await request(app).patch(`/api/jobs/${jobId}/confirm-booking`).set(employer)).status).toBe(200);
    expect((await request(app).patch(`/api/jobs/${jobId}/arrived`).set(worker)).status).toBe(200);
    expect((await request(app).patch(`/api/jobs/${jobId}/confirm-arrival`).set(employer)).status).toBe(200);
    expect((await Job.findById(jobId)).status).toBe(JOB_STATUS.WORK_IN_PROGRESS);

    const day = await request(app).patch(`/api/jobs/${jobId}/day-complete`).set(employer);
    expect(day.status).toBe(200);
    expect(day.body.isFinalDay).toBe(true);
    expect((await Job.findById(jobId)).status).toBe(JOB_STATUS.WORK_DONE);

    const dayLogId = (await Job.findById(jobId)).workLog[0]._id;
    const confirm = await request(app).patch(`/api/jobs/${jobId}/day-pay/${dayLogId}/confirm`).set(worker);
    expect(confirm.status).toBe(200);

    const finalJob = await Job.findById(jobId);
    expect(finalJob.status).toBe(JOB_STATUS.COMPLETED);
    expect(finalJob.totalAmountPaid).toBe(500);
    expect(finalJob.paymentConfirmedByWorker).toBe(true);

    // counters + honour events
    const employerDoc = await Employer.findById(employerId);
    expect(employerDoc.completedJobs).toBe(1);
    const workerDoc = await Worker.findById(workerId);
    expect(workerDoc.honourScore).toBe(57); // 50 + 2 (QUICK_RESPONSE) + 5 (JOB_COMPLETED)
    const HonourLog = require('../models/HonourLog');
    await new Promise(r => setTimeout(r, 200));
    const logs = await HonourLog.find({ userId: workerId });
    const reasons = logs.map(l => l.reason);
    expect(reasons).toContain('Quick response to job request');
    expect(reasons).toContain('Job completed successfully');
  });
});

describe('REGRESSION — Employer flow: register → OTP → create job → request → accept → hourly job → payment', () => {
  let employerToken, employerId, workerId, jobId;

  test('register + verify employer', async () => {
    const reg = await request(app).post('/api/auth/employer/register').send({
      name: 'Regression Employer', mobile: '9888777666', email: 'regression.employer@test.local',
      address: '30 Test Ave', pincode: '800001', employerType: 'individual',
    });
    expect(reg.status).toBe(200);
    const ver = await request(app).post('/api/auth/employer/verify-otp')
      .send({ mobile: '9888777666', otp: reg.body.devOtp });
    expect(ver.status).toBe(200);
    employerToken = ver.body.token;
    employerId = ver.body.user._id;
  });

  test('full per-hour flow to completion', async () => {
    const adminId = (await createAdmin())._id;
    await request(app).patch(`/api/admin/users/employer/${employerId}/approve`).set(authHeader(adminId, 'admin'));

    const create = await request(app).post('/api/jobs/create').set('Authorization', `Bearer ${employerToken}`).send({
      title: 'Regression Hourly Job', workerTypeName: 'Electrician',
      jobType: 'per_hour', address: '40 Site St', pincode: '800001',
      startDate: new Date().toISOString(), arrivalTime: '09:00', estimatedHours: 4, wage: 120,
    });
    expect(create.status).toBe(201);
    jobId = create.body.job._id;

    workerId = (await createWorker({ workerTypeName: 'Electrician' }))._id;
    const sent = await request(app).post('/api/jobs/send-request')
      .set('Authorization', `Bearer ${employerToken}`).send({ jobId, workerId });
    expect(sent.status).toBe(200);

    const workerAuth = authHeader(workerId, 'worker');
    expect((await request(app).patch(`/api/jobs/request/${sent.body.jobRequest._id}/accept`).set(workerAuth)).status).toBe(200);
    expect((await request(app).patch(`/api/jobs/${jobId}/confirm-booking`).set('Authorization', `Bearer ${employerToken}`)).status).toBe(200);
    expect((await request(app).patch(`/api/jobs/${jobId}/on-the-way`).set(workerAuth)).status).toBe(200);
    expect((await request(app).patch(`/api/jobs/${jobId}/start-work`).set(workerAuth)).status).toBe(200);
    expect((await Job.findById(jobId)).status).toBe(JOB_STATUS.WORK_IN_PROGRESS);

    // work ~30 minutes
    await Job.updateOne({ _id: jobId }, { 'timeLog.startedAt': new Date(Date.now() - 0.5 * 3600 * 1000) });
    expect((await request(app).patch(`/api/jobs/${jobId}/complete-work`).set(workerAuth)).status).toBe(200);

    // default approval (frontend sends the clocked value — same semantics)
    const approve = await request(app).patch(`/api/jobs/${jobId}/approve-pay`)
      .set('Authorization', `Bearer ${employerToken}`).send({ approvedHours: 0.5 });
    expect(approve.status).toBe(200);
    expect(approve.body.job.timeLog.totalAmount).toBeCloseTo(60, 1);

    const confirm = await request(app).patch(`/api/jobs/${jobId}/confirm-hourly-pay`).set(workerAuth);
    expect(confirm.status).toBe(200);
    expect((await Job.findById(jobId)).status).toBe(JOB_STATUS.COMPLETED);
  });
});

describe('REGRESSION — Admin flow: login → refresh → dashboard → existing functionality', () => {
  test('login, refresh, stats, lists, honour-log all work', async () => {
    const admin = await createAdmin({ email: 'regression.admin@test.local' });
    const login = await request(app).post('/api/auth/admin/login')
      .send({ email: 'regression.admin@test.local', password: 'admin-password-123' });
    expect(login.status).toBe(200);

    const refresh = await request(app).post('/api/auth/refresh').send({ refreshToken: login.body.refreshToken });
    expect(refresh.status).toBe(200);
    const token = refresh.body.token;

    const stats = await request(app).get('/api/admin/stats').set('Authorization', `Bearer ${token}`);
    expect(stats.status).toBe(200);
    expect(stats.body.stats.jobs).toBeGreaterThanOrEqual(2);

    const jobs = await request(app).get('/api/admin/jobs').set('Authorization', `Bearer ${token}`);
    expect(jobs.status).toBe(200);
    expect(jobs.body.jobs.length).toBeGreaterThanOrEqual(2);

    const pending = await request(app).get('/api/admin/pending-users').set('Authorization', `Bearer ${token}`);
    expect(pending.status).toBe(200);

    const worker = await createWorker();
    const hlog = await request(app).get(`/api/admin/honour-log/worker/${worker._id}`).set('Authorization', `Bearer ${token}`);
    expect(hlog.status).toBe(200);

    const activity = await request(app).get('/api/admin/activity-log').set('Authorization', `Bearer ${token}`);
    expect(activity.status).toBe(200);
  });
});

afterAll(async () => {
  await new Promise(r => setTimeout(r, 150));
});
