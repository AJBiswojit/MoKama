# MoKama — Complete Technical & Feature Audit

**Audit date:** 2026-08-21
**Repository:** `AJBiswojit/mokama`
**Branch audited:** `arena/01a02599-mokama` (from `main` @ `d101ffc`)
**Scope:** Entire monorepo — `mokama-backend`, `mokama-frontend`, root config, CI.
**Codebase size:** ~15,200 lines across 90 source files (excl. lockfiles/node_modules).
**Nature of this document:** AUDIT ONLY. **No project files were modified, deleted, renamed or refactored.** This report is the only file added.

---

## 1. Executive Summary

MoKama is a two-sided daily-wage employment marketplace (Worker ↔ Employer, with Admin oversight) built as a MERN monorepo: Express + Mongoose + Socket.IO backend, React 18 + Vite + Tailwind frontend, deployed to Render/Railway (backend) and Vercel (frontend).

**The good news:** the core happy path is real and traceable end-to-end. Registration → email OTP → admin approval → job creation → worker search → job request → accept → booking confirm → arrival → day/hour logging → payment confirm → completion is fully wired frontend→API→controller→MongoDB→socket→frontend. The security baseline is better than typical for this maturity level (helmet, CORS allowlist, mongo-sanitize, rate limiting, short-lived JWTs with refresh rotation, bcrypt for admin, OTP attempt-capping).

**The bad news:** the project contains a large, sophisticated, **almost entirely non-functional second lifecycle system** layered on top of the working one. Roughly 900 lines of well-written automation code (`cron/jobLifecycle.js`, `utils/actionOwnership.js`, `utils/penaltyEngine.js`, `utils/lifecyclePolicies.js`) is either never invoked, or invoked against schema fields that do not exist. Three of the most visible "trust" features of the product — **automatic job lifecycle progression, progressive penalties, and dispute-based account restrictions** — are advertised in the UI but do not work.

### The five findings that matter most

| # | Finding | Severity | Evidence |
|---|---|---|---|
| 1 | **The entire lifecycle cron is never started.** `server.js:41` requires `./cron/jobExpiry` only. `startLifecycleCron()` in `cron/jobLifecycle.js:394` has zero callers anywhere in the repo. | 🔴 Critical | `grep startLifecycleCron` → only definition + export |
| 2 | **`setPendingAction()` is never called by `jobController.js`.** Only `disputeController.js:167` calls it. So `job.nextActionAt` is always `null` for normal jobs — even if the cron were started, `fetchDueJobs()` would return nothing. | 🔴 Critical | `grep setPendingAction` → 2 hits, both in disputeController |
| 3 | **`job.paymentVerification` does not exist in the schema.** The field is called `timeLog` (`models/Job.js:200`). The cron and dispute controller write to `job.paymentVerification.*` in 12 places → guaranteed `TypeError: Cannot set properties of undefined` at runtime. | 🔴 Critical | `models/Job.js` has no `paymentVerification` path |
| 4 | **`restrictions` does not exist on the Worker/Employer schemas.** `disputeController.applyDisputeRestrictions()` writes `restrictions.*` via `$set`; Mongoose strict mode silently drops them. Restrictions are never persisted, never enforced, and the UI banner never fires. | 🔴 Critical | `grep -c restrictions models/Worker.js` → 0 |
| 5 | **`routes/restrictions.js` is never registered AND has a broken require path** (`../middlewares/checkRestrictions` vs actual file `checkRestriction.js`). The frontend `RestrictionBanner.jsx` calls `GET /api/restrictions/status` → always 404. | 🟠 High | `server.js` has no `app.use('/api/restrictions', …)` |

### One-line answers to your four questions

- **"What does MoKama have right now?"** A working manual-flow marketplace with OTP auth, admin approval, dual job types (per-day / per-hour), honour scores, notifications, real-time sockets, an admin console, and a *manually-driven* dispute system.
- **"What is wrong with it?"** An entire automation layer (cron, action-ownership, penalties, restrictions) that is dead or crash-prone; a handful of genuine business-logic loopholes (double-booking race, cancel-after-cancel accounting bug, job mutable after acceptance); and one incoherent duplicated cron.
- **"What should we clean first?"** Decide the fate of the automation layer (activate it properly, or quarantine it). Everything else is secondary.
- **"What should we build next?"** Nothing new until P0 is resolved — then worker-side job browsing (the biggest functional gap in the user journey).

**Overall project health: 5.5 / 10.** A solid, coherent, working product core carrying a large amount of ambitious but non-functional scaffolding.

---

## 2. Project Architecture Overview

```
mokama/
├── package.json               Monorepo scripts only (no workspaces)
├── railway.json               Railway deploy (backend)
├── .github/workflows/deploy.yml  Render hook (backend) + Vercel build (frontend)
├── README.md                  25 KB — extensive, partially aspirational
├── mokama-backend/            Express 4, Mongoose 8, Socket.IO 4
│   ├── server.js              Entry: env-gate → middleware → routes → HTTP+socket → Mongo
│   ├── routes/       (9)      auth, worker, employer, job, admin, dispute,
│   │                          notification, geo, restrictions(UNREGISTERED)
│   ├── controllers/  (5)      auth, job, admin, dispute, geo
│   ├── models/      (11)      Worker, Employer, Admin, Job, JobRequest, Category,
│   │                          Notification, HonourLog, OffenceLog, AdminLog, Geo
│   ├── middlewares/  (3)      auth(protect/requireRole), checkApproval, checkRestriction
│   ├── services/     (1)      notificationService
│   ├── utils/        (9)      jwt, emailOtp, otpCache, honour, adminLog,
│   │                          lifecyclePolicies, actionOwnership, penaltyEngine,
│   │                          fixIndexes, dropBadIndexes
│   ├── cron/         (2)      jobExpiry (ACTIVE), jobLifecycle (DEAD)
│   ├── socket/       (1)      socketHandler (JWT-authed, userId→socketId Map)
│   └── seedGeo.js             Standalone one-off script (939 lines of geo data)
└── mokama-frontend/           React 18, Vite 5, Tailwind 3, react-router 6
    ├── src/App.jsx            All routes + ProtectedRoute
    ├── src/api/AuthContext.jsx  axios instance + interceptors + auth context (the ONLY API client)
    ├── src/pages/auth/  (8)   Landing, WorkerRegister, EmployerTypeSelect,
    │                          Individual/OrganisationEmployerRegister,
    │                          Worker/Employer/AdminLogin, PendingVerification
    ├── src/pages/dashboard/(6) Worker, Employer, Admin dashboards, CreateJob,
    │                          DisputeCenter, AdminDisputePanel
    ├── src/components/  (8)   DashboardLayout, CountdownTimer, JobTimeline,
    │                          Pagination, PendingActionBanner, ProfileCompleteness,
    │                          RestrictionBanner, StatusBanner
    ├── src/socket/      (4)   socket.js, useSocket.js, +2 DEAD "Guide" files
    └── src/utils/       (2)   honour.js, profileScore.js
```

**Architectural style:** Pragmatic layered MVC without a true service layer. Business logic lives in controllers. A partial service/policy layer exists (`utils/lifecyclePolicies.js`, `utils/actionOwnership.js`, `services/notificationService.js`) but the job controller bypasses it entirely — this bypass is the single root cause of findings #1, #2 and the dead-code mass.

**Notable positives:**
- Single centralised frontend API client (`api` axios instance) — no scattered `fetch()` calls, no hardcoded URLs outside `AuthContext.jsx` and `socket.js`.
- Consistent `{ success, message, ... }` response envelope across ~95% of endpoints.
- Socket layer is JWT-authenticated and correctly targets individual users.
- Env fail-fast gate in `server.js:9-16`.

---

## 3. Current Technology Stack

### Backend (`mokama-backend/package.json`)
| Package | Version | Used? | Notes |
|---|---|---|---|
| express | ^4.18.2 | ✅ | Core |
| mongoose | ^8.0.3 | ✅ | 11 models |
| socket.io | ^4.8.3 | ✅ | Real-time |
| jsonwebtoken | ^9.0.2 | ✅ | HS256, 15m access / 30d refresh |
| bcryptjs | ^2.4.3 | ✅ | Admin password only (cost 12) |
| node-cron | ^3.0.3 | ⚠️ | Only `jobExpiry` runs; `jobLifecycle` never started |
| helmet | ^7.1.0 | ✅ | CSP disabled |
| cors | ^2.8.5 | ✅ | Single-origin allowlist |
| express-rate-limit | ^7.1.5 | ✅ | Global 100/15min + OTP 5/15min |
| express-mongo-sanitize | ^2.2.0 | ✅ | NoSQL injection guard |
| xss-clean | ^0.1.4 | ⚠️ | **Deprecated/unmaintained since 2022** |
| compression, morgan, dotenv | — | ✅ | |
| nodemon | ^3.0.2 | ✅ | dev |

**No test framework. No linter. No formatter. No TypeScript.**

### Frontend (`mokama-frontend/package.json`)
| Package | Used? | Notes |
|---|---|---|
| react / react-dom 18.2 | ✅ | |
| react-router-dom ^6.21 | ✅ | Nested routes under dashboards |
| axios ^1.6.5 | ✅ | Single instance + interceptors |
| socket.io-client ^4.8.3 | ✅ | |
| react-hot-toast ^2.4.1 | ✅ | Global toaster |
| lucide-react ^0.316 | ✅ | Icons |
| tailwindcss ^3.4 | ✅ | 116-line custom config |
| **firebase ^12.10.0** | ❌ | **Zero imports anywhere in `src/`. Dead dependency (~1 MB+ install).** |

---

## 4. Complete Feature Inventory

Each feature traced **Frontend → API → Controller → Model → External → Response → Frontend**. Nothing below is marked "implemented" purely because a UI exists.

---

### 4.1 Worker Registration + Email OTP — ✅ Fully implemented
- **Role:** Worker (public)
- **Frontend:** `pages/auth/WorkerRegister.jsx` (405 lines, 3-stage wizard: Basic → Work → OTP)
- **API:** `POST /api/auth/worker/register`, `POST /api/auth/worker/verify-otp`
- **Backend:** `authController.workerRegister` / `workerVerifyOTP`
- **DB:** `Worker`, `WorkerType` (name→ObjectId resolution), `Geo` (cascading dropdowns)
- **External:** Brevo HTTP API (`utils/emailOtp.js`); in non-production, OTP is logged to console and returned as `devOtp`
- **Dependencies:** `otpCache` (in-memory Map, 5-min TTL, 5-attempt cap, single-use), `jwt.generateTokens`
- **Status:** Working. On verify, issues access+refresh tokens and redirects to `/worker/pending`.
- **Problems:** (a) Unverified duplicate registrations can overwrite an existing unverified record by mobile (`byMobile` branch) — acceptable "re-register" UX but means an attacker who knows an unverified user's mobile can overwrite their profile data before verification. (b) OTP cache is process-local → **breaks on multi-instance/horizontal scaling and on every restart/redeploy** (a user mid-OTP loses their code). (c) Brevo failure returns **HTTP 500** — an external outage looks like a MoKama bug.

### 4.2 Worker Login (OTP) — ✅ Fully implemented
- `pages/auth/WorkerLogin.jsx` → `POST /auth/worker/login` (+`/login/verify`) → `authController.workerLogin`
- Correctly gates on `isDeleted`, `isVerified`, `status==='rejected'`, `isActive`. Masks email in response. Rate-limited 5/15min.
- **Problem:** `workerLoginVerify` re-fetches the worker but **does not re-check** `isDeleted`/`isActive`/`rejected` (only `/login` does). Since OTP is issued only via `/login`, this is not directly exploitable, but it is an unguarded second entry point.

### 4.3 Employer Registration (Individual + Organisation) — ✅ Fully implemented / 🔁 Duplicated
- `EmployerTypeSelect.jsx` → `IndividualEmployerRegister.jsx` (494) **or** `OrganisationEmployerRegister.jsx` (466)
- Both POST to the **same** `POST /auth/employer/register`; `employerType` discriminates.
- **Problem:** the two pages are ~85% identical (see §16.1). Same wizard, same geo cascade, same OTP step, differing only in a handful of fields (dob/fatherName vs establishmentDate/gstNumber/labourLicenseNumber) and category lists.

### 4.4 Employer Login (OTP) — ✅ Fully implemented (mirror of 4.2, same caveats)

### 4.5 Admin Login — ⚠️ Implemented but problematic
- `AdminLogin.jsx` → `POST /auth/admin/login` → `authController.adminLogin` → `Admin.comparePassword` (bcrypt)
- **Problems:**
  - 🔴 **No rate limiting on admin login.** `otpLimiter` is applied to the four worker/employer OTP routes but **not** `/admin/login` (`routes/auth.js:31`). The global 100-req/15-min limiter is the only barrier → password brute-force is feasible.
  - 🟠 **User enumeration:** returns `404 "Admin not found"` vs `401 "Invalid credentials"` — reveals which emails are admins.
  - 🟠 **Admin gets no refresh token** (`generateToken` only, 15 min). Admins are silently logged out every 15 minutes because the axios refresh interceptor has no `mokama_refresh_token` to use → it hits `localStorage.clear()` and redirects to `/`.
  - 🟡 `seedAdmin()` **resets the admin password to `process.env.ADMIN_PASSWORD` on every boot** if it doesn't match (`adminController.js:503-506`). Any password change is reverted on the next deploy.
  - 🟡 `seedAdmin` is invoked **twice**: `setTimeout(exports.seedAdmin, 5000)` at module load (`adminController.js:522`) **and** explicitly after Mongo connects (`server.js:120`).

### 4.6 JWT / Refresh / Session — ⚠️ Implemented but problematic
- `utils/jwt.js`, `middlewares/auth.js`, `AuthContext.jsx` interceptor with request queueing.
- **Problems:**
  - 🔴 **`JWT_REFRESH_SECRET` is not in the `REQUIRED_ENV` gate** (`server.js:4-9`). If unset, `jwt.sign(..., undefined)` throws → **every login returns HTTP 500**. Silent production landmine.
  - 🟠 **No token revocation/blocklist.** Refresh tokens live 30 days; logout only clears `localStorage`. A stolen refresh token remains valid for 30 days. Refresh does re-check `isDeleted`/`isActive`, which partially mitigates.
  - 🟡 Tokens in `localStorage` → XSS-exfiltratable (industry-common tradeoff; noted, not urgent).
  - 🟡 `updateUser()` writes to `localStorage`, so role checks in `ProtectedRoute` trust client-mutable data. Server-side `requireRole` uses the JWT, so this is a UX-only concern, not a privilege escalation.

### 4.7 Admin Approval Workflow — ✅ Fully implemented
- `AdminDashboard.jsx` → ApprovalsPanel → `GET /admin/pending-users`, `PATCH /admin/users/:userType/:userId/approve|reject`
- `adminController.approveUser` + inline reject handler in `routes/admin.js`; both send branded Brevo emails; both write `AdminLog`.
- `middlewares/checkApproval` blocks pending/rejected users from job creation, requests, and worker search.
- **Problem:** 🔁 approve/reject/restore logic exists **both** in `adminController.js` and inline in `routes/admin.js` (see §16.2). `forceCloseJob` in `adminController.js` is **dead** — the route uses a different inline handler.

### 4.8 Job Creation — ✅ Fully implemented
- `pages/dashboard/CreateJob.jsx` (806 lines) → `POST /jobs/create` → `jobController.createJob` → `Job`
- Supports both `per_day` (numberOfDays, workingDays, shifts, reportTime) and `per_hour` (arrivalTime, estimatedHours). Auto-computes `endDate` honouring working-days.
- Triggers `triggerJobMatching()` — geo-tiered (block → district → pincode-prefix) email blast to up to 5 available workers.
- **Problems:**
  - 🟠 **`jobSiteLat`/`jobSiteLng` are captured by the UI (`CreateJob.jsx:406`) but the controller never reads them** — `grep jobSiteLat jobController.js` → 0 hits. The GPS coordinates are silently discarded. Consequently the entire geofence/anti-fraud subsystem has no reference point.
  - 🟡 **Almost no server-side validation.** `wage`, `startDate`, `numberOfDays`, `pincode` are passed straight to `Job.create()`. Negative wage, past `startDate`, or `numberOfDays: 9999` are all accepted (schema only enforces `min:1` on `numberOfDays`/`workersNeeded`).
  - 🟡 `workersNeeded` is stored but **never used** — one job can only ever have one `worker` (single ObjectId). Multi-worker jobs are not implemented.
  - 🟡 `Employer.activeJobs` is incremented here and decremented in several places with no invariant — see §11.3.

### 4.9 Worker Search / Discovery (Employer side) — ✅ Fully implemented
- `EmployerDashboard.FindWorkers` → `GET /jobs/search-workers?workerType&pincode&page&limit` → `jobController.searchWorkers`
- Filters on `availabilityStatus:true, status:'approved', isActive, !isDeleted`; sorts by honourScore; paginated.
- **Problem:** 🟡 `workerType` is matched by `$regex` on `workerTypeName` with user input **not escaped** → a crafted regex (e.g. `(a+)+$`) is a ReDoS vector. Low practical severity (authenticated + rate-limited) but real.

### 4.10 Job Discovery (Worker side) — 🟡 Partially implemented / **major product gap**
- Workers **cannot browse open jobs.** There is no `GET /jobs/open` endpoint and no browse UI.
- Workers only ever see jobs via (a) the matching email blast, or (b) a direct `JobRequest` from an employer.
- `getWorkerJobs` returns only jobs where `worker: req.user._id` — i.e. already-assigned jobs.
- **Impact:** the marketplace is push-only (employer-initiated). This is the single biggest functional gap in the user journey.

### 4.11 Job Request (Employer → Worker) — ⚠️ Implemented but problematic
- `EmployerDashboard.FindWorkers` → `POST /jobs/send-request` → `jobController.sendJobRequest` → `JobRequest` + `Job.status = REQUEST_SENT`
- Guards: ownership, `status === OPEN`, no existing PENDING/ACCEPTED request, worker-busy check. Sends socket event + Brevo email with countdown.
- **Problems:**
  - 🔴 **Race condition / double-booking.** `sendJobRequest` sets `job.worker = workerId` and `status = REQUEST_SENT`, then `acceptJob` sets `worker` again. Two concurrent `send-request` calls for the same OPEN job both pass the `status !== OPEN` check before either saves (read-then-write, no atomicity, no transaction) → two PENDING requests to two different workers; whoever accepts second **overwrites** `job.worker`, orphaning the first accepted worker. See §11.1.
  - 🟡 The worker-busy check does not include `WORK_DONE`/`PAYMENT_PENDING`, so a worker awaiting payment on job A can be booked onto job B — which then conflicts with the availability toggle rule in 4.16 that *does* include `PAYMENT_PENDING`. Inconsistent business rules.

### 4.12 Worker Accept / Reject Request — ⚠️ Implemented but problematic
- `WorkerDashboard.JobRequests` → `PATCH /jobs/request/:requestId/accept|reject`
- Guards: ownership, `status === PENDING`, `expiresAt` check.
- **Problems:**
  - 🔴 On accept, **`setPendingAction(job, 'confirm_booking')` is never called** → `nextActionAt` stays `null` → the 24h booking auto-confirm never arms. The UI's `PendingActionBanner` and `CountdownTimer` therefore render nothing for this stage.
  - 🟠 Non-atomic: `jobRequest.save()` then `Job.findByIdAndUpdate()`. A crash between the two leaves an ACCEPTED request against an unchanged job.
  - 🟡 On reject, the job returns to `OPEN` but `job.worker` is nulled without checking that the rejecting worker is still the assigned one — benign today, fragile under the §11.1 race.

### 4.13 Booking Confirmation (Employer) — ✅ Fully implemented (manual path)
- `EmployerDashboard` → `PATCH /jobs/:jobId/confirm-booking` → `jobController.confirmBooking`
- Guards ownership + `status === ACCEPTED`. For `per_day`, generates the full `workLog` via `generateWorkLog()`.
- **Problem:** 🔁 `generateWorkLog()` in `jobController.js:28-47` is duplicated near-verbatim inside `cron/jobLifecycle.js:87-100` (`handleBookingAutoConfirm`). Two independent implementations of the same rule. Also: no `setPendingAction` → the downstream no-show timer never arms.

### 4.14 Per-Day Work Loop — ✅ Fully implemented (manual only)
`markArrived` (worker) → `confirmArrival` (employer) → `logDayComplete` (employer, releases day pay) → `confirmDailyPayReceived` (worker) → job COMPLETED when all days paid.
- All four endpoints verified end-to-end with matching UI buttons in `WorkerDashboard.jsx:392/448/441/468` and `EmployerDashboard.jsx` (`confirm-arrival`, `day-complete`).
- **Problems:**
  - 🟠 **GPS is sent but ignored.** `WorkerDashboard.captureGPS()` (line 282) attaches `gpsLat/gpsLng/gpsAccuracy` to the `arrived` payload; `markArrived` never reads `req.body`. The `dayLogSchema` GPS fields (`gpsLat`, `withinGeofence`, `distanceFromJobMeters`, `isSuspicious`…) are **always null**. Anti-fraud is non-functional.
  - 🟠 `logDayComplete` accepts an arbitrary `req.body.payAmount` with **no validation** — an employer can release ₹1 (or ₹1,000,000) instead of the agreed wage. No bounds check against `job.wage`.
  - 🟡 Day-completion counting uses `filter(l => l.dayCompleted).length >= workLog.length`, which is correct only if days complete in order; an out-of-order/skipped day makes `isFinalDay` fire late or never.
  - 🟡 `markArrived` requires status `BOOKING_CONFIRMED` or `WORK_IN_PROGRESS`, but after `confirmArrival` the status becomes `WORK_IN_PROGRESS` and after `logDayComplete` it *stays* `WORK_IN_PROGRESS` — so day 2 arrival works. Correct, but only by coincidence of the status not being reset; fragile and undocumented.

### 4.15 Per-Hour Work Loop — ✅ Fully implemented (manual only)
`markOnTheWay` → `startHourlyWork` (clock-in) → `completeHourlyWork` (clock-out, computes hours×wage) → `approveAndPayHourly` (employer) → `confirmHourlyPayReceived` (worker) → COMPLETED.
- **Problems:**
  - 🟠 `approveAndPayHourly` accepts arbitrary `req.body.approvedHours` with **no bound**. An employer can approve 0.01 hours regardless of the recorded clock times. `HOUR_ADJUSTMENT_THRESHOLD` (1.0) exists in `lifecyclePolicies.js:46` precisely for this and is **never enforced**.
  - 🟡 Hours are wall-clock only — no cap, no break deduction. A worker who forgets to clock out accrues unbounded hours until the employer manually corrects.
  - 🟡 `job.timeLog` has ~10 fields (`employerReviewed`, `adminReviewRequired`, `paymentOnHold`, `isSuspicious`, `suspicionFlags`, `reviewWindowEnds`, `paymentConfirmedBy`…) that **no code path ever writes** in the manual flow — they were designed for the dead cron.

### 4.16 Worker Availability Toggle — ✅ Fully implemented
- `WorkerDashboard` → `PATCH /worker/availability`; also `PATCH /admin/workers/:workerId/availability` for admin override.
- Correctly blocks turning availability ON while an active job exists.
- **Problem:** 🟡 the "active" status list here (`ACCEPTED, WORKING, PAYMENT_PENDING`) uses the **legacy `WORKING`** value, while the actual flow sets `WORK_IN_PROGRESS`. So a worker mid-job (`WORK_IN_PROGRESS`/`ARRIVED`/`BOOKING_CONFIRMED`) **can** mark themselves available. Same stale-status bug in `routes/worker.js` `/dashboard` (`activeJob` query) → the worker dashboard's "active job" widget is frequently empty.

### 4.17 Honour Score — ✅ Fully implemented
- `utils/honour.js` with 10 events, clamped 0–100, default 50; every change written to `HonourLog`.
- Surfaced: `GET /worker/honour-log`, `GET /employer/honour-log`, `GET /admin/honour-log/:userType/:userId`; admin `POST /admin/penalize` + `/increase-honour`.
- **Problems:**
  - 🟠 **Read-modify-write race:** `findById` → mutate → `save()`. Two concurrent events lose one update. Should be an atomic `$inc` with clamping.
  - 🔁 `getHonourLabel` is duplicated verbatim in `utils/honour.js` (backend) and `src/utils/honour.js` (frontend).
  - 🟡 `REQUEST_IGNORED` (-3) is defined but **never dispatched** — dead event.

### 4.18 Progressive Penalty Engine — 💤 Dead / 🔴 Broken
- `utils/penaltyEngine.js` (269 lines): `OFFENCE_RULES` for 7 offence types, 3-tier escalation (warning → minor → major), cooldown windows, `suspendAt` thresholds, branded warning/penalty emails, `OffenceLog` persistence.
- **`applyPenalty` is called from exactly two places:** `cron/jobLifecycle.js` (never runs) and `disputeController.resolveDispute`.
- **Consequence:** in practice the only penalties ever issued are the two fired on dispute resolution — and those are **hardcoded to `DISPUTE_ABUSE` for both parties regardless of who won** (`disputeController.js:322-325`), so the innocent party is penalised identically to the guilty one. Meanwhile the computed `adjustments` object at `disputeController.js:317-321` (`favour_worker: {worker:+8, employer:-12}` etc.) is **computed and then never used** — dead variable.
- `suspendAt` is defined for every offence type and **never read** — auto-suspension does not exist.
- `OffenceLog` model is therefore near-empty in production.

### 4.19 Dispute System — 🟡 Partially implemented
- **Worker/Employer:** `DisputeCenter.jsx` → `POST /disputes/jobs/:jobId/raise` → `disputeController.raiseDispute` ✅ works (sets `disputeStatus`, `disputeFlag`, puts `paymentStatus = ON_HOLD`, freezes unreleased day logs, emails the other party).
- **Admin:** `AdminDisputePanel.jsx` → `GET /disputes?resolved=`, `PATCH /disputes/:jobId/resolve` ✅ works.
- **What does NOT work:**
  - 🔴 `raiseDispute` calls `setPendingAction(job, 'resolve_dispute')` → sets `nextActionAt` = now+72h. But the escalation cron is never started → **disputes never escalate.** `disputeEscalated` is always false; the admin escalation email never sends.
  - 🔴 `job.paymentVerification.paymentOnHold = true` (line 155) — `paymentVerification` is `undefined` → **`TypeError` thrown inside the try block → the whole raise-dispute request returns HTTP 500** for any job where the guard `if (job.paymentVerification && ...)` … *actually* the `&&` short-circuits, so line 155 is skipped safely. **But line 333 in `resolveDispute` (`if (job.paymentVerification) {...}`) is likewise guarded.** Net effect: not a crash, but **the hourly payment hold/release is silently a no-op** — per-hour disputes never actually freeze or release payment. Per-day disputes work (they use `workLog`).
  - 🔴 Restrictions are written to a non-existent `restrictions` path → silently dropped (finding #4). No action is ever actually blocked.
  - 🟠 `raiseDispute`'s allowed-status list includes `JOB_STATUS.ACTIVE` and `'ACTIVE'` but the real flow never produces `ACTIVE` — it produces `WORK_IN_PROGRESS`, which *is* also listed. Works, but reveals the status-alias confusion of §9.1.
  - 🟠 `getDisputes`/`getDisputeDetail` populate `noShowCount` on Worker — **that field does not exist** on the Worker schema. Always undefined in the admin UI.
  - 🟡 `DISPUTE_STATUS` and `PAYMENT_STATUS` constant objects are **re-declared locally** in `disputeController.js:21-37` instead of being imported from the model — a second source of truth.

### 4.20 Account Restrictions — 🔴 Broken end-to-end
Four independent breakages stacked on one feature:
1. `restrictions` absent from `Worker`/`Employer` schemas → `$set` silently dropped (Mongoose strict).
2. `routes/restrictions.js` requires `../middlewares/checkRestrictions` — actual filename is `checkRestriction.js` (**no trailing "s"**) → `MODULE_NOT_FOUND` if ever loaded.
3. `routes/restrictions.js` is **never registered** in `server.js`.
4. The four checker middlewares (`canCreateJob`, `canAcceptJob`, `canReceivePayment`, `canReleasePayment`) are **never attached to any route**.
- **Frontend impact:** `RestrictionBanner.jsx` fires `GET /restrictions/status` on every worker and employer dashboard mount → 404 → caught by `.catch(() => {})` → banner silently never renders. Users are never told they are restricted, and in fact they aren't.

### 4.21 Notifications — 🟡 Partially implemented
- **DB notifications:** `services/notificationService.js` exposes 8 helpers; `GET /notifications`, `PATCH /notifications/mark-read`, `PATCH /notifications/:id/read`. UI panels exist in both dashboards.
- **Problem:** 🟠 only **3 of 8** helpers are ever called (`jobRequestSent`, `jobAccepted`, `jobRejected`). `workStarted`, `workCompleted`, `paymentPending`, `paymentConfirmedByEmployer`, `paymentConfirmedByWorker` are **dead** — the entire per-day and per-hour work/payment flow emits socket events but writes **no persistent notification**. A user who is offline during a payment release has no record of it.
- 🟡 `PATCH /notifications/:id/read` filters by `_id` + `userId` (good) but not `userType`; two different collections could theoretically share an ObjectId. Negligible.
- 🟡 No unread polling — the badge only updates on panel visit.

### 4.22 Real-time (Socket.IO) — ✅ Fully implemented
- JWT-authenticated handshake, `userSocketMap`, `emitToUser` with graceful offline no-op, polling+websocket transports (Railway-friendly), `useSocket` hook with cleanup.
- **Problems:**
  - 🟠 **`userSocketMap` is a process-local `Map`** → real-time silently breaks on more than one instance. Needs a Redis adapter to scale.
  - 🟡 `useSocket` has an empty dependency array with `eslint-disable` — handlers close over the **first render's** state. In practice all handlers only call `load()` (a `useCallback`), so it works; fragile.
  - 🟡 Socket auth uses `jwt.verify` directly rather than `utils/jwt.verifyToken` — a third JWT verification site.
  - 🟡 `socket.join(userId)` creates a room that is never emitted to (all emits use `io.to(socketId)`) — dead code.
  - 🟡 A socket authenticated with a 15-minute access token stays connected indefinitely after the token expires — no re-auth on token refresh (partially handled: `AuthContext` disconnects/reconnects on refresh).

### 4.23 Admin Dashboard — ✅ Fully implemented
`AdminDashboard.jsx` (878 lines) with 7 panels: Overview (stats, 60 s server-side cache), Approvals, Workers, Employers, Jobs (force-close, hide/unhide), Disputes, Deleted Users (restore), Activity Log. All backed by real, working endpoints. Every mutating action writes `AdminLog`. This is the most complete and reliable feature in the product.
- **Problems:** 🟡 stats `activeJobs` counts `WORKING`/`ACCEPTED` — `WORKING` is never produced → undercounts. 🟡 the stats cache is process-local and not invalidated by approve/reject/force-close (only by delete/toggle).

### 4.24 Geo (State/District/Block) — ✅ Fully implemented
`GET /geo/states|districts|blocks` (public, uses `Geo.distinct`) driving cascading dropdowns in 6 places across 3 registration/profile forms.
- **Problems:** 🟡 `models/Geo.js` has **no indexes** — `distinct('district', {state})` is a collection scan on every keystroke-triggered load. 🟡 Public + unauthenticated + only the global 100/15min limiter. 🟡 `seedGeo.js` (939 lines of embedded data) is a manual one-off with no npm script and no idempotency note.

### 4.25 Job Request Expiry Cron — ✅ Working (but see §12)
`cron/jobExpiry.js`, every 2 min: expires PENDING `JobRequest`s past `expiresAt`, penalises the worker (`NO_RESPONSE`, -5), reopens the job. **This is the only cron actually running.**

### 4.26 Payment-Delay Penalty Cron — ⚠️ Implemented but ineffective
`cron/jobExpiry.js` hourly job penalises employers whose jobs sit in `PAYMENT_PENDING` >24h.
- 🔴 **Not idempotent.** There is no marker written — it re-penalises the *same* employer for the *same* job **every hour, forever** (-4 honour/hour) until someone manually moves the job. A single stuck job drives an employer from 50 to 0 in ~13 hours.

### 4.27 Automated Job Lifecycle (`cron/jobLifecycle.js`) — 💤 Dead + 🔴 Broken
407 lines implementing 9 handlers (booking auto-confirm, no-show, arrival auto-confirm, day auto-complete, hourly auto-approve, payment auto-confirm ×2, dispute escalation, stale-job cleanup) plus a reminder system.
- **Never started** (finding #1). **Would find nothing if started** (finding #2). **Would crash if it found something** (finding #3 — `handleHourlyAutoApprove` writes `job.paymentVerification.approvedHours` unguarded at line 227).
- Additional latent bugs if it were ever revived:
  - `require('../models/Job')` destructures `PAYMENT_STATUS` and `ATTENDANCE_STATUS` — **neither is exported** (`models/Job.js:293-294` exports only `JOB_STATUS`) → both are `undefined` → `PAYMENT_STATUS.PARTIALLY_PAID` throws `TypeError`.
  - `job.adminNote += ...` where `adminNote` may be `''` — fine, but `select()` in `fetchDueJobs` omits several fields the handlers write (e.g. `workStartedAt`, `paymentConfirmedByEmployer`) → partial documents saved with defaults.
  - `handleBookingAutoConfirm` calls `job.save()` twice and applies a `LATE_LOG` penalty to an employer for a *booking* delay (wrong offence type).
  - `processJob` sends a reminder then returns early if not due — but `sendReminderIfDue` already `save()`d, so `nextActionAt` is untouched. Correct, but only just.

### 4.28 Anti-fraud / Geofence — 💤 Dead
`validateArrivalGPS()` + `FRAUD_POLICIES` + `checkPaymentFraud()` in `lifecyclePolicies.js` are imported **only** by the dead cron. `jobSiteLat/Lng` never persisted (4.8), worker GPS never read (4.14). `Job.fraudFlag`/`fraudNote` never written. The feature exists as design only.

### 4.29 Profile Management — ✅ Fully implemented
`GET/PUT /worker/profile`, `GET/PUT /employer/profile` + `ProfileCompleteness.jsx` (15 worker / 11 employer checks).
- **Problem:** 🟡 Both `PUT` handlers `.select('-otp -otpExpiry')` — those fields **do not exist**; the real fields are `emailOtp`/`emailOtpExpiry`. So **profile-update responses leak the OTP hash and expiry** back to the client. (The `protect` middleware and `toSafeObject()` strip them correctly everywhere else — this is an isolated leak on two endpoints.)

### 4.30 Job Cancellation — ⚠️ Implemented but problematic
`PATCH /jobs/:jobId/cancel`, restricted to `OPEN`/`REQUEST_SENT`/`EXPIRED`.
- 🔴 **Logic bug:** the handler sets `job.status = 'CANCELLED'` at line ~"job.status = 'CANCELLED'" and *then* checks `if (job.status === 'REQUEST_SENT' && job.worker)`. That condition is **always false** → the pending `JobRequest` is **never expired** and the worker is **never notified** of the cancellation. The worker can still accept a cancelled job (the accept handler only checks `jobRequest.status === 'PENDING'`, not the job's status) → **a worker can accept a CANCELLED job**, which then sets it to ACCEPTED. Confirmed loophole.
- 🟠 `activeJobs` is decremented on cancel, and also decremented on completion — but a job cancelled from `EXPIRED` (which may already have been decremented) double-decrements. `activeJobs` can go negative; nothing clamps it.

### 4.31 Job Detail (Employer) — ✅ Working. `GET /jobs/:jobId/detail`, ownership-checked. **No worker-side equivalent** (workers cannot fetch a single job's detail).

---

## 5. Feature Status Matrix

| # | Feature | Role | Status |
|---|---|---|---|
| 1 | Worker registration + OTP | Worker | ✅ |
| 2 | Worker login | Worker | ✅ |
| 3 | Employer registration (Individual) | Employer | ✅ 🔁 |
| 4 | Employer registration (Organisation) | Employer | ✅ 🔁 |
| 5 | Employer login | Employer | ✅ |
| 6 | Admin login | Admin | ⚠️ |
| 7 | JWT + refresh rotation | All | ⚠️ |
| 8 | Admin approval / rejection | Admin | ✅ 🔁 |
| 9 | Job creation | Employer | ✅ |
| 10 | Job matching email blast | System | ✅ |
| 11 | Worker search | Employer | ✅ |
| 12 | **Worker job browsing** | Worker | 🟡 **absent** |
| 13 | Job request send | Employer | ⚠️ |
| 14 | Job request accept/reject | Worker | ⚠️ |
| 15 | Booking confirmation | Employer | ✅ |
| 16 | Per-day work loop | Both | ✅ |
| 17 | Per-hour work loop | Both | ✅ |
| 18 | Payment confirmation (both types) | Both | ✅ |
| 19 | Job cancellation | Employer | ⚠️ |
| 20 | Availability toggle | Worker | ✅ |
| 21 | Honour Score | All | ✅ |
| 22 | Honour Score log | All | ✅ |
| 23 | Progressive penalty engine | System | 💤🔴 |
| 24 | Dispute raise | Both | ✅ |
| 25 | Dispute admin resolution | Admin | 🟡 |
| 26 | Dispute auto-escalation (72h) | System | 🔴 |
| 27 | **Account restrictions** | System | 🔴 |
| 28 | DB notifications | All | 🟡 |
| 29 | Real-time sockets | All | ✅ |
| 30 | Admin dashboard (7 panels) | Admin | ✅ |
| 31 | Admin activity log | Admin | ✅ |
| 32 | Soft delete + restore | Admin | ✅ |
| 33 | Geo cascading dropdowns | All | ✅ |
| 34 | Job request expiry cron | System | ✅ |
| 35 | Payment-delay cron | System | ⚠️🔴 |
| 36 | **Automated lifecycle cron** | System | 💤🔴 |
| 37 | **Geofence / anti-fraud** | System | 💤 |
| 38 | Profile management | Both | ✅ |
| 39 | Profile completeness | Both | ✅ |
| 40 | Email (Brevo) | System | ⚠️ |
| 41 | Socket "Guide" files | — | 💤 |
| 42 | `firebase` dependency | — | 🗑️ |
| 43 | `forceCloseJob` controller | — | 💤 |
| 44 | `dropBadIndexes.js` | — | 💤 |
| 45 | `Job.workersNeeded` | — | 💤 |

**Tally:** ✅ 22 · ⚠️ 7 · 🟡 5 · 🔴 4 · 💤 6 · 🗑️ 1 · 🔁 3 (overlapping tags)

---

## 6. Frontend Audit

### 6.1 Pages
| Page | Lines | Verdict |
|---|---|---|
| `LandingPage.jsx` | 578 | ✅ Marketing page. Large but self-contained. |
| `WorkerRegister.jsx` | 405 | ✅ 3-step wizard, works. |
| `EmployerTypeSelect.jsx` | 82 | ✅ Simple fork. |
| `IndividualEmployerRegister.jsx` | 494 | 🔁 ~85% duplicate of Organisation variant. |
| `OrganisationEmployerRegister.jsx` | 466 | 🔁 as above. |
| `WorkerLogin.jsx` / `EmployerLogin.jsx` | 139 / 139 | 🔁 Near-identical (differ only in endpoint prefix + copy). |
| `AdminLogin.jsx` | 74 | ✅ |
| `PendingVerification.jsx` | 152 | ✅ Role-parameterised — good pattern, the others should follow it. |
| `WorkerDashboard.jsx` | 1054 | ⚠️ **God file** — 7 sub-components + nav + routing in one file. |
| `EmployerDashboard.jsx` | 1023 | ⚠️ **God file** — same. |
| `AdminDashboard.jsx` | 878 | ⚠️ **God file** — 7 panels in one file. |
| `CreateJob.jsx` | 806 | ⚠️ **God component** — multi-step form, all validation inline. |
| `DisputeCenter.jsx` | 291 | ✅ Shared worker/employer via `role` prop — good. |
| `AdminDisputePanel.jsx` | 446 | ✅ |

- **No unused pages.** Every page is reachable from `App.jsx`.
- **No placeholder pages.**
- **Routing defect:** `/employer/dashboard/create-job` is declared **twice** — once at top level in `App.jsx:57` (**unprotected!**) and once nested inside `EmployerDashboard.jsx:1013`. The nested one wins for authenticated navigation, but the top-level route means **an unauthenticated visitor can load the CreateJob UI**. (API calls fail with 401, so no data leak — but it's a broken UX and an unprotected route.)
- `<Route path="*" element={<Navigate to="/" />}` — no 404 page; every typo silently redirects home.

### 6.2 Components
- All 8 components in `src/components/` are **used**. No dead components.
- `PendingActionBanner.jsx` (67 lines) is well-built and **renders nothing in practice** because `job.pendingAction` is never populated (finding #2). Same for `CountdownTimer` in the lifecycle context.
- **Duplication:** stat-card, job-card, status-pill, modal-shell, and empty-state markup are re-implemented inline in `WorkerDashboard`, `EmployerDashboard` and `AdminDashboard`. Roughly 5 reusable primitives are missing.
- Components are otherwise presentational and reasonably decoupled — `RestrictionBanner` is the only one doing its own data fetching.

### 6.3 State Management
- Single `AuthContext` (user + token + login/logout/updateUser). Everything else is local `useState` + `useCallback`-wrapped `load()`.
- **No prop drilling problems**, **no global state library** — appropriate for this size.
- **Issues:**
  - `user` is hydrated from `localStorage` and only refreshed on explicit `updateUser()`. `GET /auth/me` exists but is **never called by the frontend** → after an admin approves a user, the client keeps showing `status: 'pending'` until logout/login. **Confirmed stale-state bug.**
  - `useSocket`'s empty dep array captures stale closures (mitigated only because handlers are `useCallback`s).
  - `load()` is re-declared with near-identical shape ~10 times across the dashboards — a `useApi`/`useFetch` hook is the obvious missing abstraction.
  - No request cancellation on unmount → `setState` on unmounted component warnings under fast navigation.

### 6.4 API Integration
- ✅ **Single API client.** `api` axios instance in `AuthContext.jsx` is the only HTTP path. No hardcoded URLs outside `API_BASE` and `SOCKET_URL`.
- ✅ Refresh-token interceptor with a proper `failedQueue` to avoid refresh stampedes.
- **Issues:**
  - 🟠 `GET /restrictions/status` → **endpoint does not exist** (404). The only frontend call to a nonexistent API.
  - 🟠 Error handling is `err.response?.data?.message || 'Action failed'` repeated ~30 times — no central handler, no distinction between 400/403/500, no offline handling.
  - 🟡 `localStorage.clear()` on auth failure wipes **all** keys, not just MoKama's.
  - 🟡 Loading states are present but inconsistent; several `load()` calls lack error states (silent empty lists).
  - 🟡 `DisputeCenter` fetches **all** jobs then filters client-side — will not scale.
  - 🟡 Response-shape assumptions vary: some call sites use `r.data.jobs || []`, others assume presence.

### 6.5 Routing
| Issue | Detail |
|---|---|
| 🟠 Duplicate + unprotected route | `/employer/dashboard/create-job` declared in both `App.jsx:57` (no `ProtectedRoute`) and `EmployerDashboard.jsx:1013`. |
| 🟡 No 404 page | Catch-all redirects to `/`. |
| 🟡 Role check trusts localStorage | `ProtectedRoute` reads `user.role` from client-mutable storage (server-side `requireRole` is the real gate). |
| 🟡 No pending-status gating | An approved-pending user can navigate directly to `/worker/dashboard`; the API blocks the actions, but the UI doesn't guide them to `/worker/pending`. |
| ✅ Naming | Consistent `/{role}/{area}/{page}`. |

---

## 7. Backend Audit

### 7.1 Routes
- 9 route files, 1 (`restrictions.js`) unregistered with a broken require.
- **Inconsistent placement:** `routes/admin.js` contains **6 fully inline handlers** (pending-users, force-close, availability, reject, restore, toggle-hidden) plus two large HTML email templates — while sibling operations live in `adminController.js`. Route files should be routing only.
- **Duplicate endpoints:** `PATCH /admin/users/:userType/:userId/restore` (inline, `routes/admin.js`) duplicates `adminController.restoreUser` (exported, imported, **never routed**).
- **Method consistency:** good — `POST` for create, `PATCH` for state transitions, `DELETE` for soft delete.
- **Authorisation:** `router.use(protect, requireRole('admin'))` at the top of `admin.js` — correct blanket protection. Dispute routes correctly split public-party (`raise`) vs admin-only.
- 🟡 `POST /disputes/jobs/:jobId/raise` is protected by `protect` only — the party check is done in the controller (acceptable, but inconsistent with the middleware-based pattern elsewhere).
- 🟡 Route-ordering comments in `admin.js` ("specific routes MUST come before generic") indicate a past bug; the ordering is currently correct.

### 7.2 Controllers
| Controller | Lines | Verdict |
|---|---|---|
| `jobController.js` | 863 | ⚠️ **God controller.** 19 exports covering matching, requests, two full lifecycles, queries, search, cancellation. All business logic inline. |
| `adminController.js` | 522 | ⚠️ Large; contains a dead export (`forceCloseJob`), an unrouted export (`restoreUser`), and a 100-line inline HTML email. |
| `disputeController.js` | 423 | ⚠️ Re-declares model constants; contains dead `adjustments` variable; writes to nonexistent fields. |
| `authController.js` | 460 | 🔁 Worker and Employer paths are **near-perfect mirrors** — 4 pairs of functions, ~200 lines duplicated. |
| `geoController.js` | 34 | ✅ Clean, minimal. |

- **Repeated validation:** the ownership check `if (job.employer.toString() !== req.user._id.toString())` appears **9 times** in `jobController.js`; the worker equivalent **7 times**. Should be a middleware or helper.
- **Repeated response format:** `res.status(500).json({ success: false, message: err.message })` appears **48 times** across the backend — see §15.
- **Inconsistent status codes:** business-rule violations return 400 (`'Job is not open'`) — correct; but "not your job" returns 403 in some places and would ideally be 404 to avoid resource enumeration.

### 7.3 Services
- Only one true service: `services/notificationService.js` (and it's a thin wrapper).
- **Business logic is not centralised.** The `utils/` folder contains what *should* be the service layer (`actionOwnership`, `lifecyclePolicies`, `penaltyEngine`, `honour`) — but `jobController` uses only `honour`, bypassing the rest. This is the architectural root cause of the dead-code mass.
- Infrastructure and business logic are mixed: `jobController` builds HTML emails inline; `routes/admin.js` builds HTML emails inline; `disputeController` builds HTML emails inline. **Three separate inline email-template sites.**

### 7.4 Middleware
| Middleware | Status |
|---|---|
| `protect` | ✅ Correct. Verifies JWT, loads user by role, blocks `isActive === false`. |
| `requireRole(...roles)` | ✅ Correct, uses `req.userRole` from the token (not client data). |
| `checkApproval` | ✅ Correct, applied to 5 job routes. |
| `checkRestriction.*` (4 checkers) | 💤 **Never attached to any route.** |
| Error handler | 🔴 **MISSING.** No `app.use((err, req, res, next) => …)`. Every controller has its own try/catch; any synchronous throw outside a try/catch, or any rejected promise in an async handler without catch, hits Express's default handler and (in Express 4) can leak a stack trace or hang the request. |
| Validation middleware | 🔴 **MISSING.** No Joi/Zod/express-validator. All validation is ad-hoc inline (and mostly absent for job creation). |
| `helmet`, `cors`, `mongoSanitize`, `xss`, `compression`, `morgan`, rate limiters | ✅ Present and correctly ordered. |

- 🟡 `protect` performs a **DB lookup on every authenticated request** — no caching. At scale this is 1 extra query per request.
- 🟡 `protect` blocks `isActive === false` but **does not block `isDeleted === true`** — a soft-deleted user with a valid unexpired access token continues to work for up to 15 minutes. (Refresh *does* check `isDeleted`, so the window is bounded.)

---

## 8. API Audit

**Legend — Frontend Usage:** ✔ used · ✘ no consumer

| Method | Endpoint | Purpose | Auth | Role | Controller / Handler | DB | FE | Status |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/health` | Liveness | – | – | inline `server.js` | – | ✘ | ✅ |
| POST | `/auth/worker/register` | Register + OTP | – | – | `workerRegister` | Worker, WorkerType | ✔ | ✅ |
| POST | `/auth/worker/verify-otp` | Verify + tokens | – | – | `workerVerifyOTP` | Worker | ✔ | ✅ |
| POST | `/auth/worker/login` | Send login OTP | – | – | `workerLogin` | Worker | ✔ | ✅ |
| POST | `/auth/worker/login/verify` | Verify + tokens | – | – | `workerLoginVerify` | Worker | ✔ | ⚠️ no status re-check |
| POST | `/auth/employer/register` | Register + OTP | – | – | `employerRegister` | Employer, EmployerCategory | ✔ | ✅ |
| POST | `/auth/employer/verify-otp` | Verify + tokens | – | – | `employerVerifyOTP` | Employer | ✔ | ✅ |
| POST | `/auth/employer/login` | Send login OTP | – | – | `employerLogin` | Employer | ✔ | ✅ |
| POST | `/auth/employer/login/verify` | Verify + tokens | – | – | `employerLoginVerify` | Employer | ✔ | ⚠️ |
| POST | `/auth/admin/login` | Password login | – | – | `adminLogin` | Admin | ✔ | 🔴 no rate limit, enumeration, no refresh token |
| GET | `/auth/categories` | Worker types + employer cats | – | – | `getCategories` | Category | ✔ | ✅ |
| GET | `/auth/me` | Current user | ✔ | any | `getMe` | – | ✘ | 💤 **no consumer** |
| POST | `/auth/refresh` | Rotate tokens | – | – | `refreshToken` | all 3 | ✔ (interceptor) | ✅ |
| GET | `/worker/profile` | Own profile | ✔ | worker | inline | – | ✔ | ✅ |
| PUT | `/worker/profile` | Update profile | ✔ | worker | inline | Worker | ✔ | ⚠️ **leaks emailOtp** |
| GET | `/worker/dashboard` | Stats | ✔ | worker | inline | Job, JobRequest | ✔ | ⚠️ stale statuses |
| PATCH | `/worker/availability` | Toggle | ✔ | worker | inline | Worker, Job | ✔ | ⚠️ stale statuses |
| GET | `/worker/honour-log` | Own honour history | ✔ | worker | inline | HonourLog | ✔ | ✅ |
| GET | `/employer/profile` | Own profile | ✔ | employer | inline | – | ✔ | ✅ |
| PUT | `/employer/profile` | Update | ✔ | employer | inline | Employer | ✔ | ⚠️ **leaks emailOtp** |
| GET | `/employer/dashboard` | Stats | ✔ | employer | inline | Job | ✔ | ✅ |
| GET | `/employer/honour-log` | Own honour history | ✔ | employer | inline | HonourLog | ✔ | ✅ |
| POST | `/jobs/create` | Create job | ✔ | employer+approved | `createJob` | Job, Employer | ✔ | ⚠️ no validation, drops GPS |
| POST | `/jobs/send-request` | Request worker | ✔ | employer+approved | `sendJobRequest` | Job, JobRequest | ✔ | 🔴 race |
| PATCH | `/jobs/:jobId/confirm-booking` | Confirm | ✔ | employer+approved | `confirmBooking` | Job | ✔ | ✅ |
| PATCH | `/jobs/:jobId/confirm-arrival` | Confirm arrival | ✔ | employer | `confirmArrival` | Job | ✔ | ✅ |
| PATCH | `/jobs/:jobId/day-complete` | Complete day + pay | ✔ | employer | `logDayComplete` | Job | ✔ | ⚠️ unvalidated payAmount |
| PATCH | `/jobs/:jobId/arrived` | Mark arrival | ✔ | worker+approved | `markArrived` | Job | ✔ | ⚠️ GPS ignored |
| PATCH | `/jobs/:jobId/day-pay/:dayLogId/confirm` | Confirm day pay | ✔ | worker | `confirmDailyPayReceived` | Job, Worker, Employer | ✔ | ✅ |
| PATCH | `/jobs/:jobId/on-the-way` | On the way | ✔ | worker+approved | `markOnTheWay` | Job | ✔ | ✅ |
| PATCH | `/jobs/:jobId/start-work` | Clock in | ✔ | worker+approved | `startHourlyWork` | Job | ✔ | ✅ |
| PATCH | `/jobs/:jobId/complete-work` | Clock out | ✔ | worker | `completeHourlyWork` | Job | ✔ | ✅ |
| PATCH | `/jobs/:jobId/approve-pay` | Approve hours | ✔ | employer | `approveAndPayHourly` | Job | ✔ | ⚠️ unbounded hours |
| PATCH | `/jobs/:jobId/confirm-hourly-pay` | Confirm receipt | ✔ | worker | `confirmHourlyPayReceived` | Job, W, E | ✔ | ✅ |
| PATCH | `/jobs/request/:requestId/accept` | Accept | ✔ | worker+approved | `acceptJob` | JobRequest, Job | ✔ | ⚠️ non-atomic |
| PATCH | `/jobs/request/:requestId/reject` | Reject | ✔ | worker | `rejectJob` | JobRequest, Job | ✔ | ✅ |
| GET | `/jobs/employer` | Employer's jobs | ✔ | employer | `getEmployerJobs` | Job | ✔ | ✅ |
| GET | `/jobs/worker` | Worker's jobs | ✔ | worker | `getWorkerJobs` | Job | ✔ | ✅ |
| GET | `/jobs/worker/requests` | Pending requests | ✔ | worker | `getWorkerRequests` | JobRequest | ✔ | ✅ |
| GET | `/jobs/search-workers` | Search | ✔ | employer+approved | `searchWorkers` | Worker | ✔ | ⚠️ regex injection |
| PATCH | `/jobs/:jobId/cancel` | Cancel | ✔ | employer | `cancelJob` | Job, Employer | ✔ | 🔴 dead branch |
| GET | `/jobs/:jobId/detail` | Detail | ✔ | employer | `getJobDetail` | Job | ✔ | ✅ |
| POST | `/disputes/jobs/:jobId/raise` | Raise | ✔ | any party | `raiseDispute` | Job, W, E | ✔ | 🟡 |
| GET | `/disputes` | List | ✔ | admin | `getDisputes` | Job | ✔ | ✅ |
| GET | `/disputes/:jobId` | Detail | ✔ | admin | `getDisputeDetail` | Job, OffenceLog | ✘ | 💤 **no consumer** |
| PATCH | `/disputes/:jobId/resolve` | Resolve | ✔ | admin | `resolveDispute` | Job, W, E | ✔ | 🟡 |
| PATCH | `/disputes/user/:userId/lift-restrictions` | Lift | ✔ | admin | `adminLiftRestrictions` | W/E | ✘ | 💤 **+ writes nonexistent field** |
| GET | `/notifications` | List + unread | ✔ | any | inline | Notification | ✔ | ✅ |
| PATCH | `/notifications/mark-read` | Mark all | ✔ | any | inline | Notification | ✔ | ✅ |
| PATCH | `/notifications/:id/read` | Mark one | ✔ | any | inline | Notification | ✘ | 💤 **no consumer** |
| GET | `/geo/states` | States | – | – | `getStates` | Geo | ✔ | ✅ |
| GET | `/geo/districts` | Districts | – | – | `getDistricts` | Geo | ✔ | ✅ |
| GET | `/geo/blocks` | Blocks | – | – | `getBlocks` | Geo | ✔ | ✅ |
| GET | `/admin/stats` | Dashboard stats | ✔ | admin | `getDashboardStats` | all | ✔ | ⚠️ stale statuses |
| GET | `/admin/workers` | List | ✔ | admin | `getAllWorkers` | Worker | ✔ | ✅ |
| GET | `/admin/employers` | List | ✔ | admin | `getAllEmployers` | Employer | ✔ | ✅ |
| GET | `/admin/jobs` | List | ✔ | admin | `getAllJobs` | Job | ✔ | ✅ |
| GET | `/admin/deleted-users` | List | ✔ | admin | `getDeletedUsers` | W, E | ✔ | ✅ |
| GET | `/admin/pending-users` | Approval queue | ✔ | admin | inline | W, E | ✔ | ✅ |
| PATCH | `/admin/jobs/:jobId/force-close` | Force close | ✔ | admin | inline | Job | ✔ | 🔁 dup of dead `forceCloseJob` |
| POST | `/admin/penalize` | -honour | ✔ | admin | `penalizeUser` | W/E, HonourLog | ✔ | ✅ |
| POST | `/admin/increase-honour` | +honour | ✔ | admin | `increaseHonourScore` | W/E, HonourLog | ✔ | ✅ |
| PATCH | `/admin/workers/:workerId/availability` | Override | ✔ | admin | inline | Worker | ✔ | 🟡 no AdminLog |
| PATCH | `/admin/users/:userType/:userId/approve` | Approve | ✔ | admin | `approveUser` | W/E | ✔ | ✅ |
| PATCH | `/admin/users/:userType/:userId/reject` | Reject | ✔ | admin | inline | W/E | ✔ | ✅ |
| PATCH | `/admin/users/:userType/:userId/restore` | Restore | ✔ | admin | inline | W/E | ✔ | 🔁 dup of unrouted `restoreUser` |
| PATCH | `/admin/users/:userType/:userId/toggle` | Activate/deactivate | ✔ | admin | `toggleUserStatus` | W/E | ✔ | ✅ |
| DELETE | `/admin/users/:userType/:userId` | Soft delete | ✔ | admin | `deleteUser` | W/E | ✔ | ✅ |
| GET | `/admin/honour-log/:userType/:userId` | History | ✔ | admin | `getHonourLog` | HonourLog | ✘ | 💤 |
| GET | `/admin/activity-log` | Admin audit | ✔ | admin | `getAdminLog` | AdminLog | ✔ | ✅ |
| PATCH | `/admin/jobs/:jobId/toggle-hidden` | Hide/unhide | ✔ | admin | inline | Job | ✔ | ✅ |
| **GET** | **`/restrictions/status`** | **Restriction state** | ✔ | any | `getRestrictionStatus` | W/E | ✔ | 🔴 **ROUTE NOT REGISTERED → 404** |

**Totals: 71 endpoints.** 1 called-but-nonexistent · 6 exposed-but-unconsumed · 2 duplicate pairs · 4 with missing/weak validation · 2 leaking sensitive fields.

### Contract issues
- **Frontend → nonexistent API (1):** `GET /restrictions/status`.
- **APIs with no consumer (6):** `/auth/me`, `/disputes/:jobId`, `/disputes/user/:userId/lift-restrictions`, `/notifications/:id/read`, `/admin/honour-log/:userType/:userId`, `/api/health`. Only `/auth/me` should arguably be *adopted* (it fixes the stale-user bug of §6.3); the rest are candidates for future removal or wiring-up.
- **Inconsistent response shapes:** most return `{success, <resource>}`; `getDashboardStats` adds `cached`; paginated endpoints variously return `pages` (search-workers) vs `totalPages` (admin lists) — **same concept, two names**.
- **APIs that should be merged:** `/admin/penalize` + `/admin/increase-honour` (identical bodies, sign differs) → one `POST /admin/honour-adjust {delta}`. `/jobs/:jobId/detail` should be generalised to allow the assigned worker.
- **Missing authorization:** none found — every mutating endpoint has both `protect` and an appropriate role/ownership check. This is a genuine strength.

---

## 9. Database Audit

### 9.1 Model-by-model

**`Worker`** (50 lines) — 25 fields. Purpose: worker identity, approval, platform stats.
- Referenced by: auth, worker routes, job matching/search, admin, dispute, honour, penalty.
- Indexes: `mobile` (unique sparse), `email` (unique sparse). **No index on the search hot path** `{availabilityStatus, status, isActive, isDeleted, workerType/workerTypeName, block/district/pincode}` — `triggerJobMatching` runs up to **3 collection scans per job creation**.
- 🔴 **Missing `restrictions` sub-document** that `disputeController` writes to.
- 🟠 **Missing `noShowCount`** that `disputeController` populates.
- 💤 `pendingJobs` — declared, **never read or written** anywhere.
- 💤 `emailOtp` / `emailOtpExpiry` — **superseded by the in-memory `otpCache`**; never written since the cache migration. Pure legacy.
- 🟡 `unique: true` combined with `required: true` makes `sparse` a no-op on `mobile`/`email`.

**`Employer`** (63 lines) — 28 fields. Same structure and the same three defects (`restrictions` missing, `emailOtp` legacy, no index on lookup fields).
- 🟡 `labourCardNumber` (individual) and `labourLicenseNumber` (organisation) coexist on one schema with no conditional validation — a single flat schema serving two entity types.
- 🟡 `activeJobs` is a denormalised counter with **no invariant** (see §11.3).

**`Admin`** (22 lines) — ✅ Clean. bcrypt pre-save hook, `comparePassword`.

**`Job`** (294 lines, ~90 fields) — ⚠️ **The most problematic model in the system.**
- 🔴 **`bookingConfirmedAt`, `arrivedAt`, `workStartedAt`, `workCompletedAt` are declared TWICE** (lines ~232-236 and again ~248-252 under a second "Key timestamps" header). Mongoose keeps the last definition and logs a duplicate-path warning. Harmless but a clear sign of merge damage.
- 🔴 **`JOB_STATUS` has 4 aliases for one concept:** `WORK_IN_PROGRESS` (used), `ACTIVE` (never set, checked in 3 places), `WORKING` (never set, **queried in 3 places** → those queries always return nothing). This directly causes the broken widgets in §4.16 and §4.23.
- 🔴 **`PAYMENT_STATUS` and `ATTENDANCE_STATUS` are defined as inline enums but never exported** — yet `cron/jobLifecycle.js:19` destructures them from the model. Guaranteed `undefined`.
- 💤 **Entire dead field groups** (never written by any live code path): the whole `pendingAction` sub-document (7 fields), `nextActionAt`, `attendanceStatus`, `disputeEscalated`, `bookingAutoConfirmed`, `arrivalAutoConfirmed`, `dayAutoCompleted`, `payAutoReleased`, `paymentAutoConfirmed`, `fraudFlag`, `fraudNote`, `workersNeeded`, `breakIncluded`, `multiDay`, `flexibility`, `customShiftStart`, `jobSiteLat`, `jobSiteLng`, `geofenceRadiusMeters`, and ~10 fields inside `timeLog`, plus ~12 GPS/fraud fields inside `dayLogSchema`. **Conservatively 40+ of ~90 fields are never populated.**
- 🟡 **Overlapping payment truth:** `paymentStatus` (enum) vs `paymentConfirmedByEmployer`/`paymentConfirmedByWorker` (booleans) vs `timeLog.paymentConfirmed` vs `workLog[].paymentConfirmed` vs `totalAmountPaid`. Five representations of "was this paid". The manual flow uses the booleans; the dead cron uses the enum. **Guaranteed divergence if the cron is ever revived.**
- 🟡 `timeline[]` and `workLog[]` are **unbounded embedded arrays**. A 60-day job with a chatty timeline approaches the 16 MB document ceiling far more slowly than that, but the arrays make every `Job.find()` heavier — and `getEmployerJobs`/`getWorkerJobs` return **full documents including all embedded logs** with no projection.
- ✅ Indexes are actually good: 6 compound indexes including `{nextActionAt, status}` (for the cron that never runs) and sensible `{status, employer}` / `{employer, createdAt}` pairs.

**`JobRequest`** (19 lines) — ✅ Clean and purposeful.
- 🟠 **No index** on `{worker, status, expiresAt}` or `{status, expiresAt}` — the expiry cron does a **collection scan every 2 minutes**.
- 🟡 `expiresAt` default (10 min) is hardcoded in the schema while `sendJobRequest` computes its own from `JOB_REQUEST_EXPIRY_MINUTES` — two sources of truth for the same policy.
- 🟡 `workerNote` — declared, never used.
- 🟡 No unique constraint preventing duplicate (job, worker) pairs; enforced only in application code.

**`Notification`** (20 lines) — ✅ Clean, indexed on `{userId, createdAt}`.
- 🟡 Unbounded growth; no TTL index. Only the latest 30 are ever read.

**`HonourLog`** (19 lines) — ✅ Clean, indexed.
**`AdminLog`** (16 lines) — ✅ Clean. 🟡 No index (admin-only, low volume — acceptable).
**`OffenceLog`** (41 lines) — ✅ Well-designed, properly indexed. 💤 **Effectively unused** (only written by the dispute resolver).
**`Category`** (43 lines: `WorkerType` + `EmployerCategory`) — ✅ Works.
- 🟠 `setTimeout(seedDefaults, 3000)` at **module load** — seeding fires 3 s after import regardless of whether Mongo is connected. On a slow connection the upserts silently fail. Seeding should be an explicit, awaited step (as `seedAdmin` partly is).
- 🟡 The 15 worker types / 10 employer categories seeded here **do not match** the 20+ categories the registration UI offers — the UI sends free-text names that never resolve to an ObjectId, so `workerType` is frequently `null` while `workerTypeName` carries the real value. Job matching then falls back to the string branch. Works, but the ObjectId relationship is largely vestigial.

**`Geo`** (10 lines) — 🟠 **No indexes at all** on a collection queried by `distinct({state})` and `distinct({state, district})` on every form load.

### 9.2 Cross-cutting database findings
| Finding | Severity |
|---|---|
| Fields written by code but absent from schema: `Worker.restrictions`, `Employer.restrictions`, `Job.paymentVerification`, `Worker.noShowCount` | 🔴 |
| Same concept, different names: `WORK_IN_PROGRESS`/`ACTIVE`/`WORKING`; `pages`/`totalPages`; `timeLog`/`paymentVerification` | 🟠 |
| Duplicate field declarations in `Job` (4 timestamps ×2) | 🟡 |
| Missing indexes: `Worker` search/match fields, `JobRequest` cron fields, `Geo` (all) | 🟠 |
| No transactions anywhere — multi-document updates (accept, complete, resolve) are non-atomic | 🟠 |
| Read-modify-write races: `honour.updateHonourScore`, `Job` status transitions | 🟠 |
| Orphan risk: `JobRequest` documents are never deleted when their `Job` is cancelled (dead branch, §4.30) | 🟡 |
| Denormalised counters (`activeJobs`, `completedJobs`, `totalDaysLogged`) with no reconciliation job | 🟡 |
| N+1: `triggerJobMatching` sends up to 5 sequential emails inside a loop (fire-and-forget, so non-blocking, but unbatched) | 🟡 |
| No projections on `getWorkerJobs`/`getEmployerJobs` → full docs incl. embedded arrays | 🟡 |

---

## 10. Authentication & Authorization Audit

### 10.1 What is correct
- ✅ Passwords: only admins have passwords; bcrypt cost 12; `comparePassword` is timing-safe by construction.
- ✅ OTP: 6-digit, crypto-weak but rate-limited; **5-minute TTL, 5-attempt cap, single-use consumption (deleted on success)** — replay and brute-force are both properly mitigated at the cache layer.
- ✅ OTP send is rate-limited 5 per 15 min per IP.
- ✅ Access tokens are short (15 min); refresh rotation issues a **new** refresh token each time.
- ✅ `refreshToken` re-validates `isDeleted` and `isActive` before reissuing.
- ✅ Every protected route uses `protect`; role checks use the **token's** role, not client data.
- ✅ Ownership is checked on every job mutation (`job.employer/worker === req.user._id`) — **no IDOR found in the job flow**.
- ✅ Admin routes are blanket-protected at the router level.
- ✅ Email is masked in login responses.
- ✅ Socket handshake is JWT-verified.

### 10.2 Findings

| ID | Finding | Severity | Location |
|---|---|---|---|
| A1 | **No rate limiting on `POST /auth/admin/login`.** Only the global 100/15min applies. Password brute-force against the sole privileged account. | 🔴 Critical | `routes/auth.js:31` |
| A2 | **`JWT_REFRESH_SECRET` not in `REQUIRED_ENV`.** If unset in production, every login/register 500s. | 🔴 Critical | `server.js:4-9`, `utils/jwt.js:10` |
| A3 | **OTP cache is process-local.** Multi-instance deploys break OTP verification non-deterministically (user gets OTP from instance A, verifies against instance B). Also lost on every restart. | 🟠 High | `utils/otpCache.js` |
| A4 | **OTP uses `Math.random()`**, not `crypto.randomInt`. Predictable given enough samples. | 🟠 High | `utils/emailOtp.js:44` |
| A5 | **OTP rate limit is per-IP, not per-mobile.** A single IP is capped at 5, but a distributed attacker can target one mobile number from many IPs; conversely one NAT'd office is locked out by one user. | 🟠 High | `routes/auth.js:12-16` |
| A6 | **Admin session expires in 15 min with no refresh token** → forced re-login every 15 minutes. | 🟠 High | `authController.js:389` |
| A7 | **Admin user enumeration** — 404 vs 401. | 🟠 High | `authController.js:381-386` |
| A8 | **No token revocation.** Logout is client-side only; a stolen 30-day refresh token stays valid. | 🟠 High | `AuthContext.jsx:logout` |
| A9 | **`protect` does not block `isDeleted`** — up to 15 min of continued access after soft-deletion. | 🟡 Medium | `middlewares/auth.js:25-28` |
| A10 | **`workerLoginVerify`/`employerLoginVerify` skip the status re-checks** done in `/login`. | 🟡 Medium | `authController.js:165-190` |
| A11 | **Profile PUT responses leak `emailOtp`/`emailOtpExpiry`** (wrong `.select()` field names). | 🟡 Medium | `routes/worker.js`, `routes/employer.js` |
| A12 | **`seedAdmin` resets the admin password from env on every boot**, silently reverting rotations. | 🟡 Medium | `adminController.js:501-508` |
| A13 | **Registration overwrite:** an unverified record can be overwritten by anyone who knows the mobile number. | 🟡 Medium | `authController.js:64-69` |
| A14 | **Tokens in `localStorage`** (XSS-exfiltratable). | 🔵 Low | `AuthContext.jsx` |
| A15 | **No account recovery flow** — a user who loses email access is permanently locked out (mobile is the identity, email is the only factor). | 🔵 Low | — |
| A16 | Socket connections outlive their 15-min token (no re-auth). | 🔵 Low | `socket/socketHandler.js` |

**Authentication bypass:** none found. **Authorization bypass / privilege escalation:** none found. **IDOR:** none found in job/dispute flows; admin routes are role-gated. The auth design is sound — the weaknesses are hardening gaps, not structural holes, with the exception of A1 and A2.

---

## 11. Business Logic Audit

Answering your specific "impossible state" questions against the **actual** implementation:

| Question | Answer | Detail |
|---|---|---|
| Can a job be **accepted by two workers**? | **⚠️ Effectively yes** | Two concurrent `send-request` calls both read `status === OPEN` before either writes → two PENDING requests. Both workers can accept (each `acceptJob` only validates its own request). The second accept **overwrites** `job.worker`. Worker #1 sees an accepted job that is no longer theirs. **Confirmed race — §11.1.** |
| Can a job be **completed without being started**? | **No** | `logDayComplete` requires `WORK_IN_PROGRESS` + `arrivalConfirmed`; `completeHourlyWork` requires `WORK_IN_PROGRESS` + `timeLog.startedAt`. Properly gated. |
| Can a job be **cancelled after completion**? | **No via API** (`cancelJob` allows only OPEN/REQUEST_SENT/EXPIRED). **Yes via admin** — `force-close` sets `CANCELLED` unconditionally on **any** job including COMPLETED, with no counter reversal. |
| Can a job **expire after acceptance**? | **No** — the only expiry paths are `JobRequest` expiry (PENDING only) and stale-OPEN cleanup (dead cron). |
| Can a job be **accepted after expiration**? | **No** for request expiry (`acceptJob` checks `expiresAt`). **Yes for cancellation** — see §11.2. |
| Can a job be **requested after it is closed**? | **No** — `sendJobRequest` requires `status === OPEN`. |
| Can a job be **modified after a worker accepts**? | **⚠️ Not via API** (no update-job endpoint exists at all) — but this is also a **gap**: employers cannot fix a typo in a job, ever. |

### 11.1 🔴 Double-booking race (confirmed)
`jobController.sendJobRequest` — read-then-write with no atomicity:
```
const job = await Job.findById(jobId)          // reads status: OPEN
if (job.status !== JOB_STATUS.OPEN) reject     // passes for BOTH concurrent calls
…
job.status = REQUEST_SENT; job.worker = workerId; await job.save()
```
**Fix direction:** `Job.findOneAndUpdate({_id, status: OPEN}, {$set:{status: REQUEST_SENT, worker}}, {new:true})` — a single atomic conditional update; null result ⇒ already taken. Same pattern needed in `acceptJob`.

### 11.2 🔴 Worker can accept a CANCELLED job (confirmed)
`cancelJob` sets `job.status = 'CANCELLED'` **before** the `if (job.status === 'REQUEST_SENT' && …)` branch, so that branch is unreachable → pending `JobRequest`s are never expired and the worker is never notified. `acceptJob` then validates only `jobRequest.status === 'PENDING'` and `expiresAt` — **not the job's status** — and happily sets the cancelled job to `ACCEPTED`. A cancelled job comes back to life.

### 11.3 🟠 `activeJobs` counter has no invariant
Incremented once in `createJob`. Decremented in: `cancelJob`, `confirmDailyPayReceived` (all-paid), `confirmHourlyPayReceived`, `resolveDispute` (both branches), and the dead cron (×2). Nothing clamps at zero, nothing reconciles. Cancelling an already-EXPIRED job double-decrements. **`Employer.activeJobs` will drift negative in production.**

### 11.4 🟠 Employer can underpay arbitrarily
- `logDayComplete`: `payAmount = req.body.payAmount || todayLog.payAmount || job.wage` — **any** number is accepted, including 1 or 0.01. The worker then confirms receipt of that amount. No comparison against the agreed `job.wage`, no dispute prompt.
- `approveAndPayHourly`: `approvedHours = parseFloat(req.body.approvedHours) || <computed>` — **any** value accepted. `HOUR_ADJUSTMENT_THRESHOLD = 1.0` exists to bound this and is never referenced.
- **Business impact:** the platform's central promise is fair pay; the pay amount is currently employer-controlled and unvalidated.

### 11.5 🟠 Dispute penalises both parties identically
`resolveDispute` computes a fair `adjustments` map (`favour_worker: {worker:+8, employer:-12}`) and then **never uses it**, instead applying `DISPUTE_ABUSE` to both parties unconditionally. Winning a dispute costs you the same as losing it.

### 11.6 🟠 Contradictory "worker is busy" definitions
Three different status lists mean "busy":
- `sendJobRequest`: `[ACCEPTED, BOOKING_CONFIRMED, ARRIVED, WORK_IN_PROGRESS]`
- `PATCH /worker/availability`: `[ACCEPTED, WORKING, PAYMENT_PENDING]` ← contains the never-used `WORKING`
- `GET /worker/dashboard` activeJob: `[ACCEPTED, WORKING, PAYMENT_PENDING]` ← same
**Result:** a worker with a `WORK_IN_PROGRESS` job can toggle themselves "available", appear in employer search, and be double-booked (the send-request check *would* catch it — so the outcome is a confusing "Worker is currently busy" error after they advertised availability).

### 11.7 🟡 No-show has no path
`JOB_STATUS.NO_SHOW` exists, `attendanceStatus: 'NO_SHOW'` exists, `OFFENCE_RULES.NO_SHOW` exists. **Nothing ever sets them** (only the dead cron would). A worker who simply never arrives leaves the job stuck in `BOOKING_CONFIRMED` **forever** — no timeout, no penalty, no employer recourse except raising a dispute (which requires status `ACTIVE`/`WORK_IN_PROGRESS`/`WORK_DONE`/`PAYMENT_PENDING`/`ARRIVED` — **`BOOKING_CONFIRMED` is not in the allowed list**). **The employer has literally no in-app remedy for a no-show.** This is the most damaging business-logic gap.

### 11.8 🟡 Jobs can get permanently stuck
Given no working lifecycle cron, a job halts indefinitely at any stage where one party stops acting:
- `ACCEPTED` — employer never confirms booking → stuck forever.
- `BOOKING_CONFIRMED` — worker never arrives → stuck forever (§11.7).
- `ARRIVED` — employer never confirms arrival → stuck forever.
- `WORK_IN_PROGRESS` — employer never logs the day → stuck forever.
- `WORK_DONE` — employer never approves hours → stuck forever (the hourly cron penalises `PAYMENT_PENDING`, not `WORK_DONE`).
- `PAYMENT_PENDING` — worker never confirms → stuck, and the employer is penalised **-4 honour every hour indefinitely** (§4.26).
Only admin `force-close` can rescue any of these.

### 11.9 🟡 Multi-day arrival on non-working days
`markArrived` looks up "today's" log via `getTodayLog`. On a non-working day there is no log → "No work scheduled for today". Correct. But `job.status` remains `WORK_IN_PROGRESS` across the gap, so the UI shows an active job with no available action. Cosmetic, but confusing.

### 11.10 🟡 Timezone
All date maths uses server-local time (`setHours(0,0,0,0)`, `getDay()`). On a UTC host serving IST users, "today" rolls over at **05:30 IST**. `getTodayLog` will mismatch for early-morning shifts (`reportTime: '05:00'`). **Confirmed latent bug** for a product whose workers start at dawn.

---

## 12. Job Lifecycle & Cron Audit

### 12.1 Cron inventory

| Cron | File | Schedule | Started? | Idempotent? | Verdict |
|---|---|---|---|---|---|
| Job request expiry | `cron/jobExpiry.js:8` | `*/2 * * * *` | ✅ via `server.js:41` | ✅ (status guard) | ✅ Working |
| Payment-delay penalty | `cron/jobExpiry.js:37` | `0 * * * *` | ✅ | 🔴 **No** | ⚠️ Repeatedly penalises |
| Lifecycle engine (9 handlers) | `cron/jobLifecycle.js:394` | `*/5 * * * *` | 🔴 **NO CALLER** | partial | 💤 Dead |

### 12.2 Detailed analysis

**Cron A — Job request expiry** (working)
- Finds `JobRequest{status:PENDING, expiresAt < now}`; sets EXPIRED; `NO_RESPONSE` (-5) to the worker; reopens the job to `OPEN` with `worker: null`.
- **Failure handling:** whole batch in one try/catch; one bad document aborts the rest of that tick (retried next tick).
- **Duplicate-execution risk:** two instances would both process the same batch → **double honour penalty**. No locking.
- **Can it overwrite newer state?** 🟠 **Yes.** It unconditionally sets the job to `OPEN`/`worker:null` based on the *request*, without checking the job's current status. If a request expired at t=0 but the worker accepted a *different* request for the same job at t=+1s (§11.1 race), this cron **resets an ACCEPTED job back to OPEN and unassigns the worker.** Confirmed regression path.
- **No index** on the query → collection scan every 2 minutes.

**Cron B — Payment delay** (harmful)
- 🔴 **Not idempotent** — no marker, no cooldown. Re-penalises the same (employer, job) pair hourly, forever.
- Uses `PAYMENT_PENDING` + `workCompletedAt < now-24h`. Since nothing ever moves a job *out* of `PAYMENT_PENDING` except the worker confirming, an unresponsive worker destroys the *employer's* score.

**Cron C — Lifecycle engine** (dead, and broken if revived)
Blocking issues, in order:
1. `startLifecycleCron()` has **no caller** → never scheduled.
2. Even if scheduled, `fetchDueJobs()` queries `nextActionAt: {$lte: now}` — `nextActionAt` is only ever set by `setPendingAction`, which `jobController` never calls. Only disputed jobs would ever match.
3. `const { JOB_STATUS, PAYMENT_STATUS, ATTENDANCE_STATUS } = require('../models/Job')` — only `JOB_STATUS` is exported → `PAYMENT_STATUS.PARTIALLY_PAID` throws `TypeError`.
4. Handlers 5, 6 write `job.paymentVerification.*` — field does not exist → `TypeError`.
5. `fetchDueJobs().select(...)` omits fields the handlers write (`workStartedAt`, `paymentConfirmedByEmployer`, `endDate`, `arrivalTime`) → saving a partially-selected document is safe in Mongoose but the handlers reference some omitted fields.
6. `handleBookingAutoConfirm` duplicates `generateWorkLog`, saves twice, and applies the wrong offence type (`LATE_LOG` for a booking delay).
7. `Promise.allSettled` over all due jobs → no concurrency limit; a large backlog could exhaust connections.
8. No distributed lock → multi-instance double-execution would double-pay and double-penalise.
9. `cleanStaleOpenJobs` runs on **every 5-minute tick** despite the comment saying daily.

### 12.3 Actual job lifecycle (as implemented, manual only)

```
                         ┌──────────────────────────────────────────┐
                         │  createJob (employer)                    │
                         ▼                                          │
                      [ OPEN ] ◄────── rejectJob / request expiry ───┘
                         │
                         │ sendJobRequest  ⚠️ RACE: not atomic
                         ▼
                  [ REQUEST_SENT ] ──── cancelJob ──► [ CANCELLED ]
                         │                              🔴 pending request NOT expired
                         │ acceptJob (worker)              ⇒ worker can still accept
                         ▼                                   (job resurrects to ACCEPTED)
                   [ ACCEPTED ]
                         │  ⚠️ no timeout — stuck forever if employer never acts
                         │ confirmBooking (employer) → generates workLog (per_day)
                         ▼
              [ BOOKING_CONFIRMED ]
                         │  🔴 no no-show handling; dispute NOT allowed at this status
        ┌────────────────┴─────────────────┐
        │ per_day                          │ per_hour
        │ markArrived (worker)             │ markOnTheWay (worker, optional)
        ▼                                  │ startHourlyWork
   [ ARRIVED ]                             ▼
        │ confirmArrival (employer)   [ WORK_IN_PROGRESS ]
        ▼                                  │ completeHourlyWork (worker)
 [ WORK_IN_PROGRESS ]                      ▼
        │ logDayComplete (employer)   [ WORK_DONE ]
        │  ⚠️ payAmount unvalidated         │ approveAndPayHourly (employer)
        │  (loops per day)                  │  ⚠️ approvedHours unvalidated
        │                                   ▼
        │ last day ──► [ WORK_DONE ]  [ PAYMENT_PENDING ]
        │                                   │  ⚠️ hourly cron penalises employer
        │ confirmDailyPayReceived            │     every hour while stuck
        │  (worker, per day)                 │ confirmHourlyPayReceived (worker)
        ▼                                    ▼
    all days paid ────────────────────► [ COMPLETED ]

  Any of [ARRIVED, WORK_IN_PROGRESS, WORK_DONE, PAYMENT_PENDING]
        │ raiseDispute (either party)
        ▼
  disputeStatus = RAISED, paymentStatus = ON_HOLD
        │  🔴 restrictions silently dropped
        │  🔴 72h escalation never fires (cron dead)
        │ resolveDispute (admin)
        ▼
   [ COMPLETED ] or [ CANCELLED ]

  DEAD STATES (declared, never reached): NO_SHOW, EXPIRED (job-level),
                                          DISPUTED, ACTIVE, WORKING
```

**Terminal-state reachability:** `COMPLETED` ✅, `CANCELLED` ✅ (employer/admin/dispute), `EXPIRED` ❌ (only the dead cron sets it), `NO_SHOW` ❌, `DISPUTED` ❌ (the *status* is never used; `disputeStatus` is a separate field).

---

## 13. External Integration Audit

### 13.1 Brevo (transactional email) — the only real external dependency

| Aspect | Finding |
|---|---|
| **Purpose** | OTP delivery (the sole auth factor), approval/rejection emails, job-match blasts, job-request alerts, dispute notices, penalty/warning emails, admin escalation. |
| **Implementation** | `utils/emailOtp.js` — raw `https.request` to `api.brevo.com/v3/smtp/email`. No SDK. |
| **Env vars** | `BREVO_API_KEY` (in `REQUIRED_ENV` ✅), `EMAIL_USER` (verified sender, in `REQUIRED_ENV` ✅). |
| **Error handling** | `brevoSend` rejects on non-2xx. `sendEmailOTP` catches → `{success:false}`. `sendEmail` catches → `{success:false}`. |
| 🔴 **Critical** | **Brevo failure = HTTP 500 on registration and login.** `authController` does `if (!result.success) return res.status(500)`. An email-provider outage, an expired API key, or Brevo IP-restricting the deploy makes the platform **completely unloginnable**, and the error is presented as a MoKama server fault. This is the single most likely production outage. |
| 🟠 **No retry, no backoff, no queue.** | One attempt. A transient 5xx loses the OTP permanently. |
| 🟠 **No timeout** on `https.request`. | A hung Brevo connection holds the Express request open indefinitely (no `req.setTimeout`). |
| 🟠 **Rate limits unhandled.** | Brevo free tier = 300 emails/day. `triggerJobMatching` sends up to 5 per job creation. 60 job posts exhausts the daily quota → **OTP emails silently stop working**. No quota tracking, no prioritisation of OTP over marketing blasts. |
| 🟠 **Dev/prod divergence.** | In non-production, `sendEmailOTP` **never calls Brevo** and returns `devOtp` in the API response. The integration is therefore **completely untested until production**. Also: `NODE_ENV` unset (the Node default) counts as non-production → **if `NODE_ENV` is not explicitly set on the production host, OTPs are returned in the HTTP response body to any caller.** 🔴 **That is a full authentication bypass.** Verify `NODE_ENV=production` is set on Render/Railway. |
| 🟡 **Fire-and-forget inconsistency.** | Some sends are awaited (OTP), some are floating promises with no `.catch()` (`sendEmail(worker.email, …)` in `sendJobRequest`, `triggerJobMatching`) → **unhandled promise rejections** if `sendEmail` ever throws synchronously. |
| 🟡 **Templates inline in 4 files.** | `emailOtp.js`, `routes/admin.js`, `adminController.js`, `jobController.js`, `disputeController.js`, `penaltyEngine.js` — 6 sites, no template module. |
| 🟡 **No unsubscribe / no bounce handling.** | Job-match blasts are unsolicited marketing to workers with no opt-out. |
| 🟡 **XSS-in-email:** | User-supplied `reason`, `job.title`, `name` are interpolated raw into HTML. Low impact (email clients sandbox), but HTML injection into admin-facing emails is possible. |

### 13.2 MongoDB
- Single `mongoose.connect(MONGO_URI)`, no pool tuning, no `serverSelectionTimeoutMS`, no reconnect logging.
- ✅ Fails fast on initial connect (`process.exit(1)`).
- 🟠 **No handling of connection loss after startup** — no `connection.on('error'/'disconnected')` handlers. The app stays "up" while every request 500s.

### 13.3 Socket.IO
- Covered in §4.22. Process-local map is the scaling blocker.

### 13.4 Integrations mentioned in the brief but NOT present
- **ImageKit / any file upload:** absent. `dayLogSchema.photoProofUrl` exists as a field; there is no upload endpoint, no storage client, no UI. Photo proof is not implemented.
- **Maps / geocoding:** absent. Only the browser's native `navigator.geolocation` (whose output is discarded server-side).
- **Payment gateway:** absent. All payment is **off-platform cash/UPI/bank with in-app confirmation only**. There is no money movement, no escrow, no settlement. This is important to state plainly: **MoKama does not process payments.**
- **SMS provider:** absent, despite mobile being the primary identity. Email is the only OTP channel.

---

## 14. Security Audit

| ID | Finding | Sev | Location |
|---|---|---|---|
| S1 | **Possible OTP disclosure in API response if `NODE_ENV` is not `production` on the live host.** `devOtp` is returned to any caller → complete auth bypass for any known mobile number. | 🔴 Critical | `authController.js` ×4, `emailOtp.js:47-50` |
| S2 | **No rate limit on admin login** → brute-force of the only privileged credential. | 🔴 Critical | `routes/auth.js:31` |
| S3 | **`JWT_REFRESH_SECRET` unvalidated at boot** → silent total-login-failure if unset. | 🔴 Critical | `server.js:4-9` |
| S4 | **No global Express error handler** → unhandled errors may leak stack traces; async throws outside try/catch can hang requests. | 🟠 High | `server.js` |
| S5 | **`err.message` returned to clients in 48 places** → Mongoose/Mongo internals (field names, index names, validation internals) leak to the browser. | 🟠 High | all controllers |
| S6 | **`xss-clean` is deprecated/unmaintained** (archived 2022) and mutates `req.body` globally, silently corrupting legitimate input containing `<`/`>`. | 🟠 High | `server.js:65` |
| S7 | **Unescaped user input in `$regex`** (`searchWorkers.workerType`, admin search `$or`) → ReDoS. | 🟠 High | `jobController.searchWorkers`, `adminController.getAllWorkers/Employers` |
| S8 | **Profile update endpoints leak `emailOtp`/`emailOtpExpiry`** via a wrong `.select()`. | 🟠 High | `routes/worker.js`, `routes/employer.js` |
| S9 | **No token revocation / logout is client-only**; 30-day refresh tokens. | 🟠 High | `AuthContext.jsx`, `authController.refreshToken` |
| S10 | **OTP generated with `Math.random()`.** | 🟠 High | `emailOtp.js:44` |
| S11 | **Admin user enumeration** (404 vs 401). | 🟠 High | `authController.js:381` |
| S12 | **No input validation library.** Job creation accepts arbitrary `wage`, `startDate`, `numberOfDays`; payment endpoints accept arbitrary amounts/hours (§11.4 — this is also a *financial* control failure). | 🟠 High | `jobController` |
| S13 | **`helmet` CSP disabled** (`contentSecurityPolicy: false`). | 🟡 Medium | `server.js:52` |
| S14 | **CORS allows a single origin from env, defaulting to `localhost:5173`** — if `FRONTEND_URL` is unset in production, all browser calls from the real frontend are blocked (fail-closed, so not a breach, but an outage). Not in `REQUIRED_ENV`. | 🟡 Medium | `server.js:56-61` |
| S15 | **Global rate limit of 100/15min is aggressive for a dashboard SPA** (each dashboard load fires 3-6 requests) — legitimate users get throttled; simultaneously it is too loose to stop a targeted attack. Also IP-based behind a proxy with `trust proxy: 1` (correct) but shared-NAT users collide. | 🟡 Medium | `server.js:70-74` |
| S16 | **Sensitive data in logs:** `console.log('📧 [DEV] OTP for …: 123456')` in dev; socket handler logs userIds; `morgan('combined')` logs full URLs (no tokens in query strings — good). | 🟡 Medium | `emailOtp.js:47`, `socketHandler.js` |
| S17 | **No CSRF protection** — acceptable, since auth is a `Authorization: Bearer` header (not cookies) and CORS is restricted. ⚪ Informational, no action needed. | ⚪ Info | — |
| S18 | **No file upload anywhere** → no upload attack surface. ⚪ Positive. | ⚪ Info | — |
| S19 | **No exposed debug/dev endpoints.** `/api/health` returns only a timestamp. `dropBadIndexes.js` and `fixIndexes.js` are internal utilities, not routes. ⚪ Positive. | ⚪ Info | — |
| S20 | **No hardcoded credentials** found. All secrets read from `process.env`. ⚪ Positive. | ⚪ Info | — |
| S21 | **`.env` is correctly gitignored**; no `.env` file is committed. **However there is no `.env.example`** — see §19. | 🟡 Medium | `mokama-backend/.gitignore` |
| S22 | **`xss-clean` + `express-mongo-sanitize` both mutate request objects**; combined with no validation layer, the actual accepted input shape is undefined. | 🔵 Low | `server.js` |
| S23 | **Dependency risk:** no `npm audit` in CI, no Dependabot, `xss-clean` unmaintained, `firebase` shipped unused (large attack surface for zero benefit). | 🔵 Low | both `package.json` |
| S24 | **`admin.js` inline reject handler interpolates `reason` into HTML email** unescaped. | 🔵 Low | `routes/admin.js` |
| S25 | **Unbounded `adminNote` string concatenation** (`job.adminNote += …` on every automated event) — document growth vector. | 🔵 Low | `jobLifecycle.js`, `disputeController.js` |

**Summary:** 3 Critical · 9 High · 6 Medium · 4 Low · 3 Informational(positive).

---

## 15. Error Handling Audit

### 15.1 Current state
- **Pattern:** every controller wraps its body in `try { … } catch (err) { res.status(500).json({success:false, message: err.message}) }`. This exact block appears **48 times**.
- **No global error handler.** No `next(err)` usage anywhere.
- **No custom error classes**, no error codes (except three ad-hoc ones: `ACCOUNT_REJECTED`, `ACCOUNT_PENDING`, `ACCOUNT_DELETED`).
- **No structured logging** — `console.log`/`console.error` only, no request IDs, no levels, no aggregation.

### 15.2 Specific defects
| Defect | Location | Impact |
|---|---|---|
| **Everything is a 500.** Validation failures, cast errors (`ObjectId` malformed), duplicate keys (E11000) all return 500 with a raw Mongoose message. | all controllers | Clients cannot distinguish "you sent bad data" from "we're broken". |
| **External failure → 500.** Brevo down ⇒ registration/login return 500. | `authController` ×4 | Misattributes outages; should be `503` with a retry hint. |
| **Empty catch blocks.** `catch { /* fire-and-forget */ }` in `disputeController.notify`; `catch (_) {}` in `AuthContext` hydration; `catch (e) {}` in `fixIndexes`; `.catch(() => {})` in `RestrictionBanner` (which is precisely why the 404 was never noticed). | 5 sites | **Silently swallowed failures — this is how finding #5 stayed hidden.** |
| **Unhandled promise rejections.** Floating `sendEmail(...)` calls without `.catch()` in `jobController.sendJobRequest` and `triggerJobMatching`. | 2 sites | Node process warnings; in Node ≥15 an unhandled rejection **crashes the process by default**. 🔴 |
| **`err.message` exposed** to clients. | 48 sites | Internal disclosure (S5). |
| **Duplicate logging** — `console.error` in the util *and* in the caller (e.g. `emailOtp` logs, then `authController` logs). | several | Log noise. |
| **No DB failure recovery** — no reconnect handlers. | `server.js` | Silent degradation. |
| **Frontend:** `err.response?.data?.message \|\| 'Action failed'` ×30, no network-error branch, no 403-vs-500 distinction, no retry. | dashboards | Users see "Action failed" for everything. |
| **`process.exit(1)`** on Mongo connect failure — correct for a container platform (lets the orchestrator restart), ✅ keep. | `server.js:129` | — |

### 15.3 Ideal architecture (recommendation, not implemented)
1. `AppError` class carrying `statusCode`, `code`, `isOperational`, plus subclasses (`ValidationError` 400, `AuthError` 401, `ForbiddenError` 403, `NotFoundError` 404, `ConflictError` 409, `ExternalServiceError` 503).
2. An `asyncHandler(fn)` wrapper to remove all 48 try/catch blocks.
3. One global error middleware: map Mongoose `CastError`→400, `ValidationError`→400, E11000→409, `JsonWebTokenError`→401, default→500; log the full error server-side; return `{success:false, code, message}` with a **generic** message in production.
4. A validation layer (Zod/Joi) at the route boundary so 400s never reach controllers.
5. A structured logger (pino) with request IDs.
6. `process.on('unhandledRejection')` and `('uncaughtException')` handlers that log and exit cleanly.

---

## 16. Duplicate Code Audit

### 16.1 Employer registration pages
- **A. Where:** `pages/auth/IndividualEmployerRegister.jsx` (494) vs `OrganisationEmployerRegister.jsx` (466).
- **B. What:** Multi-step wizard shell, geo cascade (states→districts→blocks), category/subcategory selects, OTP step, submit handler, error handling, styling — ~85% identical (~400 lines duplicated).
- **C. Why a problem:** Every registration change must be made twice. Divergence has already begun (differing validation strictness between the two).
- **D. Single source of truth:** One `EmployerRegister.jsx` parameterised by `employerType`, with a `FIELD_CONFIG` map — exactly the pattern already used successfully by `PendingVerification.jsx` (`role` prop) and `DisputeCenter.jsx`.
- **E. Risk of consolidation:** Low-Medium. Both hit the same endpoint. Requires careful re-testing of both category lists and the conditional fields.

### 16.2 Admin approve/reject/restore/force-close
- **A. Where:** `controllers/adminController.js` (`approveUser`, `restoreUser`, `forceCloseJob`) vs inline handlers in `routes/admin.js` (reject, restore, force-close, toggle-hidden, availability, pending-users).
- **B. What:** `restoreUser` and `forceCloseJob` exist **twice**; the controller versions are imported but the route versions win (`restoreUser` is imported and never routed; `forceCloseJob` is imported and never routed).
- **C. Why:** Two behaviours can drift (the inline `restore` logs to `AdminLog`, the controller one doesn't; the inline `force-close` logs, the controller one doesn't). A future maintainer editing the controller version would see no effect.
- **D. SSOT:** Move all six inline handlers into `adminController.js`; `routes/admin.js` becomes routing only.
- **E. Risk:** Low. Pure relocation.

### 16.3 Worker/Employer auth controller mirror
- **A. Where:** `authController.js` — `workerRegister`/`employerRegister`, `workerVerifyOTP`/`employerVerifyOTP`, `workerLogin`/`employerLogin`, `workerLoginVerify`/`employerLoginVerify`.
- **B. What:** Identical validation, duplicate-checking, OTP issuance, status gating, token issuance and response shaping — ~200 duplicated lines. Note the pairs have **already diverged**: only the `/login` variants check `isDeleted`/`isActive`; the `/login/verify` variants do not.
- **C. Why:** Security checks must be kept in sync manually and already aren't (A10).
- **D. SSOT:** A `createAuthHandlers({ Model, role, requiredFields, buildProfile })` factory.
- **E. Risk:** Medium — this is the auth path; needs thorough testing before touching. **Recommend deferring** until tests exist.

### 16.4 Worker/Employer login pages
- `WorkerLogin.jsx` (139) vs `EmployerLogin.jsx` (139) — differ only in the endpoint prefix, copy, and redirect target. SSOT: one `OtpLogin.jsx` with a `role` prop. Risk: Low.

### 16.5 `generateWorkLog`
- `jobController.js:28-47` vs `cron/jobLifecycle.js:87-100` (inline in `handleBookingAutoConfirm`). Two implementations of the working-day-expansion rule with slightly different loop guards (120 vs 120 iterations, differing `activeDays` fallbacks). SSOT: `utils/workLog.js`. Risk: Low (one copy is currently dead).

### 16.6 `getHonourLabel`
- `mokama-backend/utils/honour.js:44-50` vs `mokama-frontend/src/utils/honour.js:1-7` — byte-identical thresholds and colours. Cross-tier duplication; unavoidable without a shared package, but should at minimum be commented as a mirrored constant. Risk of consolidation: Medium (needs a shared module or an API-provided label).

### 16.7 Status constant re-declaration
- `DISPUTE_STATUS` and `PAYMENT_STATUS` are re-declared as local objects in `disputeController.js:21-37`, duplicating the enums inline in `models/Job.js`. SSOT: export them from `models/Job.js` (which also fixes the cron's `undefined` destructure, §12.2). Risk: Low, high value.

### 16.8 Email templates
- Six inline HTML template sites: `emailOtp.js`, `routes/admin.js` (×2), `adminController.js`, `jobController.js` (×2), `disputeController.js`, `penaltyEngine.js` (×2). All share the same dark-theme shell (`#0a0a0a` background, `#ff2400` accent, "Kaam ko Mukam tak" footer) copy-pasted. ~350 duplicated lines. SSOT: `utils/emailTemplates.js` with a `baseTemplate(title, body, ctaText, ctaUrl)`. Risk: Low.

### 16.9 Ownership checks
- `if (job.employer.toString() !== req.user._id.toString()) return 403` — **9 occurrences**. Worker equivalent — **7 occurrences**. SSOT: `middlewares/jobOwnership.js` (`requireJobEmployer` / `requireJobWorker`) that loads the job onto `req.job`. Bonus: removes 16 redundant `Job.findById` calls. Risk: Low-Medium.

### 16.10 Error response block
- `catch (err) { res.status(500).json({success:false, message: err.message}) }` — **48 occurrences**. SSOT: `asyncHandler` + global error middleware (§15.3). Risk: Medium (touches every endpoint) but very high value.

### 16.11 Dashboard UI primitives
- Stat cards, job cards, status pills, modal shells, empty states, and the `load()`+`useState`+`useCallback` fetch pattern are re-implemented inline across the three dashboard god-files. Est. 400-600 duplicated JSX lines. SSOT: `components/ui/` primitives + a `useApi` hook. Risk: Low (presentational only).

### 16.12 `frontend/src/socket/` guides
- `WorkerSocketGuide.js` (43) and `EmployerSocketGuide.js` (55) are **documentation-as-code** files listing socket event names. Never imported. They duplicate (and partially contradict) the actual event names emitted by the backend. Risk of removal: Zero.

---

## 17. Dead Code Audit

**Verified by reference-checking every item — nothing below is listed on suspicion alone.**

### Backend — dead files
| File | Lines | Evidence |
|---|---|---|
| `cron/jobLifecycle.js` | 407 | `startLifecycleCron` has no caller. |
| `utils/actionOwnership.js` | 228 | Only `clearPendingAction`/`addTimeline`/`setPendingAction` used, and only by `disputeController`; `setNoShowDeadline`, `setDayCompleteDeadline`, `getTimeRemaining`, `getActionConfig`, `ACTION_CONFIG` export — **zero callers**. |
| `utils/penaltyEngine.js` | 269 | `applyPenalty` called only from dead cron + dispute resolve; `sendReminder` called only from dead cron. |
| `utils/dropBadIndexes.js` | 32 | **Zero imports.** (`utils/fixIndexes.js` is the one actually used.) |
| `routes/restrictions.js` | 23 | Never registered; broken require path. |
| `middlewares/checkRestriction.js` | 108 | The 4 checkers attached to zero routes; `getRestrictionStatus` only reachable via the unregistered route. |
| `seedGeo.js` | 939 | Standalone manual script (documented as `node seedGeo.js`) — **not dead, but not wired**: no npm script, not idempotency-guarded. Keep. |

### Backend — dead exports / functions
- `adminController.forceCloseJob` — imported by `routes/admin.js`, **never routed** (an inline handler is used instead).
- `adminController.restoreUser` — imported, **never routed** (inline handler used).
- `utils/jwt.generateAccessToken`, `generateRefreshToken` — exported, never imported directly (used internally).
- `utils/jwt.generateToken` — explicitly a "backward compat" alias; used only by `adminLogin`.
- `utils/otpCache.del`, `otpCache.has` — exported, zero callers.
- `utils/lifecyclePolicies`: `FRAUD_POLICIES`, `RESTRICTION_RULES`, `validateArrivalGPS`, `checkPaymentFraud`, `distanceBetween`, `minutesAgo`, `daysAgo`, `minutesFromNow`, `isOlderThan` — **all zero live callers**.
- `services/notificationService`: `workStarted`, `workCompleted`, `paymentPending`, `paymentConfirmedByEmployer`, `paymentConfirmedByWorker` — **5 of 8 helpers dead**.
- `utils/honour.HONOUR_EVENTS.REQUEST_IGNORED` — never dispatched.
- `jobController.notifyBoth` — defined at line ~50, **zero callers**.
- `disputeController`: local `adjustments` object computed then never used; `POLICIES` imported and never used; `JOB_STATUS.ACTIVE` referenced but never produced.
- `socketHandler`: `getSocketId`/`userSocketMap` exported but only used internally; `socket.join(userId)` creates a room nothing emits to.

### Backend — dead model fields
- `Worker.pendingJobs`, `Worker.emailOtp`, `Worker.emailOtpExpiry`
- `Employer.emailOtp`, `Employer.emailOtpExpiry`
- `Job`: the whole `pendingAction` subdoc, `nextActionAt`, `attendanceStatus`, `workersNeeded`, `breakIncluded`, `multiDay`, `flexibility`, `customShiftStart`, `jobSiteLat`, `jobSiteLng`, `geofenceRadiusMeters`, `disputeEscalated`, `bookingAutoConfirmed`, `arrivalAutoConfirmed`, `dayAutoCompleted`, `payAutoReleased`, `paymentAutoConfirmed`, `fraudFlag`, `fraudNote`, plus ~10 `timeLog.*` and ~12 `dayLogSchema.*` (all GPS/fraud/review fields). **~40+ fields.**
- `JobRequest.workerNote`
- `Job` duplicate declarations of 4 timestamp fields.
- Dead enum members: `JOB_STATUS.ACTIVE`, `.WORKING`, `.NO_SHOW`, `.EXPIRED`(job-level), `.DISPUTED`; `attendanceStatus` all values.

### Frontend — dead code
| Item | Evidence |
|---|---|
| `src/socket/WorkerSocketGuide.js` (43) | Zero imports. |
| `src/socket/EmployerSocketGuide.js` (55) | Zero imports. |
| `firebase` dependency | Zero imports in `src/`. |
| `PendingActionBanner.jsx` | Used, but **renders `null` 100% of the time** in production (`pendingAction` never populated). Functionally dead. |
| `CountdownTimer` in lifecycle contexts | Same — no deadlines exist. |
| `socket.js` default export | The object is exported and never imported. |
| Unused imports | e.g. `Shield` imported in `PendingActionBanner.jsx` and never rendered; `useNavigate` in `DisputeCenter.jsx`; several `lucide-react` icons across dashboards. |

### Debug / temporary code
- `console.log` statements: ~25 in the backend (socket connect/disconnect logs every connection; cron logs; `📧 [DEV] OTP for …`), ~5 in the frontend.
- Comments indicating patch history rather than design: `"Fix 4: sends rejection email"`, `"IMPORTANT: Specific action routes MUST come before generic"`, `"legacy key kept for backward compat"`, `"oldest legacy alias"`, `"from INTEGRATION_GUIDE"` (×2 — referencing a document not in the repo).

### Not dead (checked and cleared)
- All 8 frontend components — used.
- All 14 frontend pages — routed and reachable.
- `utils/fixIndexes.js` — called from `server.js:118`.
- `utils/adminLog.js` — used in 9 places.
- `models/OffenceLog` — written by `penaltyEngine` (rarely) and read by `getDisputeDetail`.
- `models/AdminLog`, `HonourLog`, `Notification`, `Category`, `Geo` — all live.
- Every backend npm dependency except the frontend's `firebase` is genuinely required.

**Estimated dead/non-functional code: ~1,100 backend lines (≈18% of backend) + ~100 frontend lines + ~40 schema fields + 1 dependency.**

---

## 18. Unnecessary Feature/Code Audit

Distinguishing *dead* (unreferenced) from *unnecessary* (referenced but shouldn't exist):

| Item | Assessment |
|---|---|
| **`Job.workersNeeded`** | 🗑️ Unnecessary as-is. Implies multi-worker jobs; the schema has a single `worker` ObjectId. Either implement multi-worker properly or drop the field — currently it misleads employers into thinking they're hiring 5 people. |
| **4 aliases for "in progress"** (`WORK_IN_PROGRESS`/`ACTIVE`/`WORKING`) | 🗑️ Unnecessary complexity that **actively causes bugs** (§4.16, §4.23). Two of the three are never written yet are queried. |
| **`ATTENDANCE_STATUS` enum** | 🗑️ Never written. Redundant with `workLog[].dayStatus`. |
| **Five parallel payment representations** (§9.1) | 🗑️ Only one is needed. |
| **`Job.paymentConfirmedByEmployer/Worker` booleans** | ⚠️ Currently the *real* source of truth for hourly jobs, but conceptually redundant with `paymentStatus`. Keep for now; consolidate later. |
| **`utils/dropBadIndexes.js`** | 🗑️ Superseded by `fixIndexes.js`. |
| **`firebase` dependency** | 🗑️ Remove. |
| **Socket "Guide" files** | 🗑️ Should be markdown docs, not `.js` files that pretend to be code. |
| **`getMe` endpoint** | ✅ **Not** unnecessary — it's *underused*. Wiring it up fixes the stale-user bug (§6.3). |
| **The entire lifecycle/penalty/restriction subsystem** | ❓ **The key strategic question.** ~900 lines of thoughtfully-designed, non-functional code. It is *not* junk — it addresses real problems (§11.7, §11.8: jobs stuck forever, no no-show remedy). But it is currently pure liability: it misleads readers, bloats the schema, and produces UI (`PendingActionBanner`) that never renders. **Recommendation: do not delete — quarantine and schedule for proper activation** (see §26 Phase 3). Deleting it would throw away the correct solution to the platform's most damaging gap. |

---

## 19. Configuration Audit

### 19.1 Environment variables

| Variable | Used in | In `REQUIRED_ENV`? | Verdict |
|---|---|---|---|
| `MONGO_URI` | `server.js` | ✅ | ✅ |
| `JWT_SECRET` | `jwt.js`, `socketHandler.js` | ✅ | ✅ |
| `EMAIL_USER` | `emailOtp.js` (Brevo sender) | ✅ | 🟡 **Misleading name** — it's a sender address, not a login. |
| `BREVO_API_KEY` | `emailOtp.js` | ✅ | ✅ |
| **`JWT_REFRESH_SECRET`** | `jwt.js` | 🔴 **NO** | 🔴 **Unset ⇒ every login 500s.** |
| **`FRONTEND_URL`** | CORS, socket CORS, 8 email templates | 🔴 **NO** | 🔴 Unset ⇒ CORS silently defaults to `localhost:5173` ⇒ **the production frontend is fully blocked.** |
| **`NODE_ENV`** | `emailOtp.js` (dev-OTP bypass!), morgan | 🔴 **NO** | 🔴 **Unset ⇒ OTPs returned in API responses (S1).** |
| `ADMIN_EMAIL` | `seedAdmin`, dispute escalation | ❌ | 🟠 Unset ⇒ `Admin.findOne({email: undefined})` ⇒ admin creation with `email: undefined` ⇒ **unique-index failure or an unloggable admin.** |
| `ADMIN_PASSWORD` | `seedAdmin` | ❌ | 🟠 Unset ⇒ `Admin.create({password: undefined})` ⇒ validation error at boot (caught, logged, ignored) ⇒ **no admin exists.** |
| `PORT` | `server.js` | ❌ | ✅ Defaults to 5000. |
| `JOB_REQUEST_EXPIRY_MINUTES` | `sendJobRequest` | ❌ | ✅ Defaults to 10. 🟡 Duplicates the `JobRequest.expiresAt` schema default. |
| `DEFAULT_HOURLY_FALLBACK` | dead cron only | ❌ | 💤 Dead. |
| `VITE_API_URL` | frontend `AuthContext`, `socket.js`, `vite.config.js` | n/a | 🟡 Unset in production ⇒ **frontend calls `http://localhost:5000/api`** ⇒ total failure. Set via GitHub Actions secret for the Vercel build. |

**🔴 The `REQUIRED_ENV` gate gives a false sense of safety:** it validates 4 variables while **7 others can silently break or compromise production.** The three most dangerous omissions are `NODE_ENV` (auth bypass), `JWT_REFRESH_SECRET` (total login failure) and `FRONTEND_URL` (total CORS failure).

### 19.2 Missing files
- 🔴 **No `.env.example` anywhere.** A new developer (or a redeploy) has no manifest of required configuration. Given 13 variables with three silent-failure modes, this is a serious operational gap.
- ❌ No `.nvmrc` / `engines` field (CI uses Node 18; local dev unspecified; the sandbox here runs Node 22).
- ❌ No `.eslintrc`, `.prettierrc`, no editorconfig.
- ❌ No `CONTRIBUTING.md`, no `LICENSE` file (README claims MIT).

### 19.3 Frontend/backend contract mismatches
| Frontend expects | Backend exposes | Status |
|---|---|---|
| `GET /api/restrictions/status` | *(nothing — route unregistered)* | 🔴 **Mismatch** |
| `PATCH /jobs/:id/arrived` with `{gpsLat,gpsLng,gpsAccuracy}` | Endpoint exists; **body ignored** | 🟠 Silent mismatch |
| `POST /jobs/create` with `{jobSiteLat, jobSiteLng}` | Endpoint exists; **fields ignored** | 🟠 Silent mismatch |
| `job.pendingAction` (PendingActionBanner) | Field exists; **never populated** | 🟠 Silent mismatch |
| `worker.noShowCount` (AdminDisputePanel) | Field **not in schema** | 🟠 Silent mismatch |
| `res.data.pages` (search) vs `res.data.totalPages` (admin) | Both exist, inconsistently named | 🟡 |

### 19.4 Build & deploy
- **`vite.config.js`:** dev proxy `/api` → `VITE_API_URL` (with `/api` stripped). Correct. `rewrite: path => path` is a no-op — harmless.
- **`vercel.json`:** SPA rewrite to `index.html`. Correct.
- **`railway.json`:** builds and starts `mokama-backend`. Correct.
- **`.github/workflows/deploy.yml`:** 🟠 **Deploys to BOTH Render (via webhook) and, separately, `railway.json` targets Railway.** Two backend deployment targets configured simultaneously — unclear which is live. **If both are running, both run `cron/jobExpiry` ⇒ double honour penalties (§12.2).** Needs clarification.
- 🟠 **CI runs no tests, no lint, no build check on the backend, and no `npm audit`.** The frontend build is the only gate.
- 🟠 The workflow **does not deploy the frontend** — it builds it and stops (no Vercel action, no artifact upload). Vercel presumably deploys via its own Git integration, making the `build frontend` job a redundant (but useful) build check.
- 🟡 `npm install` (not `npm ci`) in CI → lockfile not respected → non-reproducible builds.

---

## 20. Performance Audit

| # | Issue | Impact | Location |
|---|---|---|---|
| P1 | **`triggerJobMatching` runs up to 3 unindexed `Worker.find()` queries** on every job creation. | Collection scans; degrades linearly with worker count. | `jobController.js:62-90` |
| P2 | **`JobRequest` expiry cron scans the collection every 2 minutes** (no index on `{status, expiresAt}`). | Constant background load. | `cron/jobExpiry.js:10` |
| P3 | **`Geo` has zero indexes**; `distinct()` scans on every registration form interaction. | 6 call sites × every page load. | `models/Geo.js` |
| P4 | **`getWorkerJobs`/`getEmployerJobs` return full documents** including unbounded `workLog[]` and `timeline[]`, with no projection and **no pagination**. | Payload grows without bound; a 30-day job carries 30 embedded logs. | `jobController.js` |
| P5 | **`DisputeCenter` fetches all jobs and filters client-side.** | O(all jobs) transfer per dashboard visit. | `DisputeCenter.jsx:172-179` |
| P6 | **`protect` does a DB lookup on every authenticated request.** | +1 query per request, no caching. | `middlewares/auth.js` |
| P7 | **Sequential awaits** where parallel is possible — e.g. `confirmHourlyPayReceived` awaits two `updateHonourScore` calls serially before a `Promise.all`. | Added latency on hot paths. | `jobController.js` |
| P8 | **`updateHonourScore` does find→modify→save** (2 round-trips) instead of one atomic `$inc`. | 2× queries + race. | `utils/honour.js` |
| P9 | **No caching layer** beyond the 60 s in-process admin stats cache (which is also per-instance and not invalidated by all mutations). | — | `adminController.js:15` |
| P10 | **Frontend: three 800-1000 line route components**, no code splitting, no `React.lazy`. Plus `firebase` (~1 MB) in the bundle. | Large initial bundle for a product targeting rural low-bandwidth users on cheap phones. **This is a product-market problem, not just a technical one.** | `App.jsx`, `package.json` |
| P11 | **No compression on the frontend build config**; no image optimisation (`public/logo.png` unoptimised). | — | — |
| P12 | **`admin` search uses unanchored `$regex`** on 3 fields — cannot use an index. | Scans on every admin search keystroke. | `adminController.js:47-51` |
| P13 | **Notification collection grows unbounded** (no TTL, only 30 ever read). | Storage + index growth. | `models/Notification.js` |
| P14 | **`Promise.allSettled` over all due jobs** in the dead cron — unbounded concurrency if revived. | Latent. | `jobLifecycle.js:379` |

**Positives:** `compression()` enabled; the 6 `Job` indexes are well-chosen; admin lists are paginated; `Promise.all` used correctly in ~12 places; the stats cache is a sensible pragmatic touch.

---

## 21. Scalability Audit

| Blocker | Severity | Detail |
|---|---|---|
| **In-memory OTP cache** | 🔴 | `utils/otpCache.js` is a process-local `Map`. **The application cannot run more than one instance** without OTP verification failing randomly (~50% on 2 instances). This is a hard horizontal-scaling blocker. Fix: Redis. |
| **In-memory socket map** | 🔴 | `userSocketMap` is process-local. Multi-instance ⇒ real-time events silently lost for users connected to another instance. Fix: `@socket.io/redis-adapter`. |
| **Unguarded crons** | 🔴 | No distributed lock. N instances ⇒ N× penalties, N× state transitions. Fix: a lock collection / `node-cron` on a single dedicated worker. |
| **In-process stats cache** | 🟡 | Inconsistent values across instances. |
| **No connection pool tuning** | 🟡 | Mongoose defaults (pool 100); no `maxPoolSize` per instance. |
| **Unbounded embedded arrays** | 🟡 | `workLog[]`, `timeline[]`, `adminNote` string. Long-running jobs grow documents indefinitely. |
| **No pagination on job lists** | 🟡 | `getWorkerJobs`/`getEmployerJobs` return everything. |
| **Email quota** | 🟠 | Brevo free tier (300/day) is exhausted by ~60 job posts. OTP delivery — the *auth* path — competes with marketing blasts for the same quota with no prioritisation. |
| **No queue** | 🟡 | Emails sent inline/fire-and-forget. No retry, no dead-letter. |
| **Stateless-ready otherwise** | ✅ | JWT auth (no server sessions), no local file storage, no sticky-session requirement other than sockets. |

**Verdict:** the system is currently **single-instance-only**. It will serve a pilot (hundreds of users) fine, and will fail non-deterministically the moment a second replica is added. Nothing here is hard to fix, but it must be fixed *before* scaling, not after.

---

## 22. Architecture Quality Score

### **5 / 10**

**What earns the points (+5):**
- Clean, conventional, immediately navigable folder structure (routes/controllers/models/middlewares/utils/services).
- Genuine separation between frontend and backend with a single, well-built API client.
- Middleware composition (`protect` → `requireRole` → `checkApproval`) is correct and consistently applied — **authorization is never accidentally omitted**, which is rare.
- Consistent response envelope.
- Real-time and REST coexist cleanly.
- No circular dependencies detected. (`server.js` → routes → controllers → models/utils is a clean DAG; the lazy `require()`s inside functions are a code smell but not a cycle.)
- The *intended* architecture visible in `lifecyclePolicies` / `actionOwnership` (policy layer + event-driven cron + indexed `nextActionAt`) is genuinely good design.

**What loses the points (-5):**
- **The intended architecture is not connected.** A well-designed policy/automation layer sits entirely bypassed. This is the defining architectural flaw: the codebase contains two architectures, and the wrong one is running.
- **No service layer.** Business logic lives in an 863-line controller.
- **God files** in both tiers: 4 files over 800 lines each in the frontend, `jobController.js` at 863.
- **Infrastructure mixed with business logic** — HTML email templates inline in controllers and route files (6 sites).
- **Route files containing controllers** (`routes/admin.js`).
- **No validation layer**, **no error-handling layer**, **no logging layer**.
- **Schema is a superset of reality** — 40+ fields describing a system that isn't running.
- **Naming inconsistency** — `checkRestriction.js` vs `checkRestrictions` require; `timeLog` vs `paymentVerification`; 3 aliases for one status; `pages` vs `totalPages`.
- **Lazy `require()` inside function bodies** in ~8 places (`routes/worker.js`, `routes/admin.js`, `adminController`, `authController`) — hides the dependency graph.
- **Zero tests** — so none of the above can be refactored safely.

**Interpretation:** this is not a badly-architected project; it is a **well-intentioned architecture that was half-installed**. The gap between the design in `utils/` and the reality in `controllers/` is the entire story.

---

## 23. Code Quality Scorecard

| Dimension | Score | Justification |
|---|---|---|
| **Architecture** | **5/10** | See §22. Good structure, right instincts, wrong wiring. |
| **Frontend quality** | **6/10** | Single API client, refresh-token queueing, clean components, consistent design system. Held back by 4 god-files (800-1050 lines), no code splitting, no reusable UI primitives, duplicated register/login pages, and a dead 1 MB dependency. |
| **Backend quality** | **5/10** | Correct middleware composition and consistent responses, but an 863-line god controller, business logic in routes, 48 copy-pasted catch blocks, inline email HTML, and ~18% dead code. |
| **Database design** | **4/10** | Reasonable model decomposition and genuinely good `Job` indexes. Undermined by: 4 fields written that don't exist in any schema, 40+ dead fields, duplicate field declarations, 3 aliases for one status, 5 representations of "paid", missing indexes on 3 hot paths, and no transactions. |
| **API design** | **6/10** | RESTful, correctly-versioned-by-prefix, consistent envelope, sensible verbs, complete authorization. Loses points for 1 phantom endpoint, 6 orphan endpoints, 2 duplicate pairs, inconsistent pagination naming, and everything-is-a-500. |
| **Security** | **5/10** | Genuinely strong foundations (helmet, sanitize, rate limits, short JWTs with rotation, bcrypt, OTP attempt-capping, no IDOR, no hardcoded secrets, no upload surface). Dragged down by 3 Criticals: the `NODE_ENV` OTP-disclosure path, unrate-limited admin login, and unvalidated `JWT_REFRESH_SECRET` — plus `err.message` leakage across 48 endpoints. |
| **Authentication** | **6/10** | The OTP cache design (TTL + attempt cap + single-use) is well done, and refresh rotation with re-validation is above average. Loses points for process-local OTP storage, `Math.random()`, no revocation, no admin refresh token, and enumeration. |
| **Error handling** | **2/10** | No global handler, no error classes, no status-code mapping, 48 duplicated catch blocks, external failures reported as 500, `err.message` exposed, 5 silently-swallowed catches (one of which concealed a whole broken feature), and unhandled floating promises that can crash Node. The weakest dimension. |
| **Code reuse** | **3/10** | 12 distinct duplication clusters (§16) totalling an estimated 1,500+ duplicated lines. Some good instincts exist (`PendingVerification` role prop, `DisputeCenter` shared component) — they just weren't applied consistently. |
| **Maintainability** | **4/10** | A new developer would spend days discovering that the lifecycle engine doesn't run. God files, dead code, phantom schema fields, and legacy status aliases all actively mislead. No tests to lean on. The README's thoroughness partially compensates — but it also documents features that don't work. |
| **Performance** | **5/10** | Good `Job` indexes, pagination on admin lists, a stats cache, `Promise.all` usage. Undercut by 3 unindexed hot paths, no projections, unbounded arrays, no code splitting, and a 1 MB dead dependency shipped to low-bandwidth users. |
| **Scalability** | **3/10** | Hard single-instance ceiling from three independent in-memory dependencies (OTP cache, socket map, unguarded crons). Everything else is stateless and ready. |
| **Documentation** | **6/10** | A genuinely substantial 25 KB README with setup, API reference, lifecycle and env tables — well above average. But it describes the *intended* system: it documents automated lifecycle, penalties and restrictions as working features. **Documentation that confidently describes non-functional behaviour is worse than none**, so this is capped at 6. Code comments are plentiful and often excellent (the `utils/` headers are exemplary) — but several describe code that never runs. |
| **Testing** | **0/10** | Zero tests. No framework, no fixtures, no CI test step, no manual test plan in the repo. |
| **Overall project health** | **5.5/10** | A real, working, demonstrable product with a coherent domain model and a strong admin tier — carrying roughly 1,100 lines of non-functional scaffolding, 3 critical security/config landmines, and 4 confirmed business-logic loopholes. **Solid pilot-stage software; not yet production-hardened.** |

---

## 24. Critical Issues

The complete 🔴 list, in the order they would hurt you.

| # | Issue | Location | Consequence |
|---|---|---|---|
| **C1** | **`NODE_ENV` may not be `production` on the live host** → `sendEmailOTP` short-circuits, returns `devOtp` in the HTTP response, and never emails. | `emailOtp.js:46-50`; `NODE_ENV` absent from `REQUIRED_ENV` | **Total authentication bypass** — anyone can log in as any user with only their mobile number. **Verify this immediately.** |
| **C2** | **No rate limit on `POST /auth/admin/login`.** | `routes/auth.js:31` | Brute-force of the only privileged account. |
| **C3** | **`JWT_REFRESH_SECRET` not validated at boot.** | `server.js:4-9` | If unset: every login/register returns 500. Total outage, no diagnostic. |
| **C4** | **`FRONTEND_URL` not validated at boot.** | `server.js:56` | If unset: CORS defaults to localhost ⇒ the production frontend is entirely blocked. |
| **C5** | **Lifecycle cron never started** (`startLifecycleCron` has no caller). | `server.js:41` | No booking auto-confirm, no no-show detection, no auto-completion, no dispute escalation. **Jobs get permanently stuck at 5 different stages.** |
| **C6** | **`setPendingAction` never called from `jobController`.** | `jobController.js` | `nextActionAt` always null ⇒ even a started cron would find nothing; `PendingActionBanner` and all countdowns render nothing. |
| **C7** | **`job.paymentVerification` does not exist** (real field: `timeLog`). | `models/Job.js` vs `jobLifecycle.js` ×12, `disputeController.js` ×3 | Hourly payment hold/release on disputes is a silent no-op; the cron would `TypeError` if revived. |
| **C8** | **`restrictions` not in the Worker/Employer schemas.** | `models/Worker.js`, `models/Employer.js` | Dispute restrictions are silently dropped — **the entire restriction feature is fictional**. |
| **C9** | **`routes/restrictions.js` unregistered + broken require path** (`checkRestrictions` vs `checkRestriction`). | `server.js`, `routes/restrictions.js:17` | Frontend `GET /restrictions/status` 404s on every dashboard load, swallowed by an empty catch. |
| **C10** | **Double-booking race** in `sendJobRequest` / `acceptJob` (read-then-write, no atomicity). | `jobController.js:197-220` | Two workers can be sent requests for one job; the second acceptance orphans the first worker. |
| **C11** | **A worker can accept a CANCELLED job** (dead `if` branch means pending requests are never expired; `acceptJob` doesn't check job status). | `jobController.cancelJob`, `acceptJob` | Cancelled jobs resurrect into ACCEPTED. |
| **C12** | **Payment-delay cron is not idempotent** — re-penalises the same employer hourly, forever. | `cron/jobExpiry.js:37-54` | −4 honour/hour indefinitely; 50→0 in ~13 hours from one stuck job. |
| **C13** | **Employers can set arbitrary pay amounts and hours** with no validation. | `logDayComplete`, `approveAndPayHourly` | Direct financial harm to workers; defeats the platform's core promise. |
| **C14** | **No employer remedy for a no-show.** `BOOKING_CONFIRMED` isn't a disputable status and no-show detection is dead. | `disputeController.raiseDispute`, dead cron | Employer is stranded with a stuck job and an unpunished worker. |
| **C15** | **`PAYMENT_STATUS`/`ATTENDANCE_STATUS` destructured from `models/Job` but never exported.** | `models/Job.js:293-294`, `jobLifecycle.js:19` | Latent `TypeError` blocking any cron revival. |
| **C16** | **No global error handler + floating promise rejections.** | `server.js`, `jobController` ×2 | Unhandled rejections crash Node by default; errors leak internals. |
| **C17** | **Single-instance ceiling** (OTP cache, socket map, unlocked crons all in-process). | `otpCache.js`, `socketHandler.js`, crons | Adding a replica breaks auth and doubles penalties. |
| **C18** | **Two backend deploy targets configured simultaneously** (Render webhook + `railway.json`). | `.github/workflows/deploy.yml`, `railway.json` | If both are live, both run the crons → double penalties (see C12/C17). **Needs confirmation.** |

---

## 25. Cleanup Priority Matrix

### P0 — Critical (must fix before ANY new development)

| Issue | Location | Impact | Risk of fixing | Recommended solution | Complexity | Depends on |
|---|---|---|---|---|---|---|
| **Verify `NODE_ENV=production` on the live host** | Render/Railway env | Auth bypass (C1) | None | Confirm the env var; then **remove the `devOtp` response field entirely** and gate the dev bypass on an explicit `ALLOW_DEV_OTP` flag instead of `NODE_ENV`. | XS | — |
| **Add `JWT_REFRESH_SECRET`, `FRONTEND_URL`, `NODE_ENV`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` to `REQUIRED_ENV`** | `server.js:4-9` | Prevents 3 silent-outage modes (C3, C4) | None | Extend the array; fail fast. | XS | — |
| **Create `.env.example`** | `mokama-backend/` | Operational safety | None | Document all 13 vars with descriptions. | XS | above |
| **Rate-limit admin login** | `routes/auth.js:31` | Brute-force (C2) | None | Apply a stricter limiter (e.g. 5/15min keyed on email+IP). | XS | — |
| **Fix the double-booking race** | `jobController.sendJobRequest`, `acceptJob` | Two workers on one job (C10) | Medium — changes the hot path | Replace read-then-write with atomic `findOneAndUpdate({_id, status: OPEN}, …)`; null result ⇒ 409. | S | — |
| **Fix cancel→accept resurrection** | `jobController.cancelJob`, `acceptJob` | Cancelled jobs revive (C11) | Low | Capture `wasRequestSent` **before** mutating status; add a job-status guard in `acceptJob`. | S | — |
| **Make the payment-delay cron idempotent** | `cron/jobExpiry.js:37` | Runaway penalties (C12) | Low | Write a `paymentDelayPenalisedAt` marker (or use `OffenceLog` with a cooldown) and exclude already-penalised jobs. | S | — |
| **Validate pay amounts and approved hours** | `logDayComplete`, `approveAndPayHourly` | Worker underpayment (C13) | Low | Bound `payAmount` to `job.wage` (allow ≥, require a note for <); bound `approvedHours` by `HOUR_ADJUSTMENT_THRESHOLD` around the clocked value; flag larger deltas for review. | S | — |
| **Add a global error handler + `asyncHandler`** | `server.js`, all controllers | Crash prevention, stops internal leakage (C16, S5) | Medium — touches every endpoint | Error classes + one middleware; migrate controllers incrementally. | M | — |
| **Add `.catch()` to floating `sendEmail` promises** | `jobController.js` ×2 | Prevents process crash | None | Two lines. | XS | — |
| **Decide the fate of the automation layer** | `cron/jobLifecycle.js` et al. | Unblocks everything else (C5-C9, C14, C15) | — | **Strategic decision required — see §26 Phase 3.** Do not delete. | — | your call |

### P1 — High (immediately after P0)

| Issue | Location | Impact | Risk | Solution | Complexity |
|---|---|---|---|---|---|
| Register `routes/restrictions.js` + fix the require path, **or** explicitly quarantine it | `server.js`, `routes/restrictions.js:17` | Stops a 404 on every dashboard load (C9) | Low | Either wire it up (requires the schema fix below) or remove the frontend call. | S |
| Add `restrictions` to the Worker/Employer schemas | `models/Worker.js`, `Employer.js` | Makes restrictions real (C8) | Low — additive, backward-compatible (defaults) | Add the sub-document with sensible defaults; then attach the 4 checker middlewares. | S |
| Rename `paymentVerification` → `timeLog` in all callers | `jobLifecycle.js` ×12, `disputeController.js` ×3 | Fixes hourly dispute holds (C7) | Low | Find/replace + verify. | S |
| Export `PAYMENT_STATUS` / `ATTENDANCE_STATUS` from `models/Job.js`; remove the local copies in `disputeController` | `models/Job.js`, `disputeController.js:21-37` | Removes a second source of truth (C15) | Low | 4 lines. | XS |
| Fix `.select('-otp -otpExpiry')` → `'-emailOtp -emailOtpExpiry'` | `routes/worker.js`, `routes/employer.js` | Stops OTP leakage (S8) | None | 2 lines. | XS |
| Add missing indexes | `Worker` (search/match), `JobRequest` (`{status, expiresAt}`), `Geo` (`{state, district}`) | Removes 3 collection-scan hot paths (P1-P3) | Low — index builds on a live DB should be backgrounded | Add to schemas. | S |
| Fix the `WORKING`/`ACTIVE` status queries | `routes/worker.js` ×2, `adminController.getDashboardStats` | Fixes broken dashboard widgets and stats (§4.16, §4.23) | Low | Use `WORK_IN_PROGRESS`; plan alias deprecation. | S |
| Make `updateHonourScore` atomic | `utils/honour.js` | Removes a lost-update race (§4.17) | Low | `findOneAndUpdate` with `$inc` + a clamping pipeline. | S |
| Escape regex input | `searchWorkers`, admin search | ReDoS (S7) | None | `escapeRegExp()` helper. | XS |
| Wire up `GET /auth/me` on app load | `AuthContext.jsx` | Fixes the stale approval-status bug (§6.3) | Low | Call on mount when a token exists. | S |
| Give admins a refresh token | `authController.adminLogin` | Stops 15-minute forced logouts (A6) | Low | Use `generateTokens`. | XS |
| Replace `Math.random()` OTP with `crypto.randomInt` | `emailOtp.js:44` | Predictability (A10) | None | One line. | XS |
| Return 503 (not 500) on Brevo failure, and add a request timeout | `emailOtp.js`, `authController` | Correct outage semantics (§13.1) | Low | Status change + `req.setTimeout`. | S |
| Move `seedAdmin`/`seedDefaults` out of `setTimeout` module-load hacks | `adminController.js:522`, `Category.js:41` | Removes double-seeding and connection races | Low | Await them explicitly after connect. | S |
| Remove the `firebase` dependency | `mokama-frontend/package.json` | ~1 MB off the bundle | None | `npm uninstall firebase`. | XS |
| Clarify the deployment target (Render vs Railway) | CI + `railway.json` | Prevents double cron execution (C18) | — | Pick one; remove the other. | XS |

### P2 — Medium (during the cleanup/refactor phase)

| Issue | Impact | Complexity |
|---|---|---|
| Introduce a validation layer (Zod/Joi) at route boundaries, starting with `createJob` | Closes S12 and most 500s | M |
| Extract `middlewares/jobOwnership.js` (removes 16 duplicated checks + 16 redundant queries) | §16.9 | M |
| Extract `utils/emailTemplates.js` (6 inline sites, ~350 lines) | §16.8 | M |
| Consolidate the two employer-registration pages | §16.1 | M |
| Consolidate `WorkerLogin`/`EmployerLogin` | §16.4 | S |
| Move the 6 inline handlers from `routes/admin.js` into `adminController.js`; delete the two dead duplicates | §16.2 | M |
| Split the 4 frontend god-files into feature folders; add `React.lazy` code splitting | §6.1, P10 | L |
| Extract shared UI primitives (StatCard, JobCard, StatusPill, Modal, EmptyState) + a `useApi` hook | §16.11 | M |
| Wire up the 5 unused notification helpers | §4.21 | S |
| Add projections + pagination to `getWorkerJobs`/`getEmployerJobs` | P4 | S |
| Replace the deprecated `xss-clean` | S6 | S |
| Add a structured logger (pino) with request IDs | §15.3 | M |
| Add an `activeJobs` reconciliation job and clamp at zero | §11.3 | S |
| Server-side dispute filtering for `DisputeCenter` | P5 | S |
| Make dispute resolution use the computed `adjustments` instead of blanket `DISPUTE_ABUSE` | §11.5 | S |
| Add a TTL index to `Notification` | P13 | XS |
| Fix the duplicate/unprotected `/employer/dashboard/create-job` route | §6.5 | XS |
| Remove the duplicate timestamp declarations in `models/Job.js` | §9.1 | XS |
| Delete `utils/dropBadIndexes.js` and the two socket "Guide" files | §17 | XS |
| Add `npm ci`, lint, `npm audit` and a backend build check to CI | §19.4 | S |
| Add ESLint + Prettier + a `.nvmrc` | §19.2 | S |
| Standardise pagination field names (`totalPages` everywhere) | §8 | S |

### P3 — Low (later)

| Issue | Complexity |
|---|---|
| Introduce a test suite (start with auth + job lifecycle integration tests) — **arguably belongs in P1, but listed here because it depends on the refactor landing first** | L |
| Move OTP cache + socket map to Redis; add a distributed cron lock (prerequisite for any scaling) | L |
| Refactor `authController` into a role-parameterised factory (§16.3) | M |
| Timezone-correct all date maths (§11.10) | M |
| Deprecate and migrate the `WORKING`/`ACTIVE` status aliases | M |
| Remove the ~40 dead `Job` schema fields (**only after** the automation decision) | M |
| Consolidate the five payment representations | L |
| Token revocation / blocklist | M |
| Add an unsubscribe link + bounce handling to marketing emails | S |
| Add a 404 page | XS |
| Reconcile the README with actual behaviour | S |
| Add an email queue with retry/backoff | M |
| Optimise `public/logo.png` | XS |

---

## 26. Recommended Refactoring Plan

**Sequenced so that each phase is independently shippable and reversible.** No phase begins until the previous one is verified.

### Phase 0 — Stop the bleeding (½ day, zero code risk)
1. Verify `NODE_ENV=production` on the live backend. **Do this first, today.**
2. Verify `JWT_REFRESH_SECRET` and `FRONTEND_URL` are set.
3. Confirm which platform is actually serving the backend (Render or Railway); shut down the other.
4. Extend `REQUIRED_ENV`; add `.env.example`.
5. Add the admin-login rate limiter.
6. Add `.catch()` to the two floating email promises.

### Phase 1 — Fix confirmed correctness bugs (2-3 days)
7. Atomic `findOneAndUpdate` for `sendJobRequest` and `acceptJob`.
8. Fix cancel→accept resurrection.
9. Idempotent payment-delay cron.
10. Pay-amount and approved-hours validation.
11. Fix the OTP-leaking `.select()` on both profile endpoints.
12. Fix the `WORKING`/`ACTIVE` status queries.
13. Atomic honour-score updates.
14. Escape regex inputs.
15. Admin refresh token; `crypto.randomInt` OTP.
**Gate:** manual end-to-end walkthrough of both job types + dispute, worker and employer, before proceeding.

### Phase 2 — Establish the missing foundations (3-5 days)
16. `AppError` + `asyncHandler` + global error middleware; migrate all 48 catch blocks.
17. Zod validation at route boundaries (job creation first, then auth, then payments).
18. `middlewares/jobOwnership.js`.
19. `utils/emailTemplates.js`.
20. pino structured logging with request IDs.
21. Missing indexes (backgrounded).
22. Wire `GET /auth/me`; remove the `firebase` dependency.
**Gate:** these are the prerequisites that make everything after this safe.

### Phase 3 — Resolve the automation layer (the strategic decision)
**Present two options; do not proceed without an explicit choice.**

**Option A — Activate it (recommended, ~1 week).** The dead code solves the platform's most damaging gaps (§11.7, §11.8: jobs stuck forever, no no-show remedy). Steps:
   a. Export `PAYMENT_STATUS`/`ATTENDANCE_STATUS` from `models/Job.js`.
   b. Rename all `paymentVerification` references to `timeLog`.
   c. Add `restrictions` to the Worker/Employer schemas; attach the checker middlewares; register `routes/restrictions.js` (fixing the require path).
   d. Insert `setPendingAction()` calls at all 8 transitions in `jobController`.
   e. Persist `jobSiteLat/Lng` in `createJob`; read GPS in `markArrived` and call `validateArrivalGPS`.
   f. Dedupe `generateWorkLog` into `utils/workLog.js`.
   g. Add a distributed cron lock.
   h. **Test each handler in isolation against a seeded database before enabling.**
   i. Enable `startLifecycleCron()` in `server.js` behind a feature flag; roll out with monitoring.

**Option B — Quarantine it (~1 day).** Move `jobLifecycle.js`, `actionOwnership.js`, `penaltyEngine.js`, the fraud half of `lifecyclePolicies.js`, `checkRestriction.js` and `routes/restrictions.js` into `_archive/` with a README explaining their state; strip the ~40 dead `Job` fields; remove `PendingActionBanner`; remove the frontend restriction call. **Then you must separately solve no-show handling and stuck jobs**, because those problems don't go away.

**My recommendation: Option A.** The code is largely correct in design and roughly 80% of the way there; the defects are wiring errors, not logic errors. Option B discards a working solution to a problem you will have to solve anyway — but Option A must not be attempted before Phase 2, because activating automation without an error-handling layer and tests would be genuinely dangerous (it moves money-adjacent state automatically).

### Phase 4 — Deduplicate and decompose (1-2 weeks)
23. Consolidate the employer registration pages and the login pages.
24. Move the inline admin handlers into the controller; delete the two dead duplicates.
25. Split the 4 frontend god-files; add code splitting.
26. Extract shared UI primitives + `useApi`.
27. Wire up the 5 unused notification helpers.
28. Add projections and pagination to the job list endpoints.

### Phase 5 — Harden for scale (1 week, only when needed)
29. Redis for OTP + socket adapter; distributed cron lock.
30. Email queue with retry/backoff and OTP prioritisation over marketing.
31. Token revocation.
32. Timezone correctness.
33. Schema cleanup (drop dead fields, deprecate status aliases).

### Cross-cutting, starting in Phase 2
34. **Tests.** Vitest/Jest + supertest + mongodb-memory-server. Priority order: auth flows → job state transitions → dispute resolution → cron handlers. Target the ~15 highest-risk paths first. Without these, Phases 3-5 carry real regression risk.

---

## 27. Features to KEEP (do not refactor)

**Principle applied: stability over theoretical elegance.** These work, are used, and touching them buys nothing.

| Keep | Why |
|---|---|
| **The OTP cache design** (`utils/otpCache.js`) | TTL + attempt cap + single-use consumption is correct and well-implemented. Only the *storage backend* needs to change (Redis), and only when scaling. Don't touch the logic. |
| **`middlewares/auth.js`** (`protect` / `requireRole`) | Simple, correct, consistently applied, no bypasses found. Add an `isDeleted` check; change nothing else. |
| **`checkApproval` middleware** | Small, correct, well-scoped. |
| **The `{success, message, ...}` response envelope** | Consistent across ~95% of endpoints and relied upon by the whole frontend. Keep it; don't switch to a new convention mid-project. |
| **The frontend axios client + refresh interceptor** | The `failedQueue` implementation is correct and handles refresh stampedes properly. Genuinely good code. |
| **`AuthContext`** | Right-sized for this app. Do **not** introduce Redux/Zustand. |
| **The Socket.IO layer** | JWT-authed, correctly targeted, gracefully degrading. Only the storage of `userSocketMap` needs to change for scale. |
| **The entire admin dashboard and its endpoints** | The most complete, most reliable part of the product. Every action is audit-logged. Leave it alone (beyond moving inline handlers to the controller in P2, which is behaviour-preserving). |
| **The Honour Score model and `HonourLog`** | Simple, effective, auditable. Only the atomicity of the update needs fixing. |
| **The Geo model and cascading dropdown UX** | Works well; just add indexes. |
| **`services/notificationService.js`** | The design is right; it just needs its unused helpers called. |
| **The `Job` indexes** | Well-chosen. Keep all six, including `{nextActionAt, status}` (needed if Phase 3 Option A proceeds). |
| **`utils/lifecyclePolicies.POLICIES`** | A genuine single source of truth for timeouts. Keep even if the cron stays dormant. |
| **The two-job-type model** (`per_day` / `per_hour`) | Correctly reflects the real-world domain. Both flows work. Don't unify them. |
| **The dark-theme design system** | Consistent, distinctive, complete. No redesign. |
| **`DisputeCenter.jsx` and `PendingVerification.jsx`** | Already role-parameterised — these are the *pattern* the duplicated pages should follow, not candidates for change. |
| **`server.js` middleware ordering** | helmet → cors → compression → morgan → body parsers → sanitize → xss → rate limit → routes → 404 is correct. Only swap `xss-clean` for a maintained equivalent. |
| **The fail-fast Mongo connect + `process.exit(1)`** | Correct behaviour for a container platform. |
| **The README** | Keep and *correct* it — don't rewrite it. Its structure and depth are an asset. |

---

## 28. Features to FIX

Ordered by business impact.

| Fix | Why it matters |
|---|---|
| **1. `NODE_ENV` / OTP disclosure** | Potential total auth bypass. Verify today. |
| **2. Admin login rate limiting** | The single privileged credential is brute-forceable. |
| **3. Env validation (`JWT_REFRESH_SECRET`, `FRONTEND_URL`, `NODE_ENV`, `ADMIN_*`)** | Three distinct silent-total-outage modes. |
| **4. Double-booking race** | Two workers promised one job destroys trust on both sides — the platform's core value proposition. |
| **5. Cancelled jobs can be accepted** | A worker travels to a job that was cancelled. Real-world harm to the most vulnerable user. |
| **6. Unvalidated pay amounts / hours** | Employers can underpay arbitrarily. Directly contradicts "Where Work Meets Trust". |
| **7. Runaway payment-delay penalties** | Destroys legitimate employers' scores through no fault of their own. |
| **8. No no-show remedy + jobs stuck forever** | The employer has no in-app recourse; the job never resolves. The most common real-world failure mode with no handling at all. |
| **9. Restrictions are fictional** | Disputed users are told (by email) they are restricted; they are not. Both a trust and a safety issue. |
| **10. Disputes never escalate** | The 72-hour SLA promised in the dispute email is not enforced by anything. |
| **11. Hourly dispute payment hold is a no-op** | Money-adjacent state is not actually frozen for per-hour jobs. |
| **12. `GET /restrictions/status` 404** | A broken request on every dashboard load. |
| **13. OTP leakage on profile update** | Sensitive credential material returned to the client. |
| **14. Stale user state (`/auth/me` unused)** | Approved users keep seeing "pending" until they log out and back in — a confusing first impression at the exact moment of activation. |
| **15. Broken dashboard widgets** (`WORKING` status queries) | The worker's "active job" card and admin's `activeJobs` stat are wrong. |
| **16. Admins logged out every 15 minutes** | Makes the admin console painful to use. |
| **17. No global error handler + floating promises** | Can crash the Node process; leaks internals on every error. |
| **18. GPS captured and discarded** (both job site and arrival) | The anti-fraud feature users are being asked to grant location permission for does nothing. Arguably a privacy issue: collecting data you don't use. |
| **19. `activeJobs` drifts negative** | Employer dashboard shows nonsense numbers. |
| **20. Dispute penalises the winner equally** | Actively unjust; discourages legitimate dispute use. |

---

## 29. Features to REMOVE

**Only items verified as unreferenced or actively harmful. Nothing here has been removed — these are recommendations.**

### Safe to remove now (zero references, zero risk)
| Item | Verification |
|---|---|
| `mokama-frontend` dependency **`firebase`** | Zero imports in `src/`. ~1 MB bundle reduction. |
| `src/socket/WorkerSocketGuide.js`, `src/socket/EmployerSocketGuide.js` | Zero imports. Convert to markdown docs if the content is valuable. |
| `mokama-backend/utils/dropBadIndexes.js` | Zero imports; superseded by `fixIndexes.js`. |
| `adminController.forceCloseJob` | Imported but never routed; an inline handler is used instead. |
| `adminController.restoreUser` | Imported but never routed; an inline handler is used instead. |
| `utils/otpCache.del`, `.has` | Exported, zero callers. |
| `jobController.notifyBoth` | Defined, zero callers. |
| `disputeController`'s local `adjustments` variable and unused `POLICIES` import | Computed/imported and never used. |
| Duplicate timestamp declarations in `models/Job.js` (4 fields declared twice) | Mongoose ignores the first set. |
| `JobRequest.workerNote`, `Worker.pendingJobs` | Never read or written. |
| `HONOUR_EVENTS.REQUEST_IGNORED` | Never dispatched. |
| The duplicate `/employer/dashboard/create-job` route in `App.jsx:57` | Also unprotected — removing it fixes a security nit and a duplicate route at once. |
| `socket.join(userId)` | Creates a room nothing emits to. |
| ~15 unused imports across frontend components | Verified per-file. |

### Remove only AFTER the Phase 3 decision
| Item | Condition |
|---|---|
| `Worker.emailOtp` / `emailOtpExpiry`, `Employer.emailOtp` / `emailOtpExpiry` | Superseded by `otpCache`. Safe to drop, but requires confirming no legacy documents depend on them and updating the 6 `.select()` calls that reference them. |
| The ~40 dead `Job` fields (`pendingAction`, `nextActionAt`, `attendanceStatus`, GPS/fraud fields, auto-flags, `timeLog` review fields) | **Keep if Option A.** Remove only under Option B. |
| `cron/jobLifecycle.js`, `utils/actionOwnership.js`, `utils/penaltyEngine.js`, `middlewares/checkRestriction.js`, `routes/restrictions.js`, the fraud half of `lifecyclePolicies.js` | **Keep and activate if Option A.** Archive under Option B. **Do not delete outright under either option** — this is ~900 lines of the correct solution to §11.7/§11.8. |
| `JOB_STATUS.WORKING`, `.ACTIVE` aliases | Requires a data migration for any existing documents using them. Deprecate first, remove later. |
| `Job.workersNeeded` | Remove, **or** implement multi-worker jobs. Currently it misleads employers. Product decision. |

### Do NOT remove (checked and cleared, despite appearances)
- `seedGeo.js` — a legitimate one-off seeding script (939 lines of data). Not wired into npm scripts, but documented in the README. **Keep.**
- `utils/fixIndexes.js` — actively called from `server.js:118`.
- `models/OffenceLog` — written (rarely) by `penaltyEngine` and read by `getDisputeDetail`. Becomes important under Option A.
- `GET /auth/me` — unused but should be **adopted**, not removed.
- `GET /api/health` — no frontend consumer, but essential for platform health checks.
- `PATCH /notifications/:id/read` — unused but a reasonable API to keep.
- All 8 frontend components — every one is imported.

---

## 30. Features to DEFER

Things that are genuinely imperfect but where the cost or risk of changing them now exceeds the benefit.

| Defer | Reason |
|---|---|
| **Refactoring `authController` into a role factory** (§16.3) | ~200 duplicated lines, but this is the authentication path. **Do not touch it without tests.** The duplication is stable and currently harmless (beyond A10, which should be fixed in place). |
| **Splitting the frontend god-files** | 4 files, ~3,700 lines. High effort, purely internal benefit, zero user-visible change, meaningful regression risk. Do it in Phase 4, after correctness is settled. |
| **Migrating to Redis** | Only necessary at >1 instance. Premature until traffic justifies it. Know it's a hard blocker; don't pay for it yet. |
| **Consolidating the five payment representations** | Conceptually correct to do, but it touches every payment code path — the highest-risk area in the system. Defer until tests exist. |
| **Timezone correctness** | A real latent bug, but it only manifests for shifts starting before 05:30 IST. Needs a considered design (store the job's timezone? assume IST?), not a quick patch. |
| **Removing the `WORKING`/`ACTIVE` aliases** | Requires a data migration. Fix the *queries* now (P1); remove the *aliases* later. |
| **Multi-worker jobs (`workersNeeded`)** | A product decision, not a cleanup task. |
| **TypeScript migration** | Would catch several of the bugs in this report (`paymentVerification`, `restrictions`, missing exports) at compile time — genuinely valuable — but a full migration now would stall everything. Consider `checkJs` with JSDoc as a cheap middle path later. |
| **Replacing Brevo / adding an SMS channel** | The current integration works; the failure modes are fixable in place (retry, timeout, 503). Adding SMS is a *feature*, not a cleanup. |
| **Payment gateway integration** | Explicitly out of scope for cleanup. See §31. |
| **Rewriting the README** | Correct the inaccurate claims (P2); don't rewrite the structure. |
| **Any new feature at all** | Until P0 is complete. |

---

## 31. Recommended Next Features

**Derived strictly from the gaps this audit found — not from generic marketplace ideas.** Each is justified by a specific finding above.

### Tier 1 — Complete the existing user journey (build these first)

**1. Worker job browsing / discovery** — *the largest functional gap (§4.10).*
Workers currently cannot see any job they haven't been directly invited to. The marketplace is employer-push-only. Needs: `GET /jobs/open` (filtered by worker type, block/district, availability, honour threshold) plus a browse UI and a worker-initiated "apply" flow (the mirror of `sendJobRequest`).
*Why now:* every other feature assumes a two-sided market that doesn't currently exist on the worker side. **This is the single highest-value addition.**

**2. Job lifecycle automation (activate the dead engine)** — *§11.7, §11.8, Phase 3 Option A.*
Not a new feature — the completion of an existing one. Delivers no-show detection, auto-confirmation at 5 stalling points, dispute escalation, and progressive penalties.
*Why now:* jobs currently get permanently stuck at five different stages with no remedy. This is the difference between a demo and an operable platform.

**3. Employer no-show remedy** — *§11.7.*
Even before full automation: allow disputes from `BOOKING_CONFIRMED`, add an explicit "worker did not arrive" action that releases the job back to `OPEN` and logs an offence.
*Why now:* the most common real-world failure has zero in-app handling today.

**4. Job editing and re-posting** — *§11 table.*
There is no update-job endpoint at all. An employer who mistypes the wage must cancel and recreate (losing the job history). Needs `PATCH /jobs/:id` restricted to `OPEN` status and to non-critical fields.

### Tier 2 — Close the trust gaps this audit exposed

**5. Pay-amount enforcement and transparency** — *§11.4, C13.*
Bound the released amount to the agreed wage; require an explicit reason + worker acknowledgement for any reduction; surface the agreed-vs-paid delta in the UI and to the admin.
*Why:* the platform's stated purpose is fair pay; that is currently unenforced.

**6. Real GPS attendance verification** — *§4.28, §19.3.*
Persist `jobSiteLat/Lng` on creation, read the worker's GPS on arrival, run the already-written `validateArrivalGPS`, and show employers a "verified on site" badge.
*Why:* the code is written, the UI already requests location permission, and the data is currently discarded — you are collecting location data for no benefit, which is both wasteful and a privacy concern.

**7. Complete the notification coverage** — *§4.21.*
Five of eight notification types are never emitted; offline users have no record of payment releases or work events. Add persistent notifications for every socket event.

**8. Account recovery** — *A15.*
Email is the sole authentication factor; a worker who loses email access is permanently locked out. Needs an admin-assisted recovery path at minimum (a worker with a lost email cannot self-serve).
*Why:* target users frequently change or lose email access. This will become a support burden fast.

### Tier 3 — Once the above are stable

**9. SMS OTP as a fallback channel** — mobile is the primary identity but email is the only channel. Rural users often have a phone number and no reliable email. Also mitigates the Brevo single-point-of-failure (§13.1).

**10. Worker ratings/reviews distinct from the Honour Score** — the Honour Score currently conflates behaviour (responsiveness, punctuality) with work quality. Employers have no way to record "good work". A separate per-job rating would make the score meaningful for hiring decisions.

**11. Multi-worker jobs** — `workersNeeded` already exists and is a lie (§18). Construction and farm work are inherently multi-worker; this is a real domain requirement, not a nice-to-have. Requires a schema change from `worker: ObjectId` to a `workers: [{worker, status, workLog}]` array — significant, hence Tier 3.

**12. Admin analytics** — the admin console reports counts but not outcomes: completion rate, average time-to-fill, dispute rate by category, no-show rate by district. Needed to actually operate the platform.

**13. In-app messaging between matched parties** — currently the only contact channel is the phone number exposed in job detail. A logged channel would also provide dispute evidence.

### Explicitly NOT recommended yet
- **Payment gateway / escrow.** MoKama currently does not touch money (§13.4) — all payment is off-platform with in-app confirmation. Adding real money movement before the state machine is reliable (Phase 3), the pay amounts are validated (#5), and disputes actually restrict accounts (§4.20) would be **dangerous**. Revisit after Tier 1 and 2.
- **Mobile app.** The web app isn't code-split and ships a dead 1 MB dependency; fix the web performance for low-end devices first.
- **Multi-language / i18n.** Valuable for the target audience, but pointless while core flows are broken.
- **AI matching.** The existing geo-tiered matcher is adequate and unindexed; optimise before replacing.

---

## 32. Final Project Health Assessment

### Overall: **5.5 / 10 — "Working product, unfinished platform"**

MoKama is a real, functioning application. A worker can register, be approved, receive a job request, accept it, work, and be paid — and every step of that is genuinely wired from React through Express to MongoDB and back, with real-time updates. The domain model is thoughtful and reflects actual knowledge of daily-wage work (per-day vs per-hour, working days, shifts, report times, block-level geography). The admin console is complete and auditable. The security foundations are meaningfully better than typical for this stage.

It is not, however, a finished platform, and the gap is specific rather than diffuse: **the project contains a second, more ambitious version of itself that was never connected.** The lifecycle automation, the penalty engine, the restriction system, and the anti-fraud layer are all designed, written, and inert. Roughly 900 lines of good code sit behind four small wiring errors — an uncalled function, an unregistered route, a misnamed field, and a missing schema block. That inertness is invisible from the UI (banners silently render nothing, requests silently 404 into empty catch blocks), which is precisely why it survived to this point.

The consequences are concrete rather than theoretical. Jobs stall permanently at five distinct stages with no automated resolution. An employer whose worker never shows up has no remedy in the product. Two workers can be promised the same job. A cancelled job can be accepted. An employer can pay ₹1 for a ₹500 day. Users are emailed that their account is restricted when it isn't. None of these are edge cases — they are the ordinary failure modes of a labour marketplace.

Alongside that sit three configuration landmines that could each cause a production incident today, the most serious being that if `NODE_ENV` is not explicitly set to `production` on the live host, the API returns OTPs directly in its responses — a complete authentication bypass. **That single check should be performed before anything else in this report is acted on.**

**What this codebase has going for it:** a coherent domain model, a working core flow, complete and correctly-applied authorization, a genuinely good frontend API client, a strong admin tier, real-time infrastructure that works, and — importantly — a *correct design* for the automation it's missing. The hard thinking has largely been done. What remains is connection, validation, and verification.

**What it most needs, in order:** verify the environment, fix the four confirmed business-logic loopholes, build the error-handling and validation layers that don't exist, then make a deliberate decision about the automation layer and execute it properly with tests. Only then should new features begin — and the first of those should be worker-side job browsing, because a marketplace where one side cannot browse is not yet a marketplace.

**Bottom line:** this is a strong pilot-stage codebase roughly six to eight focused engineering weeks away from being production-ready. The problems are numerous but almost entirely *known*, *localised*, and *fixable* — there is no architectural dead end here, no rewrite required, and nothing that demands throwing work away. That is a considerably better position than the raw defect count suggests.

---

## Appendix A — Audit Method & Confidence

- **Every file** in `mokama-backend/` and `mokama-frontend/src/` was read (excluding `seedGeo.js`'s 900 lines of geographic data, which were sampled).
- **Reference-checking:** every "dead" or "unused" claim was verified with repository-wide `grep` for the identifier before being reported. Nothing is listed on suspicion.
- **Contract verification:** all 60+ frontend `api.*()` call sites were extracted and matched one-by-one against the registered route table.
- **Schema verification:** every field written by controllers/crons was checked against the corresponding Mongoose schema — this is how findings #3 and #4 were identified.
- **Not performed:** runtime execution (no database or environment credentials available), dependency CVE scanning (no `npm audit` run — no `node_modules` installed), load testing, and penetration testing. Findings marked 🔴/🟠 are derived from static analysis and code reading.

**Confidence levels:**
- **Confirmed** (traced in code, unambiguous): findings C5–C11, C15, all §17 dead-code items, all §16 duplications, all §8 contract mismatches, §4.20, §4.30, §11.1, §11.2, §11.5, §11.7.
- **High confidence, environment-dependent** (correct code reading; actual impact depends on deployment configuration this audit cannot inspect): C1, C3, C4, C18 — **these require your verification of the live environment.**
- **Potential risk** (correct analysis, real-world impact depends on load/concurrency): C10 and C12's severity, all §21 scalability items, §20 performance items, the ReDoS vector.

**No project files were created, modified, deleted, renamed, or refactored during this audit.** The sole addition to the repository is this document, `AUDIT_REPORT.md`.

---

*End of audit. Awaiting your review and instruction before any cleanup or implementation work begins.*
