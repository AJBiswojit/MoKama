/**
 * Minimal Express app for Phase 1 tests.
 * Mounts the real routes/controllers/middlewares without server.js
 * (no real cron scheduling, no socket server — emitToUser no-ops for
 * offline users, which is the behaviour production already relies on).
 */
const express = require('express');
const requestId = require('../../utils/requestId');
const errorHandler = require('../../middlewares/errorHandler');

function createTestApp() {
  const app = express();
  app.use(requestId);
  app.use(express.json());

  app.use('/api/auth', require('../../routes/auth'));
  app.use('/api/worker', require('../../routes/worker'));
  app.use('/api/employer', require('../../routes/employer'));
  app.use('/api/jobs', require('../../routes/job'));
  app.use('/api/admin', require('../../routes/admin'));
  app.use('/api/disputes', require('../../routes/dispute'));

  // Global error handler (asyncHandler → AppError → this middleware)
  app.use(errorHandler);
  return app;
}

module.exports = { createTestApp };
