/**
 * Task 8 — user-controlled search input must be escaped before regex
 * construction (searchWorkers workerType + admin user search).
 */
const request = require('supertest');
const { createTestApp } = require('./helpers/app');
const { createWorker, createEmployer, createAdmin, authHeader } = require('./helpers/fixtures');

const app = createTestApp();

describe('GET /jobs/search-workers — regex metacharacter input', () => {
  beforeAll(async () => {
    const employer = await createEmployer();
    global.__searchEmployerId = employer._id;
    await createWorker({ workerTypeName: 'Carpenter' });
    await createWorker({ workerTypeName: 'Paint Er' });
    await createWorker({ workerTypeName: 'Electrician', pincode: '800001' });
  });

  const search = (workerType) =>
    request(app).get('/api/jobs/search-workers')
      .set(authHeader(global.__searchEmployerId, 'employer'))
      .query({ workerType });

  test('normal search still works (case-insensitive substring)', async () => {
    const res = await search('carp');
    expect(res.status).toBe(200);
    expect(res.body.total).toBeGreaterThanOrEqual(1);
    expect(res.body.workers[0].workerTypeName).toBe('Carpenter');
  });

  test('spaces work', async () => {
    const res = await search('paint er');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
  });

  test('regex metacharacters are treated literally, never executed', async () => {
    for (const evil of ['(a+)+$', '.*', '^Carpenter$', 'Carpen.er', 'Carp|Paint', 'a{2,}', '[Carp]']) {
      const res = await search(evil);
      expect(res.status).toBe(200); // no 500, no hang
      expect(res.body.total).toBe(0); // literal text matches nothing
      expect(Array.isArray(res.body.workers)).toBe(true);
    }
  });

  test('repeated special characters are safe', async () => {
    const res = await search('(((((((((((((((((((((((a)))))))))))))))))))))))');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
  });

  test('empty input returns all available workers', async () => {
    const res = await request(app).get('/api/jobs/search-workers')
      .set(authHeader(global.__searchEmployerId, 'employer'));
    expect(res.status).toBe(200);
    expect(res.body.total).toBeGreaterThanOrEqual(3);
  });

  test('long input is safe', async () => {
    const res = await search('a.*+'.repeat(200));
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
  });
});

describe('Admin search — regex metacharacter input', () => {
  beforeAll(async () => {
    const admin = await createAdmin();
    global.__searchAdminId = admin._id;
    await createWorker({ name: 'Regex Testworker', mobile: '9000000001' });
  });

  const adminSearch = (q) =>
    request(app).get('/api/admin/workers').set(authHeader(global.__searchAdminId, 'admin')).query({ search: q });

  test('normal search still works', async () => {
    const res = await adminSearch('Regex Test');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
  });

  test('metacharacters are literal — no unintended matches, no errors', async () => {
    for (const evil of ['(a+)+$', '.*', 'Regex.Testworker', '[R]egex']) {
      const res = await adminSearch(evil);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(0);
    }
  });

  test('employer search equally safe', async () => {
    await createEmployer({ name: 'Meta Employer' });
    const res = await request(app).get('/api/admin/employers')
      .set(authHeader(global.__searchAdminId, 'admin')).query({ search: '(a+)+$' });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
  });
});
