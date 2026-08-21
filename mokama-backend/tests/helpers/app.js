/**
 * Minimal Express app for Phase 1 tests.
 * Mounts the real routes/controllers/middlewares without server.js
 * (no real cron scheduling, no socket server — emitToUser no-ops for
 * offline users, which is the behaviour production already relies on).
 */
const express = require('express');

function createTestApp() {
  const app = express();
  app.use(express.json());

  app.use('/api/auth', require('../../routes/auth'));
  app.use('/api/worker', require('../../routes/worker'));
  app.use('/api/employer', require('../../routes/employer'));
  app.use('/api/jobs', require('../../routes/job'));
  app.use('/api/admin', require('../../routes/admin'));
  app.use('/api/disputes', require('../../routes/dispute'));

  // Last-resort error handler (mirrors the 500 envelope used by controllers)
  app.use((err, req, res, next) => {
    res.status(500).json({ success: false, message: err.message });
  });
  return app;
}

module.exports = { createTestApp };
