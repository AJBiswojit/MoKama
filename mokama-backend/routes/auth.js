const express = require('express');
const router  = express.Router();
const {
  workerRegister, workerVerifyOTP, workerLogin, workerLoginVerify,
  employerRegister, employerVerifyOTP, employerLogin, employerLoginVerify,
  adminLogin, getCategories, getMe, refreshToken,
} = require('../controllers/authController');
const { protect } = require('../middlewares/auth');
const rateLimit = require('express-rate-limit');
const validate = require('../middlewares/validate');
const {
  workerRegisterSchema, employerRegisterSchema, verifyOtpSchema, loginSchema, adminLoginSchema,
} = require('../validators/auth');

// OTP rate limit — 5 per 15 minutes
const otpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: { success: false, message: 'Too many OTP requests. Please wait 15 minutes.' }
});

// Admin login rate limit — 5 per 15 minutes
const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: { success: false, message: 'Too many admin login attempts. Please wait 15 minutes.' }
});

// ── Worker ──
router.post('/worker/register',      otpLimiter, validate(workerRegisterSchema), workerRegister);
router.post('/worker/verify-otp',    validate(verifyOtpSchema), workerVerifyOTP);
router.post('/worker/login',         otpLimiter, validate(loginSchema), workerLogin);
router.post('/worker/login/verify',  validate(verifyOtpSchema), workerLoginVerify);

// ── Employer ──
router.post('/employer/register',     otpLimiter, validate(employerRegisterSchema), employerRegister);
router.post('/employer/verify-otp',   validate(verifyOtpSchema), employerVerifyOTP);
router.post('/employer/login',        otpLimiter, validate(loginSchema), employerLogin);
router.post('/employer/login/verify', validate(verifyOtpSchema), employerLoginVerify);

// ── Admin ──
router.post('/admin/login', adminLoginLimiter, validate(adminLoginSchema), adminLogin);

// ── Shared ──
router.get('/categories', getCategories);
router.get('/me', protect, getMe);
router.post('/refresh', refreshToken);   // Refresh access token

module.exports = router;
