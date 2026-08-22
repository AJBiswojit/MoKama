/**
 * validators/auth.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Zod schemas for authentication payloads (Phase 2 task 2.3, priority 2).
 *
 * These enforce the *same* rules the controllers already check (10-digit
 * Indian mobile, well-formed email, 6-digit OTP, admin password) — moved to
 * the route boundary so bad input is rejected before any DB/email work.
 */
const { z } = require('zod');

const INDIAN_MOBILE = /^[6-9]\d{9}$/;
const OTP = /^\d{6}$/;

const mobile = z.string().regex(INDIAN_MOBILE, 'Enter a valid 10-digit Indian mobile number');

// ── Registration ─────────────────────────────────────────────────────────────
const workerRegisterSchema = z.object({
  name:       z.string().trim().min(1, 'name is required'),
  fatherName: z.string().trim().min(1, 'fatherName is required'),
  gender:     z.enum(['male', 'female', 'other'], { message: 'gender must be male, female or other' }),
  dob:        z.union([z.string(), z.date()]).refine(v => !Number.isNaN(new Date(v).getTime()), { message: 'dob must be a valid date' }),
  mobile,
  email:      z.email('Enter a valid email address'),
  address:    z.string().trim().min(1, 'address is required'),
  pincode:    z.string().trim().min(1, 'pincode is required'),
}).passthrough();

const employerRegisterSchema = z.object({
  name:     z.string().trim().min(1, 'name is required'),
  mobile,
  email:    z.email('Enter a valid email address'),
  address:  z.string().trim().min(1, 'address is required'),
}).passthrough();

// ── OTP verification / login ─────────────────────────────────────────────────
const verifyOtpSchema = z.object({
  mobile,
  otp: z.string().regex(OTP, 'otp must be a 6-digit code'),
}).passthrough();

const loginSchema = z.object({ mobile }).passthrough();

const adminLoginSchema = z.object({
  email:    z.email('Enter a valid email address'),
  password: z.string().min(1, 'password is required'),
}).passthrough();

module.exports = {
  workerRegisterSchema,
  employerRegisterSchema,
  verifyOtpSchema,
  loginSchema,
  adminLoginSchema,
};
