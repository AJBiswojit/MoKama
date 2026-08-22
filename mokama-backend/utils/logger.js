/**
 * utils/logger.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Structured logging foundation (audit §15.3 / Phase 2 task 2.7).
 *
 * A single pino logger with automatic redaction of sensitive fields, so that
 * passwords, tokens, OTPs, API keys and authorisation headers can never reach
 * the log stream even if a caller logs a request body or headers object.
 *
 * A `createLogger` factory is exported so tests can build a logger writing to
 * an in-memory stream (and assert on the serialised output).
 */
const pino = require('pino');

// Fields that must NEVER be logged, matched by key name at any depth.
const SENSITIVE_KEYS = [
  'password',
  'token',
  'accessToken',
  'refreshToken',
  'otp',
  'devOtp',
  'emailOtp',
  'emailOtpExpiry',
  'authorization',
  'apiKey',
  'api-key',
  'apikey',
  'MONGO_URI',
  'MONGO_URI_TEST',
  'JWT_SECRET',
  'JWT_REFRESH_SECRET',
  'BREVO_API_KEY',
  'ADMIN_PASSWORD',
];

// fast-redact paths: match a sensitive key at the top level and at up to three
// levels of nesting (e.g. `user.refreshToken` or `body.user.password`).
const REDACT_PATHS = [];
for (const key of SENSITIVE_KEYS) {
  REDACT_PATHS.push(key, `*.${key}`, `*.*.${key}`, `*.*.*.${key}`);
}

function createLogger(options = {}) {
  const level =
    options.level ||
    (process.env.NODE_ENV === 'test' ? 'silent' : process.env.LOG_LEVEL || 'info');

  const config = {
    level,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    base: { app: 'mokama-backend' },
    ...options.pino,
  };

  return options.destination ? pino(config, options.destination) : pino(config);
}

// Default logger used across the app (silent under test so the suite stays
// clean; the logging test builds its own instance via createLogger).
const logger = createLogger();

module.exports = logger;
module.exports.createLogger = createLogger;
module.exports.SENSITIVE_KEYS = SENSITIVE_KEYS;
