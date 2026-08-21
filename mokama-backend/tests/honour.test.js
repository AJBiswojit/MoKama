/**
 * Task 7 — Honour Score updates must be atomic:
 * concurrent events must all be represented; boundaries 0–100 enforced;
 * HonourLog stays auditable; unrelated behaviour unchanged.
 */
const Worker = require('../models/Worker');
const Employer = require('../models/Employer');
const HonourLog = require('../models/HonourLog');
const { updateHonourScore, HONOUR_EVENTS } = require('../utils/honour');
const { createWorker, createEmployer, createAdmin, authHeader } = require('./helpers/fixtures');
const request = require('supertest');
const { createTestApp } = require('./helpers/app');

const app = createTestApp();

const settleLogs = async (expected, timeoutMs = 3000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await new Promise(r => setTimeout(r, 25));
    if ((await HonourLog.countDocuments({})) >= expected) return;
  }
};

describe('updateHonourScore atomicity', () => {
  test('10 concurrent +5 events all apply (no lost updates) with clamping at 100', async () => {
    const worker = await createWorker({ honourScore: 50 });
    await Promise.all(
      Array.from({ length: 10 }, () => updateHonourScore(worker._id, 'worker', 'JOB_COMPLETED'))
    );
    const after = await Worker.findById(worker._id);
    expect(after.honourScore).toBe(100); // 50 + 50, clamped — and NOT 55/60 (lost updates)

    await settleLogs(10);
    expect(await HonourLog.countDocuments({ userId: worker._id })).toBe(10);
  });

  test('mixed concurrent events all apply — deterministic result', async () => {
    for (let round = 0; round < 5; round++) {
      const worker = await createWorker({ honourScore: 50 });
      await Promise.all([
        updateHonourScore(worker._id, 'worker', 'QUICK_RESPONSE'),   // +2
        updateHonourScore(worker._id, 'worker', 'NO_RESPONSE'),      // −5
        updateHonourScore(worker._id, 'worker', 'TIMELY_PAYMENT'),   // +3
      ]);
      const after = await Worker.findById(worker._id);
      expect(after.honourScore).toBe(50); // 50 +2 −5 +3 — every change represented
    }
  });

  test('concurrent penalties clamp at 0, never below', async () => {
    const worker = await createWorker({ honourScore: 5 });
    await Promise.all(
      Array.from({ length: 8 }, () => updateHonourScore(worker._id, 'worker', 'NO_RESPONSE')) // −40 total
    );
    expect((await Worker.findById(worker._id)).honourScore).toBe(0);
  });

  test('boundaries: +change at 98 clamps to 100; −change at 2 clamps to 0', async () => {
    const w1 = await createWorker({ honourScore: 98 });
    const r1 = await updateHonourScore(w1._id, 'worker', 'JOB_COMPLETED'); // +5
    expect(r1.newScore).toBe(100);

    const w2 = await createWorker({ honourScore: 2 });
    const r2 = await updateHonourScore(w2._id, 'worker', 'NO_RESPONSE'); // −5
    expect(r2.newScore).toBe(0);
  });

  test('employer scores use the same atomic path', async () => {
    const employer = await createEmployer({ honourScore: 80 });
    await Promise.all([
      updateHonourScore(employer._id, 'employer', 'TIMELY_PAYMENT'),     // +3
      updateHonourScore(employer._id, 'employer', 'PAYMENT_DELAYED'),    // −4
    ]);
    expect((await Employer.findById(employer._id)).honourScore).toBe(79);
  });

  test('unknown event is a no-op returning undefined (existing behaviour)', async () => {
    const worker = await createWorker({ honourScore: 50 });
    const result = await updateHonourScore(worker._id, 'worker', 'NOT_A_REAL_EVENT');
    expect(result).toBeUndefined();
    expect((await Worker.findById(worker._id)).honourScore).toBe(50);
  });

  test('admin penalize / increase endpoints keep working (regression)', async () => {
    const admin = await createAdmin();
    const worker = await createWorker({ honourScore: 50 });
    const employer = await createEmployer({ honourScore: 50 });

    const down = await request(app).post('/api/admin/penalize')
      .set(authHeader(admin._id, 'admin')).send({ userId: worker._id, userType: 'worker', amount: 10 });
    expect(down.status).toBe(200);
    expect(down.body.newScore).toBe(40);

    const up = await request(app).post('/api/admin/increase-honour')
      .set(authHeader(admin._id, 'admin')).send({ userId: employer._id, userType: 'employer', amount: 7 });
    expect(up.status).toBe(200);
    expect(up.body.newScore).toBe(57);
  });
});

afterAll(async () => {
  await new Promise(r => setTimeout(r, 150));
});
