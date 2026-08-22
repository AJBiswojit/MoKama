/**
 * Phase 2 task 2.7 — structured logging foundation.
 *
 * Verifies pino is configured with redaction of sensitive fields (passwords,
 * tokens, OTPs, keys) and that the global error middleware logs unexpected
 * errors through the logger — without the sensitive values reaching the stream.
 */
const { Writable } = require('stream');
const { createLogger, SENSITIVE_KEYS } = require('../utils/logger');
const errorHandler = require('../middlewares/errorHandler');

// Collect raw pino output lines into an array.
function captureStream() {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _enc, cb) { chunks.push(chunk.toString()); cb(); },
  });
  return { stream, lines: () => chunks.join('').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) };
}

describe('structured logging', () => {
  test('redacts sensitive keys at any depth', () => {
    const { stream, lines } = captureStream();
    const logger = createLogger({ destination: stream, level: 'info' });

    logger.info({
      event: 'login attempt',
      password: 'super-secret',
      token: 'jwt-access-token',
      otp: '123456',
      user: { refreshToken: 'jwt-refresh-token' },
      safe: 'kept',
    });

    const [entry] = lines();
    expect(entry.password).toBe('[REDACTED]');
    expect(entry.token).toBe('[REDACTED]');
    expect(entry.otp).toBe('[REDACTED]');
    expect(entry.user.refreshToken).toBe('[REDACTED]');
    expect(entry.safe).toBe('kept');
  });

  test('sensitive key list includes the dangerous fields', () => {
    for (const key of ['password', 'token', 'refreshToken', 'otp', 'apiKey', 'authorization', 'JWT_SECRET', 'BREVO_API_KEY']) {
      expect(SENSITIVE_KEYS).toContain(key);
    }
  });

  test('error middleware logs unexpected errors via the logger', () => {
    const logger = require('../utils/logger');
    const spy = jest.spyOn(logger, 'error').mockImplementation(() => {});

    const err = new Error('boom');
    const res = { statusCode: null, body: null };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; return res; };

    errorHandler(err, { id: 'req-1' }, res, () => {});

    expect(spy).toHaveBeenCalledTimes(1);
    const logged = spy.mock.calls[0][0];
    expect(logged.err.message).toBe('boom');
    expect(logged.reqId).toBe('req-1');
    spy.mockRestore();
  });

  test('4xx errors are not logged as 5xx', () => {
    const logger = require('../utils/logger');
    const spy = jest.spyOn(logger, 'error').mockImplementation(() => {});

    const err = new Error('Not found'); err.statusCode = 404;
    const res = { statusCode: null, body: null };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; return res; };

    errorHandler(err, {}, res, () => {});
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
