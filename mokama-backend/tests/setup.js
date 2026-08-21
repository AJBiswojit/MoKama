/**
 * Phase 1 minimum test setup.
 * Sets env vars BEFORE any backend module is required, then connects to a
 * test database:
 *  - If MONGO_TEST_URI is set (e.g. a locally started mongod), each test file
 *    gets its own isolated database on that server.
 *  - Otherwise falls back to mongodb-memory-server (standard path on machines
 *    where the mongod binary can be downloaded).
 *
 * No real services are touched: NODE_ENV=test keeps email sends on the dev
 * path (no Brevo calls) and keeps the jobExpiry cron schedules from starting
 * (the cron handlers are invoked directly by tests instead).
 */
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret';
process.env.FRONTEND_URL = 'http://localhost:5173';
process.env.EMAIL_USER = 'noreply@test.local';
process.env.BREVO_API_KEY = 'test-key';
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'test-admin-password';
process.env.JOB_REQUEST_EXPIRY_MINUTES = '10';

const mongoose = require('mongoose');

let mongod;           // mongodb-memory-server instance (fallback path only)
let dbName;           // per-test-file isolated database name

beforeAll(async () => {
  if (process.env.MONGO_TEST_URI) {
    dbName = 'mokama_test_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    await mongoose.connect(`${process.env.MONGO_TEST_URI}/${dbName}`);
  } else {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('mokama_test'));
  }
});

afterAll(async () => {
  // Pre-existing module-load seed timers (models/Category.js seedDefaults @3s,
  // controllers/adminController.js seedAdmin @5s — the audit's deferred P1
  // "setTimeout hacks") fire after a fast test file would otherwise have
  // disconnected. Letting them complete while still connected keeps their
  // post-suite rejections from polluting the next file's results.
  await new Promise(r => setTimeout(r, 5500));

  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase().catch(() => {});
  }
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});
