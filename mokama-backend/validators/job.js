/**
 * validators/job.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Zod schemas for job-related write endpoints (Phase 2 task 2.3, priority 1).
 *
 * Only *existing* business rules are enforced — no new product rules:
 *   • wage            > 0 (negative / zero are invalid)
 *   • jobType         per_day | per_hour
 *   • startDate       a parseable date
 *   • numberOfDays    positive integer (bounded so "9999 days" is rejected)
 *   • workersNeeded   positive integer
 *   • address         non-empty (malformed location)
 *   • pincode         6 digits
 *   • times           HH:MM 24h (impossible time)
 *   • workingDays     valid day codes
 *
 * `.passthrough()` keeps every other field (workerTypeName, description,
 * state/district/block, etc.) untouched so the existing controller contract
 * is preserved.
 */
const { z } = require('zod');

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const PINCODE = /^\d{6}$/;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const validDate = z.union([z.string(), z.date()])
  .refine(v => !Number.isNaN(new Date(v).getTime()), { message: 'must be a valid date' });

const hhmm = (label) =>
  z.string().regex(HHMM, { message: `${label} must be a 24-hour time in HH:MM format` });

const jobCreationSchema = z.object({
  title:       z.string().trim().min(1, 'Job title is required'),
  jobType:     z.enum(['per_day', 'per_hour'], { message: 'jobType must be "per_day" or "per_hour"' }),
  wage:        z.coerce.number({ message: 'wage must be a number' }).positive('wage must be a positive number'),
  startDate:   validDate,
  address:     z.string().trim().min(1, 'address is required'),
  pincode:     z.string().trim().regex(PINCODE, 'pincode must be a 6-digit number'),
  numberOfDays:  z.coerce.number().int('numberOfDays must be a whole number').min(1, 'numberOfDays must be at least 1').max(365, 'numberOfDays cannot exceed 365').optional(),
  workersNeeded: z.coerce.number().int('workersNeeded must be a whole number').min(1, 'workersNeeded must be at least 1').max(100, 'workersNeeded cannot exceed 100').optional(),
  reportTime:       hhmm('reportTime').optional().or(z.literal('')),
  arrivalTime:      hhmm('arrivalTime').optional().or(z.literal('')),
  customShiftStart: hhmm('customShiftStart').optional().or(z.literal('')),
  customShiftEnd:   hhmm('customShiftEnd').optional().or(z.literal('')),
  workingDays:      z.array(z.enum(DAYS, { message: 'workingDays must be valid day codes' })).optional(),
  estimatedHours:   z.coerce.number().min(0, 'estimatedHours cannot be negative').optional(),
}).passthrough();

module.exports = { jobCreationSchema };
