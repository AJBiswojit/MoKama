# MoKama Backend — Phase 1 Test Suite

Minimum test setup created for Phase 1 (business-logic stabilization). Jest +
supertest against the real routes/controllers/models.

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
  invoked directly by the payment-delay idempotency tests). The lifecycle
  engine (`cron/jobLifecycle.js` / `startLifecycleCron`) is never loaded.
- The pre-existing module-load seed timers (`models/Category.js` @3s,
  `controllers/adminController.js` seedAdmin @5s) are allowed to complete
  before each file disconnects (see `tests/setup.js`).

## Coverage (Phase 1)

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
