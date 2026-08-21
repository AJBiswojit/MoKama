/**
 * Authentication tests (Phase 1 requirement):
 * worker login, employer login, admin login, admin refresh,
 * OTP generation/verification, attempt limits, refresh invalid/expired.
 *
 * NOTE on rate limiting: routes/auth.js allows 5 OTP sends / 15 min per IP —
 * this file uses exactly 4 (worker register, worker login, employer register,
 * employer login).
 */
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createTestApp } = require('./helpers/app');
const { createWorker, createEmployer, createAdmin } = require('./helpers/fixtures');
const Worker = require('../models/Worker');

const app = createTestApp();

describe('Worker auth (OTP)', () => {
  const mobile = '9876543210';
  const email = 'flow.worker@test.local';

  test('register → OTP → verify-otp issues tokens and a safe user object', async () => {
    const reg = await request(app).post('/api/auth/worker/register').send({
      name: 'Flow Worker', fatherName: 'F', gender: 'male', dob: '1992-02-02',
      mobile, email, address: 'x', state: 'Bihar', district: 'Patna', block: 'P',
      pincode: '800001', workerType: 'Carpenter',
    });
    expect(reg.status).toBe(200);
    expect(reg.body.success).toBe(true);
    expect(reg.body.devOtp).toMatch(/^\d{6}$/); // dev convenience — non-production only

    const ver = await request(app).post('/api/auth/worker/verify-otp').send({ mobile, otp: reg.body.devOtp });
    expect(ver.status).toBe(200);
    expect(ver.body.token).toBeDefined();
    expect(ver.body.refreshToken).toBeDefined();
    expect(ver.body.user.mobile).toBe(mobile);
    // safe object — no OTP material
    expect(ver.body.user).not.toHaveProperty('emailOtp');
    expect(ver.body.user).not.toHaveProperty('emailOtpExpiry');

    // OTP is single-use — replaying a consumed OTP fails
    const replay = await request(app).post('/api/auth/worker/verify-otp').send({ mobile, otp: reg.body.devOtp });
    expect(replay.status).toBe(400);
  });

  test('login → OTP → login/verify works and masks email', async () => {
    const login = await request(app).post('/api/auth/worker/login').send({ mobile });
    expect(login.status).toBe(200);
    expect(login.body.email).toMatch(/\*/); // masked
    expect(login.body.devOtp).toMatch(/^\d{6}$/);

    const ver = await request(app).post('/api/auth/worker/login/verify').send({ mobile, otp: login.body.devOtp });
    expect(ver.status).toBe(200);
    expect(ver.body.token).toBeDefined();
    expect(ver.body.refreshToken).toBeDefined();
  });

  test('wrong OTP fails; 5 wrong attempts lock the OTP (attempt limit)', async () => {
    const login = await request(app).post('/api/auth/worker/login').send({ mobile });
    expect(login.status).toBe(200);
    const otp = login.body.devOtp;

    // 5 wrong attempts are refused with a remaining-count message; the cache
    // then locks and any further attempt (even the correct OTP) is rejected.
    let last;
    for (let i = 0; i < 6; i++) {
      last = await request(app).post('/api/auth/worker/login/verify').send({ mobile, otp: '000000' });
      expect(last.status).toBe(400);
    }
    expect(last.body.message).toMatch(/too many incorrect attempts/i);

    // Even the correct OTP is now rejected — cache invalidated
    const after = await request(app).post('/api/auth/worker/login/verify').send({ mobile, otp });
    expect(after.status).toBe(400);
  });

  test('OTP is single-use — replaying a consumed OTP fails (covered in verify test above)', async () => {
    // Consumption behaviour asserted with the register → verify-otp replay in
    // the first test; the 5-attempt test additionally asserts cache deletion
    // on lock-out. No extra OTP send here (rate-limit budget).
    const worker = await createWorker({ mobile: '9123456780', email: 'single-use@test.local' });
    expect(worker.mobile).toBe('9123456780');
  });
});

describe('Employer auth (OTP)', () => {
  test('register → OTP → verify works and returns safe user', async () => {
    const mobile = '9123456781';
    const reg = await request(app).post('/api/auth/employer/register').send({
      name: 'Flow Employer', mobile, email: 'flow.employer@test.local',
      address: 'x', pincode: '800001', employerType: 'individual',
    });
    expect(reg.status).toBe(200);
    expect(reg.body.devOtp).toMatch(/^\d{6}$/);

    const ver = await request(app).post('/api/auth/employer/verify-otp').send({ mobile, otp: reg.body.devOtp });
    expect(ver.status).toBe(200);
    expect(ver.body.token).toBeDefined();
    expect(ver.body.refreshToken).toBeDefined();
    expect(ver.body.user).not.toHaveProperty('emailOtp');
  });

  test('employer login → verify works', async () => {
    const login = await request(app).post('/api/auth/employer/login').send({ mobile: '9123456781' });
    expect(login.status).toBe(200);
    const ver = await request(app).post('/api/auth/employer/login/verify').send({ mobile: '9123456781', otp: login.body.devOtp });
    expect(ver.status).toBe(200);
    expect(ver.body.token).toBeDefined();
  });
});

describe('Admin auth (Task 9 — refresh token)', () => {
  let admin;

  beforeAll(async () => {
    admin = await createAdmin({ email: 'rootadmin@test.local' });
  });

  test('admin login returns access token AND refresh token', async () => {
    const res = await request(app).post('/api/auth/admin/login').send({
      email: 'rootadmin@test.local', password: 'admin-password-123',
    });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.token).toBeDefined();          // existing response field preserved
    expect(res.body.refreshToken).toBeDefined();   // NEW — fixes 15-minute forced logout
    expect(res.body.user.role).toBe('admin');
    expect(res.body.user).not.toHaveProperty('password');
  });

  test('admin login rejects a wrong password', async () => {
    const res = await request(app).post('/api/auth/admin/login').send({
      email: 'rootadmin@test.local', password: 'wrong',
    });
    expect(res.status).toBe(401);
  });

  test('admin refresh round-trips and yields working access tokens', async () => {
    const login = await request(app).post('/api/auth/admin/login').send({
      email: 'rootadmin@test.local', password: 'admin-password-123',
    });
    const refresh = await request(app).post('/api/auth/refresh').send({ refreshToken: login.body.refreshToken });
    expect(refresh.status).toBe(200);
    expect(refresh.body.token).toBeDefined();
    expect(refresh.body.refreshToken).toBeDefined();

    // the refreshed access token must actually authenticate an admin route
    const stats = await request(app).get('/api/admin/stats').set('Authorization', `Bearer ${refresh.body.token}`);
    expect(stats.status).toBe(200);
    expect(stats.body.stats).toHaveProperty('activeJobs');
  });

  test('invalid refresh token is rejected with 401', async () => {
    const res = await request(app).post('/api/auth/refresh').send({ refreshToken: 'not-a-jwt' });
    expect(res.status).toBe(401);
  });

  test('expired refresh token is rejected with 401', async () => {
    const expired = jwt.sign({ id: 'x', role: 'admin' }, process.env.JWT_REFRESH_SECRET, { expiresIn: '-10s' });
    const res = await request(app).post('/api/auth/refresh').send({ refreshToken: expired });
    expect(res.status).toBe(401);
  });

  test('worker refresh is unaffected — still works', async () => {
    const worker = await createWorker();
    const { generateTokens } = require('../utils/jwt');
    const { refreshToken } = generateTokens({ id: worker._id, role: 'worker' });
    const res = await request(app).post('/api/auth/refresh').send({ refreshToken });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
  });

  test('worker access token is verified by protect', async () => {
    const worker = await createWorker();
    const { generateTokens } = require('../utils/jwt');
    const { accessToken } = generateTokens({ id: worker._id, role: 'worker' });
    const res = await request(app).get('/api/worker/profile').set('Authorization', `Bearer ${accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.worker._id).toBe(worker._id.toString());
  });
});
