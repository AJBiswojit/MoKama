/**
 * Phase 2 task 2.2 — global error-handling foundation.
 *
 * AppError, asyncHandler, the validate middleware and the global error
 * middleware. Verifies the standard envelope, status-code mapping, and that
 * unexpected errors never leak a stack trace.
 */
const request = require('supertest');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const errorHandler = require('../middlewares/errorHandler');
const validate = require('../middlewares/validate');
const { z } = require('zod');
const { createTestApp } = require('./helpers/app');

// Minimal fake res to exercise the middleware in isolation.
function mockRes() {
  const res = { statusCode: null, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

describe('AppError', () => {
  test('carries statusCode, message, code and isOperational', () => {
    const e = new AppError(404, 'Job not found');
    expect(e.statusCode).toBe(404);
    expect(e.message).toBe('Job not found');
    expect(e.isOperational).toBe(true);
    expect(e.code).toBeNull();
  });

  test('preserves an optional contract code', () => {
    const e = new AppError(403, 'Your account has been rejected', 'ACCOUNT_REJECTED');
    expect(e.code).toBe('ACCOUNT_REJECTED');
  });
});

describe('asyncHandler', () => {
  test('forwards thrown errors to next()', async () => {
    const handler = asyncHandler(async () => { throw new AppError(400, 'boom'); });
    const next = jest.fn();
    await handler({}, {}, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0].message).toBe('boom');
  });

  test('forwards rejected promises to next()', async () => {
    const handler = asyncHandler(async () => { throw new Error('db down'); });
    const next = jest.fn();
    await handler({}, {}, next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('global error middleware', () => {
  test('returns the standard { success:false, message } envelope', () => {
    const res = mockRes();
    errorHandler(new AppError(400, 'Bad request'), {}, res, () => {});
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ success: false, message: 'Bad request' });
  });

  test('includes the contract code when present', () => {
    const res = mockRes();
    errorHandler(new AppError(403, 'Rejected', 'ACCOUNT_REJECTED'), {}, res, () => {});
    expect(res.body.code).toBe('ACCOUNT_REJECTED');
  });

  test('maps Mongoose CastError → 400', () => {
    const err = new Error('Cast to ObjectId failed'); err.name = 'CastError';
    const res = mockRes();
    errorHandler(err, {}, res, () => {});
    expect(res.statusCode).toBe(400);
  });

  test('maps Mongoose ValidationError → 400', () => {
    const err = new Error('validation failed');
    err.name = 'ValidationError';
    err.errors = { wage: { message: 'wage is required' } };
    const res = mockRes();
    errorHandler(err, {}, res, () => {});
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toContain('wage is required');
  });

  test('maps duplicate key (E11000) → 409', () => {
    const err = new Error('duplicate'); err.name = 'MongoServerError'; err.code = 11000;
    const res = mockRes();
    errorHandler(err, {}, res, () => {});
    expect(res.statusCode).toBe(409);
  });

  test('maps JWT errors → 401', () => {
    const err = new Error('jwt expired'); err.name = 'TokenExpiredError';
    const res = mockRes();
    errorHandler(err, {}, res, () => {});
    expect(res.statusCode).toBe(401);
  });

  test('unexpected error → 500 and never leaks a stack trace', () => {
    const err = new Error('unexpected'); err.stack = 'at somefile.js:1:2';
    const res = mockRes();
    errorHandler(err, {}, res, () => {});
    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body).not.toHaveProperty('stack');
    expect(JSON.stringify(res.body)).not.toContain('somefile.js');
  });

  test('unexpected error message is masked in production', () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const err = new Error('secret internal detail');
      const res = mockRes();
      errorHandler(err, {}, res, () => {});
      expect(res.statusCode).toBe(500);
      expect(res.body.message).toBe('Internal server error');
      expect(JSON.stringify(res.body)).not.toContain('secret internal detail');
    } finally {
      process.env.NODE_ENV = prev;
    }
  });
});

describe('validate middleware', () => {
  const schema = z.object({ wage: z.coerce.number().positive() });

  test('rejects invalid payload with 400 AppError', () => {
    const mw = validate(schema);
    const next = jest.fn();
    mw({ body: { wage: -5 } }, {}, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0].statusCode).toBe(400);
  });

  test('replaces body with parsed data on success', () => {
    const mw = validate(schema);
    const req = { body: { wage: '500' } };
    const next = jest.fn();
    mw(req, {}, next);
    expect(next).toHaveBeenCalledWith();
    expect(req.body.wage).toBe(500);
  });
});

describe('error-handling through the real app', () => {
  test('unknown route → 404 envelope', async () => {
    const app = createTestApp();
    const res = await request(app).get('/api/definitely-not-a-route');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, message: 'Route not found' });
  });
});
