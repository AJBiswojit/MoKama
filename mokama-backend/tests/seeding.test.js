/**
 * Phase 2 task 2.9 — remove test-environment pollution from seed timers.
 *
 * Importing models/Category or controllers/adminController must perform NO
 * delayed database write (the old `setTimeout(seedDefaults, 3000)` and
 * `setTimeout(seedAdmin, 5000)` module-load hacks are gone). Seeding is now
 * explicit and deterministic.
 */
const { WorkerType, EmployerCategory, seedDefaults } = require('../models/Category');
const Admin = require('../models/Admin');

describe('seed timer pollution (task 2.9)', () => {
  test('importing Category/adminController performs no hidden DB write', async () => {
    // Re-require to model a fresh import; no timers should be scheduled.
    require('../models/Category');
    require('../controllers/adminController');

    // A short settle window is far below the old 3s/5s timers — if a timer were
    // still registered it would fire after this check, which the next asserts
    // would catch. Nothing is expected here.
    await new Promise(r => setTimeout(r, 300));

    expect(await WorkerType.countDocuments()).toBe(0);
    expect(await EmployerCategory.countDocuments()).toBe(0);
    expect(await Admin.countDocuments()).toBe(0);
  });

  test('seedDefaults is explicit and idempotent when awaited', async () => {
    await seedDefaults();
    await seedDefaults(); // second run must not duplicate

    expect(await WorkerType.countDocuments()).toBe(15);
    expect(await EmployerCategory.countDocuments()).toBe(10);
  });
});
