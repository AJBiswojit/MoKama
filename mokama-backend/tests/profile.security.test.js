/**
 * Task 5 — OTP leakage: PUT /worker/profile and PUT /employer/profile must
 * never return emailOtp / emailOtpExpiry (the old .select('-otp -otpExpiry')
 * excluded fields that do not exist).
 */
const request = require('supertest');
const mongoose = require('mongoose');
const { createTestApp } = require('./helpers/app');
const { createWorker, createEmployer, createAdmin, authHeader } = require('./helpers/fixtures');
const Worker = require('../models/Worker');
const Employer = require('../models/Employer');

const app = createTestApp();

// Seed real OTP material so a leak would be observable
async function seedOtp(Model, id) {
  await Model.updateOne({ _id: id }, { emailOtp: '123456', emailOtpExpiry: new Date(Date.now() + 300000) });
}

describe('Worker profile endpoints', () => {
  test('PUT /worker/profile does not leak OTP fields', async () => {
    const worker = await createWorker();
    await seedOtp(Worker, worker._id);

    const res = await request(app).put('/api/worker/profile')
      .set(authHeader(worker._id, 'worker'))
      .send({ address: 'New Address 42', pincode: '800002' });
    expect(res.status).toBe(200);
    expect(res.body.worker.address).toBe('New Address 42'); // normal info still available
    expect(res.body.worker).not.toHaveProperty('emailOtp');
    expect(res.body.worker).not.toHaveProperty('emailOtpExpiry');
    expect(JSON.stringify(res.body)).not.toContain('emailOtp');
    expect(JSON.stringify(res.body)).not.toContain('123456');
  });

  test('GET /worker/profile does not leak OTP fields', async () => {
    const worker = await createWorker();
    await seedOtp(Worker, worker._id);
    const res = await request(app).get('/api/worker/profile').set(authHeader(worker._id, 'worker'));
    expect(res.status).toBe(200);
    expect(res.body.worker.name).toBeDefined();
    expect(JSON.stringify(res.body)).not.toContain('emailOtp');
  });

  test('PATCH /worker/availability does not leak OTP fields', async () => {
    const worker = await createWorker();
    await seedOtp(Worker, worker._id);
    const res = await request(app).patch('/api/worker/availability')
      .set(authHeader(worker._id, 'worker')).send({ availabilityStatus: false });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('emailOtp');
  });
});

describe('Employer profile endpoints', () => {
  test('PUT /employer/profile does not leak OTP fields', async () => {
    const employer = await createEmployer();
    await seedOtp(Employer, employer._id);

    const res = await request(app).put('/api/employer/profile')
      .set(authHeader(employer._id, 'employer'))
      .send({ address: 'New Address 43', pincode: '800003' });
    expect(res.status).toBe(200);
    expect(res.body.employer.address).toBe('New Address 43');
    expect(res.body.employer).not.toHaveProperty('emailOtp');
    expect(res.body.employer).not.toHaveProperty('emailOtpExpiry');
    expect(JSON.stringify(res.body)).not.toContain('emailOtp');
    expect(JSON.stringify(res.body)).not.toContain('123456');
  });

  test('GET /employer/profile does not leak OTP fields', async () => {
    const employer = await createEmployer();
    await seedOtp(Employer, employer._id);
    const res = await request(app).get('/api/employer/profile').set(authHeader(employer._id, 'employer'));
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('emailOtp');
  });
});

describe('Admin user listings never leak OTP fields (regression)', () => {
  test('GET /admin/workers and /admin/employers stay clean', async () => {
    const admin = await createAdmin();
    const worker = await createWorker();
    const employer = await createEmployer();
    await seedOtp(Worker, worker._id);
    await seedOtp(Employer, employer._id);

    const w = await request(app).get('/api/admin/workers').set(authHeader(admin._id, 'admin'));
    expect(w.status).toBe(200);
    expect(JSON.stringify(w.body)).not.toContain('emailOtp');

    const e = await request(app).get('/api/admin/employers').set(authHeader(admin._id, 'admin'));
    expect(e.status).toBe(200);
    expect(JSON.stringify(e.body)).not.toContain('emailOtp');
  });
});
