/**
 * Phase 2 task 2.3 — request-validation foundation.
 *
 * Zod validation at the route boundary: job creation, authentication payloads,
 * and payment/work inputs. Only clearly-invalid values are rejected; valid
 * payloads (including the existing regression flows) pass unchanged.
 */
const request = require('supertest');
const { createTestApp } = require('./helpers/app');
const { createEmployer, createWorker, createAdmin, authHeader } = require('./helpers/fixtures');

const app = createTestApp();

const validJob = () => ({
  title: 'Validation Job',
  workerTypeName: 'Carpenter',
  jobType: 'per_day',
  address: '5 Site St',
  district: 'Patna',
  pincode: '800001',
  startDate: new Date().toISOString(),
  numberOfDays: 1,
  workingDays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  wage: 500,
});

describe('job creation validation', () => {
  let employer;
  beforeAll(async () => { employer = await createEmployer(); });
  const post = (body) => request(app).post('/api/jobs/create')
    .set(authHeader(employer._id, 'employer')).send(body);

  test('valid job is created (201)', async () => {
    const res = await post(validJob());
    expect(res.status).toBe(201);
    expect(res.body.job.status).toBe('OPEN');
  });

  test.each([
    ['negative wage', { wage: -100 }],
    ['zero wage', { wage: 0 }],
    ['invalid job type', { jobType: 'per_week' }],
    ['invalid start date', { startDate: 'not-a-date' }],
    ['impossible report time', { reportTime: '25:99' }],
    ['malformed pincode', { pincode: '12' }],
    ['missing address', { address: '' }],
    ['invalid worker count (zero)', { workersNeeded: 0 }],
    ['invalid worker count (negative)', { workersNeeded: -3 }],
    ['huge numberOfDays', { numberOfDays: 9999 }],
  ])('rejects %s', async (_name, overrides) => {
    const res = await post({ ...validJob(), ...overrides });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('non-numeric wage is rejected', async () => {
    const res = await post({ ...validJob(), wage: 'abc' });
    expect(res.status).toBe(400);
  });

  test('valid hourly job with arrivalTime + estimatedHours is accepted', async () => {
    const res = await post({ ...validJob(), jobType: 'per_hour', arrivalTime: '09:00', estimatedHours: 4, wage: 120 });
    expect(res.status).toBe(201);
  });
});

describe('authentication payload validation', () => {
  test('worker register rejects an invalid mobile', async () => {
    const res = await request(app).post('/api/auth/worker/register').send({
      name: 'X', fatherName: 'F', gender: 'male', dob: '1990-01-01',
      mobile: '123', email: 'x@test.local', address: 'a', state: 's', district: 'd', block: 'b', pincode: '800001',
    });
    expect(res.status).toBe(400);
  });

  test('worker register rejects an invalid email', async () => {
    const res = await request(app).post('/api/auth/worker/register').send({
      name: 'X', fatherName: 'F', gender: 'male', dob: '1990-01-01',
      mobile: '9876543211', email: 'not-an-email', address: 'a', state: 's', district: 'd', block: 'b', pincode: '800001',
    });
    expect(res.status).toBe(400);
  });

  test('verify-otp rejects a malformed OTP', async () => {
    const res = await request(app).post('/api/auth/worker/verify-otp').send({ mobile: '9876543211', otp: '12' });
    expect(res.status).toBe(400);
  });

  test('admin login rejects an invalid email', async () => {
    const res = await request(app).post('/api/auth/admin/login').send({ email: 'bad', password: 'x' });
    expect(res.status).toBe(400);
  });

  test('admin login rejects a missing password', async () => {
    const res = await request(app).post('/api/auth/admin/login').send({ email: 'admin@test.local' });
    expect(res.status).toBe(400);
  });
});

describe('payment/work input validation', () => {
  test('day-complete rejects a non-numeric payAmount at the boundary', async () => {
    // Route-level validation fires before any job logic; a well-formed job is
    // needed only to prove the validator runs first — use a missing job so the
    // 400 comes from validation, not the controller's own wage check.
    const employer = await createEmployer();
    const res = await request(app).patch('/api/jobs/000000000000000000000000/day-complete')
      .set(authHeader(employer._id, 'employer')).send({ payAmount: 'abc' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/payAmount/i);
  });

  test('approve-pay rejects a negative approvedHours at the boundary', async () => {
    const employer = await createEmployer();
    const res = await request(app).patch('/api/jobs/000000000000000000000000/approve-pay')
      .set(authHeader(employer._id, 'employer')).send({ approvedHours: -1 });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/approvedHours/i);
  });
});
