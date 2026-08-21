/**
 * Task 1 — double-booking race: atomic findOneAndUpdate in sendJobRequest +
 *          acceptJob; concurrent scenarios.
 * Task 2 — cancel → accept resurrection: a cancelled job can never be accepted.
 */
const request = require('supertest');
const { createTestApp } = require('./helpers/app');
const { createWorker, createEmployer, createJob, authHeader } = require('./helpers/fixtures');
const Job = require('../models/Job');
const JobRequest = require('../models/JobRequest');
const { JOB_STATUS } = require('../models/Job');

const app = createTestApp();

const setup = async () => {
  const employer = await createEmployer();
  const worker = await createWorker();
  const job = await createJob(employer._id);
  return { employer, worker, job };
};

describe('sendJobRequest (Task 1)', () => {
  test('valid request still works: OPEN → REQUEST_SENT, request PENDING', async () => {
    const { employer, worker, job } = await setup();
    const res = await request(app).post('/api/jobs/send-request')
      .set(authHeader(employer._id, 'employer')).send({ jobId: job._id, workerId: worker._id });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.jobRequest.status).toBe('PENDING');

    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.REQUEST_SENT);
    expect(dbJob.worker.toString()).toBe(worker._id.toString());

    const dbReq = await JobRequest.findById(res.body.jobRequest._id);
    expect(dbReq.status).toBe('PENDING');
  });

  test('duplicate request to the same worker is rejected', async () => {
    const { employer, worker, job } = await setup();
    await request(app).post('/api/jobs/send-request')
      .set(authHeader(employer._id, 'employer')).send({ jobId: job._id, workerId: worker._id });
    const dup = await request(app).post('/api/jobs/send-request')
      .set(authHeader(employer._id, 'employer')).send({ jobId: job._id, workerId: worker._id });
    expect(dup.status).toBe(400);
    // After a successful request the job is REQUEST_SENT, so the pre-existing
    // OPEN-status check fires first; a second request must never succeed.
    expect(dup.body.message).toMatch(/not open|already pending/i);

    // exactly one request exists
    const requests = await JobRequest.find({ job: job._id });
    expect(requests).toHaveLength(1);
  });

  test('request against a non-OPEN job is rejected (existing error)', async () => {
    const { employer, worker, job } = await setup();
    await Job.findByIdAndUpdate(job._id, { status: JOB_STATUS.ACCEPTED, worker: worker._id });
    const res = await request(app).post('/api/jobs/send-request')
      .set(authHeader(employer._id, 'employer')).send({ jobId: job._id, workerId: worker._id });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/not open/i);
  });

  test('RACE: two concurrent send-requests for the same job — exactly one wins', async () => {
    const employer = await createEmployer();
    const w1 = await createWorker();
    const w2 = await createWorker();
    const job = await createJob(employer._id);

    const [r1, r2] = await Promise.all([
      request(app).post('/api/jobs/send-request').set(authHeader(employer._id, 'employer')).send({ jobId: job._id, workerId: w1._id }),
      request(app).post('/api/jobs/send-request').set(authHeader(employer._id, 'employer')).send({ jobId: job._id, workerId: w2._id }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 400]); // exactly one success

    const dbJob = await Job.findById(job._id);
    const winner = r1.status === 200 ? w1 : w2;
    expect(dbJob.status).toBe(JOB_STATUS.REQUEST_SENT);
    expect(dbJob.worker.toString()).toBe(winner._id.toString()); // one transition not overwritten

    // exactly ONE pending request exists — the loser left no orphan
    const pending = await JobRequest.find({ job: job._id, status: 'PENDING' });
    expect(pending).toHaveLength(1);
    expect(pending[0].worker.toString()).toBe(winner._id.toString());
  });

  test('RACE (repeat): 5 concurrent send-requests — still exactly one request per job', async () => {
    const employer = await createEmployer();
    const workers = await Promise.all([createWorker(), createWorker(), createWorker(), createWorker(), createWorker()]);
    const job = await createJob(employer._id);

    const results = await Promise.all(workers.map(w =>
      request(app).post('/api/jobs/send-request').set(authHeader(employer._id, 'employer')).send({ jobId: job._id, workerId: w._id })
    ));
    const ok = results.filter(r => r.status === 200);
    expect(ok).toHaveLength(1);
    const pending = await JobRequest.find({ job: job._id, status: 'PENDING' });
    expect(pending).toHaveLength(1);
  });
});

describe('acceptJob (Tasks 1 + 2)', () => {
  async function requestFor(employer, worker, job) {
    const res = await request(app).post('/api/jobs/send-request')
      .set(authHeader(employer._id, 'employer')).send({ jobId: job._id, workerId: worker._id });
    return res.body.jobRequest;
  }

  test('normal accept works: REQUEST_SENT → ACCEPTED, request ACCEPTED, honour +2', async () => {
    const { employer, worker, job } = await setup();
    const jobRequest = await requestFor(employer, worker, job);

    const res = await request(app).patch(`/api/jobs/request/${jobRequest._id}/accept`)
      .set(authHeader(worker._id, 'worker'));
    expect(res.status).toBe(200);
    expect(res.body.job.status).toBe(JOB_STATUS.ACCEPTED);
    expect(res.body.job.worker.toString()).toBe(worker._id.toString());

    const dbReq = await JobRequest.findById(jobRequest._id);
    expect(dbReq.status).toBe('ACCEPTED'); // JobRequest consistent with Job

    const dbWorker = await require('../models/Worker').findById(worker._id);
    expect(dbWorker.honourScore).toBe(52); // QUICK_RESPONSE +2
  });

  test('expired request cannot be accepted', async () => {
    const { employer, worker, job } = await setup();
    const jobRequest = await requestFor(employer, worker, job);
    await JobRequest.findByIdAndUpdate(jobRequest._id, { expiresAt: new Date(Date.now() - 1000) });
    const res = await request(app).patch(`/api/jobs/request/${jobRequest._id}/accept`).set(authHeader(worker._id, 'worker'));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/expired/i);
  });

  test('already-processed request cannot be accepted again', async () => {
    const { employer, worker, job } = await setup();
    const jobRequest = await requestFor(employer, worker, job);
    await request(app).patch(`/api/jobs/request/${jobRequest._id}/accept`).set(authHeader(worker._id, 'worker'));
    const again = await request(app).patch(`/api/jobs/request/${jobRequest._id}/accept`).set(authHeader(worker._id, 'worker'));
    expect(again.status).toBe(400);
    expect(again.body.message).toMatch(/already processed/i);
  });

  test('RACE (legacy double-booking): two workers holding PENDING requests — exactly one accept wins', async () => {
    // Simulate the pre-fix legacy state where two requests slipped through:
    const employer = await createEmployer();
    const w1 = await createWorker();
    const w2 = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.REQUEST_SENT, worker: w1._id });
    const req1 = await JobRequest.create({ job: job._id, worker: w1._id, employer: employer._id });
    const req2 = await JobRequest.create({ job: job._id, worker: w2._id, employer: employer._id });

    const [a1, a2] = await Promise.all([
      request(app).patch(`/api/jobs/request/${req1._id}/accept`).set(authHeader(w1._id, 'worker')),
      request(app).patch(`/api/jobs/request/${req2._id}/accept`).set(authHeader(w2._id, 'worker')),
    ]);

    const statuses = [a1.status, a2.status].sort();
    expect(statuses).toEqual([200, 400]); // exactly one acceptance

    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.ACCEPTED);
    expect(dbJob.worker.toString()).toBe(w1._id.toString()); // never overwritten by worker 2

    const [d1, d2] = await Promise.all([JobRequest.findById(req1._id), JobRequest.findById(req2._id)]);
    expect(d1.status).toBe('ACCEPTED');
    expect(d2.status).toBe('PENDING'); // loser's request untouched, still consistent
  });
});

describe('cancel → accept resurrection (Task 2)', () => {
  test('cancel of an OPEN job works and keeps it CANCELLED', async () => {
    const { employer, job } = await setup();
    const res = await request(app).patch(`/api/jobs/${job._id}/cancel`).set(authHeader(employer._id, 'employer'));
    expect(res.status).toBe(200);
    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.CANCELLED);
  });

  test('cancelling a REQUEST_SENT job expires the pending request and notifies — then acceptance fails', async () => {
    const { employer, worker, job } = await setup();
    const sent = await request(app).post('/api/jobs/send-request')
      .set(authHeader(employer._id, 'employer')).send({ jobId: job._id, workerId: worker._id });
    expect(sent.status).toBe(200);

    const cancel = await request(app).patch(`/api/jobs/${job._id}/cancel`).set(authHeader(employer._id, 'employer'));
    expect(cancel.status).toBe(200);

    // pending request was expired (previously never happened — audit §4.30)
    const requests = await JobRequest.find({ job: job._id, status: 'PENDING' });
    expect(requests).toHaveLength(0);
    const dbReq = await JobRequest.findById(sent.body.jobRequest._id);
    expect(dbReq.status).toBe('EXPIRED');

    // worker tries to accept the old request → must fail
    const accept = await request(app).patch(`/api/jobs/request/${dbReq._id}/accept`).set(authHeader(worker._id, 'worker'));
    expect(accept.status).toBe(400);

    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.CANCELLED); // never resurrected
  });

  test('accept is blocked by the job-status guard even if a PENDING request survives', async () => {
    // Belt-and-braces: legacy data may still hold PENDING requests against
    // cancelled jobs. The atomic job condition must refuse to resurrect.
    const employer = await createEmployer();
    const worker = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.CANCELLED });
    const jobRequest = await JobRequest.create({ job: job._id, worker: worker._id, employer: employer._id });

    const res = await request(app).patch(`/api/jobs/request/${jobRequest._id}/accept`).set(authHeader(worker._id, 'worker'));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/cancelled/i);

    const dbJob = await Job.findById(job._id);
    expect(dbJob.status).toBe(JOB_STATUS.CANCELLED);
    expect(dbJob.worker).toBeNull();
  });

  test('normal OPEN → request → accept still works after a cancel/reject cycle on another job', async () => {
    const { employer, worker, job } = await setup();
    // reject path first
    const sent = await request(app).post('/api/jobs/send-request')
      .set(authHeader(employer._id, 'employer')).send({ jobId: job._id, workerId: worker._id });
    await request(app).patch(`/api/jobs/request/${sent.body.jobRequest._id}/reject`).set(authHeader(worker._id, 'worker'));
    const afterReject = await Job.findById(job._id);
    expect(afterReject.status).toBe(JOB_STATUS.OPEN); // rejectJob behaviour unchanged

    // employer can send a new request and the worker can accept it
    const sent2 = await request(app).post('/api/jobs/send-request')
      .set(authHeader(employer._id, 'employer')).send({ jobId: job._id, workerId: worker._id });
    expect(sent2.status).toBe(200);
    const accept = await request(app).patch(`/api/jobs/request/${sent2.body.jobRequest._id}/accept`).set(authHeader(worker._id, 'worker'));
    expect(accept.status).toBe(200);
    expect(accept.body.job.status).toBe(JOB_STATUS.ACCEPTED);
  });

  test('cancel cannot overwrite a newer transition (concurrent accept vs cancel)', async () => {
    const employer = await createEmployer();
    const worker = await createWorker();
    const job = await createJob(employer._id, { status: JOB_STATUS.REQUEST_SENT, worker: worker._id });
    const jobRequest = await JobRequest.create({ job: job._id, worker: worker._id, employer: employer._id });

    const [accept, cancel] = await Promise.all([
      request(app).patch(`/api/jobs/request/${jobRequest._id}/accept`).set(authHeader(worker._id, 'worker')),
      request(app).patch(`/api/jobs/${job._id}/cancel`).set(authHeader(employer._id, 'employer')),
    ]);

    const dbJob = await Job.findById(job._id);
    // Whichever won, the result must be a CONSISTENT single transition:
    if (accept.status === 200) {
      expect(cancel.status).toBe(400); // cancel must not overwrite the acceptance
      expect(dbJob.status).toBe(JOB_STATUS.ACCEPTED);
    } else {
      expect(accept.status).toBe(400);
      expect(dbJob.status).toBe(JOB_STATUS.CANCELLED);
    }
  });
});
