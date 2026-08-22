# MoKama Backend — Test Suite

Jest + supertest against the real routes/controllers/models, backed by
`mongodb-memory-server` (a real, throwaway mongod — never a mock).

## Running

```bash
cd mokama-backend
npm test
```

Two modes:

1. **Default** — `mongodb-memory-server` downloads and starts a throwaway
   mongod automatically (works on any machine/CI with internet access).
2. **External mongod** — if `MONGO_TEST_URI` is set, every test file connects
   to that server with its own isolated database name:

   ```bash
   MONGO_TEST_URI=mongodb://127.0.0.1:27017 npm test
   ```

Each test file gets a fresh database; no state leaks between files.

## Notes

- `NODE_ENV=test` is forced in `tests/setup.js`. Effects: email sending takes
  the dev path (no Brevo calls; OTPs returned as `devOtp`), and the
  `cron/jobExpiry.js` schedules are NOT started (its handler functions are
  invoked directly by the expiration tests). The lifecycle engine
  (`cron/jobLifecycle.js` / `startLifecycleCron`) is never loaded.
- Phase 2 removed the module-load seed timers (`models/Category.js` @3s,
  `controllers/adminController.js` seedAdmin @5s). Importing those modules no
  longer performs any delayed DB write; seeding is explicit (called from
  `server.js` after the MongoDB connection succeeds). No settle-wait is needed.

## Coverage

### Phase 1 (business-logic stabilisation)

| Area | File(s) |
|---|---|
| OTP generation (crypto.randomInt), regex escaping | `otp.security.unit.test.js` |
| Worker/employer/admin auth, admin refresh, attempt limits | `auth.test.js` |
| Double-booking race, cancel→accept resurrection | `jobRequest.test.js` |
| payAmount / approvedHours validation, penalty idempotency | `payment.test.js` |
| Honour Score atomicity + boundaries | `honour.test.js` |
| OTP field leakage (profile endpoints) | `profile.security.test.js` |
| WORKING/ACTIVE status query fixes | `dashboard.status.test.js`, `admin.stats.test.js` |
| Search regex metacharacter input | `search.test.js` |
| End-to-end worker / employer / admin regression flows | `regression.flows.test.js` |

## CI

The intended CI is a GitHub Actions job that runs `npm ci` + `npm test` (plus an
informational `npm audit`) on push/PR. It was **not** pushed in Phase 2 because
the repository's GitHub App token lacks the `workflows` permission needed to
write `.github/workflows/` (the same limitation reported in Phase 1). The suite
runs locally via `npm test`; a `workflows`-permission token (or a maintainer
push) is required to add the CI file.

### Phase 2 (engineering foundations)

| Area | File(s) |
|---|---|
| `expireJobRequests` state race (atomic, conditional reopen) | `expiration.test.js` |
| `AppError` / `asyncHandler` / global error middleware | `errorHandling.test.js` |
| Zod request validation (job, auth, payment) | `validation.test.js` |
| Centralised job ownership (`loadJob` + `requireJob*`) | `jobOwnership.test.js` |
| `Employer.activeJobs` counter correctness | `activeJobs.test.js` |
| Job-list projection + pagination | `pagination.test.js` |
| Structured logging (pino redaction, error-logging) | `logging.test.js` |
| Seed-timer test pollution removal | `seeding.test.js` |
