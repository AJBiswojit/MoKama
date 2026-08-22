/**
 * Phase 2 task 2.6 — job-list projection + pagination.
 *
 * getEmployerJobs / getWorkerJobs return an array (compat) but now support an
 * opt-in `page`/`limit` and project out the never-rendered GPS/fraud fields
 * while keeping workLog/timeLog/timeline (which the dashboards render).
 */
const request = require('supertest');
const { createTestApp } = require('./helpers/app');
const { createWorker, createEmployer, createJob, authHeader } = require('./helpers/fixtures');

const app = createTestApp();

describe('job-list pagination + projection', () => {
  test('without limit, the full array is returned (backward compatible)', async () => {
    const employer = await createEmployer();
    await Promise.all(Array.from({ length: 3 }, () => createJob(employer._id)));

    const res = await request(app).get('/api/jobs/employer').set(authHeader(employer._id, 'employer'));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.jobs)).toBe(true);
    expect(res.body.jobs).toHaveLength(3);
    expect(res.body).not.toHaveProperty('total'); // legacy shape — no pagination keys
  });

  test('first page returns `limit` items plus total/pages', async () => {
    const employer = await createEmployer();
    await Promise.all(Array.from({ length: 12 }, () => createJob(employer._id)));

    const res = await request(app).get('/api/jobs/employer?page=1&limit=5').set(authHeader(employer._id, 'employer'));
    expect(res.status).toBe(200);
    expect(res.body.jobs).toHaveLength(5);
    expect(res.body.total).toBe(12);
    expect(res.body.page).toBe(1);
    expect(res.body.pages).toBe(3);
  });

  test('subsequent page returns the correct slice', async () => {
    const employer = await createEmployer();
    await Promise.all(Array.from({ length: 12 }, () => createJob(employer._id)));

    const res = await request(app).get('/api/jobs/employer?page=3&limit=5').set(authHeader(employer._id, 'employer'));
    expect(res.status).toBe(200);
    expect(res.body.jobs).toHaveLength(2);
    expect(res.body.page).toBe(3);
  });

  test('empty results → empty array with total 0', async () => {
    const employer = await createEmployer(); // no jobs
    const res = await request(app).get('/api/jobs/employer?page=1&limit=5').set(authHeader(employer._id, 'employer'));
    expect(res.status).toBe(200);
    expect(res.body.jobs).toEqual([]);
    expect(res.body.total).toBe(0);
    expect(res.body.pages).toBe(0);
  });

  test('worker jobs endpoint also paginates', async () => {
    const worker = await createWorker();
    const employer = await createEmployer();
    await Promise.all(Array.from({ length: 7 }, (_, i) =>
      createJob(employer._id, { worker: worker._id, status: 'COMPLETED' })));

    const res = await request(app).get('/api/jobs/worker?page=1&limit=3').set(authHeader(worker._id, 'worker'));
    expect(res.status).toBe(200);
    expect(res.body.jobs).toHaveLength(3);
    expect(res.body.total).toBe(7);
  });

  test('projection removes dead GPS/fraud fields but keeps rendered arrays', async () => {
    const employer = await createEmployer();
    const job = await createJob(employer._id, {
      jobSiteLat: 25.6, jobSiteLng: 85.1, geofenceRadiusMeters: 999,
      fraudFlag: true, fraudNote: 'nope', attendanceStatus: 'SUSPICIOUS',
      workLog: [{ date: new Date(), payAmount: 500, dayStatus: 'paid' }],
      timeline: [{ event: 'job_created', actor: 'employer', ts: new Date() }],
    });

    const res = await request(app).get('/api/jobs/employer').set(authHeader(employer._id, 'employer'));
    const listed = res.body.jobs.find(j => j._id === job._id.toString());

    expect(listed).toBeDefined();
    // dead GPS/fraud proof removed
    expect(listed).not.toHaveProperty('jobSiteLat');
    expect(listed).not.toHaveProperty('jobSiteLng');
    expect(listed).not.toHaveProperty('geofenceRadiusMeters');
    expect(listed).not.toHaveProperty('fraudFlag');
    expect(listed).not.toHaveProperty('fraudNote');
    // fields the UI actually renders are preserved
    expect(listed.workLog).toHaveLength(1);
    expect(listed.timeline).toHaveLength(1);
    expect(listed.attendanceStatus).toBe('SUSPICIOUS'); // read by WorkerDashboard
  });
});
