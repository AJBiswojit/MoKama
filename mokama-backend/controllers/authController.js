const Worker  = require('../models/Worker');
const Employer = require('../models/Employer');
const Admin   = require('../models/Admin');
const { WorkerType, EmployerCategory } = require('../models/Category');
const { generateTokens } = require('../utils/jwt');
const { generateEmailOTP, sendEmailOTP } = require('../utils/emailOtp');
const otpCache = require('../utils/otpCache');
const AppError     = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const logger       = require('../utils/logger');

const INDIAN_PHONE = /^[6-9]\d{9}$/;
const EMAIL_REGEX  = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ─────────────────────────────────────────────────────────
//  WORKER
// ─────────────────────────────────────────────────────────

// POST /auth/worker/register
exports.workerRegister = asyncHandler(async (req, res) => {
  const {
    name, fatherName, gender, dob, mobile, email,
    address, state, district, block, pincode,
    workerType, experience, labourCardNumber
  } = req.body;

  // Validate
  if (!name || !fatherName || !gender || !dob || !mobile || !email || !address || !state || !district || !block || !pincode)
    throw new AppError(400, 'All required fields must be filled');
  if (!INDIAN_PHONE.test(mobile))
    throw new AppError(400, 'Enter a valid 10-digit Indian mobile number');
  if (!EMAIL_REGEX.test(email))
    throw new AppError(400, 'Enter a valid email address');

  // Check duplicates
  const byMobile = await Worker.findOne({ mobile });
  if (byMobile && byMobile.isVerified)
    throw new AppError(400, 'Mobile number already registered');

  const byEmail = await Worker.findOne({ email: email.toLowerCase() });
  if (byEmail && byEmail.isVerified && byEmail.mobile !== mobile)
    throw new AppError(400, 'Email already registered with another account');

  // Resolve worker type
  let workerTypeId = null, workerTypeName = workerType || '';
  if (workerType) {
    const wt = await WorkerType.findOne({ name: workerType });
    if (wt) { workerTypeId = wt._id; workerTypeName = wt.name; }
  }

  // Generate OTP
  const otp = generateEmailOTP();

  const data = {
    name, fatherName, gender, dob, mobile,
    email: email.toLowerCase(),
    address, state, district, block, pincode,
    workerType: workerTypeId,
    workerTypeName,
    experience: experience || 0,
    labourCardNumber: labourCardNumber || '',
    isVerified: false,
    status: byMobile?.status || 'pending',
  };

  if (byMobile) {
    Object.assign(byMobile, data);
    await byMobile.save();
  } else {
    await Worker.create(data);
  }

  // Store OTP in fast in-memory cache instead of DB
  otpCache.set(mobile, otp);

  const smsResult = await sendEmailOTP(email, otp, name);
  if (!smsResult.success)
    throw new AppError(500, smsResult.message);

  res.json({
    success: true,
    message: `OTP sent to ${email}`,
    ...(process.env.NODE_ENV !== 'production' && { devOtp: smsResult.devOtp })
  });
});

// POST /auth/worker/verify-otp
exports.workerVerifyOTP = asyncHandler(async (req, res) => {
  const { mobile, otp } = req.body;
  if (!mobile || !otp)
    throw new AppError(400, 'mobile and otp are required');

  const worker = await Worker.findOne({ mobile });
  if (!worker)
    throw new AppError(404, 'Worker not found. Please register first.');

  const cacheResult = otpCache.verify(mobile, otp);
  if (!cacheResult.valid) {
    logger.warn({ mobile, reason: cacheResult.reason, flow: 'worker-verify-otp' }, 'otp verification failed');
    throw new AppError(400, cacheResult.reason);
  }

  worker.isVerified      = true;
  worker.isEmailVerified = true;
  await worker.save();

  const { accessToken, refreshToken } = generateTokens({ id: worker._id, role: 'worker' });
  res.json({
    success: true,
    message: 'Verified successfully',
    token: accessToken,
    refreshToken,
    user: worker.toSafeObject(),
    accountStatus: worker.status,
  });
});

// POST /auth/worker/login  — find user then send email OTP
exports.workerLogin = asyncHandler(async (req, res) => {
  const { mobile } = req.body;
  if (!mobile || !INDIAN_PHONE.test(mobile))
    throw new AppError(400, 'Enter a valid 10-digit mobile number');

  const worker = await Worker.findOne({ mobile });
  if (!worker)
    throw new AppError(404, 'Mobile number not registered');
  if (worker.isDeleted)
    throw new AppError(403, 'Your account was deactivated by Admin. Please contact support@mokama.in', 'ACCOUNT_DELETED');
  if (!worker.isVerified)
    throw new AppError(400, 'Account not verified. Please complete registration.');
  if (worker.status === 'rejected')
    throw new AppError(403, 'Your account has been rejected. Contact support@mokama.in', 'ACCOUNT_REJECTED');
  if (!worker.isActive)
    throw new AppError(403, 'Account is disabled. Contact support.');

  const otp = generateEmailOTP();
  otpCache.set(mobile, otp);   // cache only — no DB write

  const result = await sendEmailOTP(worker.email, otp, worker.name);
  if (!result.success)
    throw new AppError(500, result.message);

  res.json({
    success: true,
    message: `OTP sent to your registered email`,
    email: worker.email.replace(/(.{2})(.*)(@.*)/, '$1***$3'), // mask email
    ...(process.env.NODE_ENV !== 'production' && { devOtp: result.devOtp })
  });
});

// POST /auth/worker/login/verify
exports.workerLoginVerify = asyncHandler(async (req, res) => {
  const { mobile, otp } = req.body;
  if (!mobile || !otp)
    throw new AppError(400, 'mobile and otp are required');

  const worker = await Worker.findOne({ mobile });
  if (!worker)
    throw new AppError(404, 'Worker not found');

  const cacheResult = otpCache.verify(mobile, otp);
  if (!cacheResult.valid) {
    logger.warn({ mobile, reason: cacheResult.reason, flow: 'worker-login-verify' }, 'login otp failed');
    throw new AppError(400, cacheResult.reason);
  }

  const { accessToken, refreshToken } = generateTokens({ id: worker._id, role: 'worker' });
  res.json({
    success: true,
    message: 'Login successful',
    token: accessToken,
    refreshToken,
    user: worker.toSafeObject(),
    accountStatus: worker.status,
  });
});

// ─────────────────────────────────────────────────────────
//  EMPLOYER
// ─────────────────────────────────────────────────────────

// POST /auth/employer/register
exports.employerRegister = asyncHandler(async (req, res) => {
  const {
    name, mobile, email, address, pincode,
    employerType, employerCategory, employerSubcategory,
    // Individual fields
    fatherName, gender, dob, labourCardNumber,
    // Organisation fields
    establishmentDate, gstNumber, labourLicenseNumber,
    // Location
    state, district, block,
  } = req.body;

  if (!name || !mobile || !email || !address)
    throw new AppError(400, 'All required fields must be filled');
  if (!INDIAN_PHONE.test(mobile))
    throw new AppError(400, 'Enter a valid 10-digit Indian mobile number');
  if (!EMAIL_REGEX.test(email))
    throw new AppError(400, 'Enter a valid email address');

  const byMobile = await Employer.findOne({ mobile });
  if (byMobile && byMobile.isVerified)
    throw new AppError(400, 'Mobile number already registered');

  const byEmail = await Employer.findOne({ email: email.toLowerCase() });
  if (byEmail && byEmail.isVerified && byEmail.mobile !== mobile)
    throw new AppError(400, 'Email already registered with another account');

  let catDoc = null;
  if (employerCategory)
    catDoc = await EmployerCategory.findOne({ name: employerCategory });

  const otp = generateEmailOTP();

  const data = {
    name, mobile,
    email: email.toLowerCase(),
    address,
    pincode:              pincode || '',
    employerType:         employerType || 'individual',
    employerCategory:     catDoc?._id,
    employerCategoryName: employerCategory || '',
    employerSubcategory:  employerSubcategory || '',
    // Location
    state:                state || '',
    district:             district || '',
    block:                block || '',
    // Individual
    fatherName:           fatherName || '',
    gender:               gender || '',
    dob:                  dob || null,
    labourCardNumber:     labourCardNumber || '',
    // Organisation
    establishmentDate:    establishmentDate || null,
    gstNumber:            gstNumber || '',
    labourLicenseNumber:  labourLicenseNumber || '',
    isVerified: false,
    status: byMobile?.status || 'pending',
  };

  if (byMobile) {
    Object.assign(byMobile, data);
    await byMobile.save();
  } else {
    await Employer.create(data);
  }

  otpCache.set(mobile, otp);   // cache only — no DB write

  const result = await sendEmailOTP(email, otp, name);
  if (!result.success)
    throw new AppError(500, result.message);

  res.json({
    success: true,
    message: `OTP sent to ${email}`,
    ...(process.env.NODE_ENV !== 'production' && { devOtp: result.devOtp })
  });
});

// POST /auth/employer/verify-otp
exports.employerVerifyOTP = asyncHandler(async (req, res) => {
  const { mobile, otp } = req.body;
  if (!mobile || !otp)
    throw new AppError(400, 'mobile and otp are required');

  const employer = await Employer.findOne({ mobile });
  if (!employer)
    throw new AppError(404, 'Employer not found. Please register first.');

  const cacheResult = otpCache.verify(mobile, otp);
  if (!cacheResult.valid) {
    logger.warn({ mobile, reason: cacheResult.reason, flow: 'employer-verify-otp' }, 'otp verification failed');
    throw new AppError(400, cacheResult.reason);
  }

  employer.isVerified      = true;
  employer.isEmailVerified = true;
  await employer.save();

  const { accessToken, refreshToken } = generateTokens({ id: employer._id, role: 'employer' });
  res.json({
    success: true,
    message: 'Verified successfully',
    token: accessToken,
    refreshToken,
    user: employer.toSafeObject(),
    accountStatus: employer.status,
  });
});

// POST /auth/employer/login
exports.employerLogin = asyncHandler(async (req, res) => {
  const { mobile } = req.body;
  if (!mobile || !INDIAN_PHONE.test(mobile))
    throw new AppError(400, 'Enter a valid 10-digit mobile number');

  const employer = await Employer.findOne({ mobile });
  if (!employer)
    throw new AppError(404, 'Mobile number not registered');
  if (employer.isDeleted)
    throw new AppError(403, 'Your account was deactivated by Admin. Please contact support@mokama.in', 'ACCOUNT_DELETED');
  if (!employer.isVerified)
    throw new AppError(400, 'Account not verified. Please complete registration.');
  if (employer.status === 'rejected')
    throw new AppError(403, 'Your account has been rejected. Contact support@mokama.in', 'ACCOUNT_REJECTED');
  if (!employer.isActive)
    throw new AppError(403, 'Account is disabled. Contact support.');

  const otp = generateEmailOTP();
  otpCache.set(mobile, otp);   // cache only — no DB write

  const result = await sendEmailOTP(employer.email, otp, employer.name);
  if (!result.success)
    throw new AppError(500, result.message);

  res.json({
    success: true,
    message: `OTP sent to your registered email`,
    email: employer.email.replace(/(.{2})(.*)(@.*)/, '$1***$3'),
    ...(process.env.NODE_ENV !== 'production' && { devOtp: result.devOtp })
  });
});

// POST /auth/employer/login/verify
exports.employerLoginVerify = asyncHandler(async (req, res) => {
  const { mobile, otp } = req.body;
  if (!mobile || !otp)
    throw new AppError(400, 'mobile and otp are required');

  const employer = await Employer.findOne({ mobile });
  if (!employer)
    throw new AppError(404, 'Employer not found');

  const cacheResult = otpCache.verify(mobile, otp);
  if (!cacheResult.valid) {
    logger.warn({ mobile, reason: cacheResult.reason, flow: 'employer-login-verify' }, 'login otp failed');
    throw new AppError(400, cacheResult.reason);
  }

  const { accessToken, refreshToken } = generateTokens({ id: employer._id, role: 'employer' });
  res.json({
    success: true,
    message: 'Login successful',
    token: accessToken,
    refreshToken,
    user: employer.toSafeObject(),
    accountStatus: employer.status,
  });
});

// ─────────────────────────────────────────────────────────
//  ADMIN
// ─────────────────────────────────────────────────────────

exports.adminLogin = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  const admin = await Admin.findOne({ email });
  if (!admin)
    throw new AppError(404, 'Admin not found');
  const isMatch = await admin.comparePassword(password);
  if (!isMatch) {
    logger.warn({ email, flow: 'admin-login' }, 'admin login failed (invalid credentials)');
    throw new AppError(401, 'Invalid credentials');
  }
  // Issue access + refresh tokens (audit A6): admins previously received only
  // a 15-minute access token and were silently logged out when it expired.
  // The response keeps the existing `token` field and adds `refreshToken`,
  // matching the worker/employer login shape; POST /auth/refresh already
  // supports the admin role.
  const { accessToken, refreshToken } = generateTokens({ id: admin._id, role: 'admin' });
  res.json({
    success: true,
    token: accessToken,
    refreshToken,
    user: { _id: admin._id, name: admin.name, email: admin.email, role: 'admin' },
  });
});

// ─────────────────────────────────────────────────────────
//  SHARED
// ─────────────────────────────────────────────────────────

exports.getCategories = asyncHandler(async (req, res) => {
  const { WorkerType, EmployerCategory } = require('../models/Category');
  const workerTypes        = await WorkerType.find({ isActive: true });
  const employerCategories = await EmployerCategory.find({ isActive: true });
  res.json({ success: true, workerTypes, employerCategories });
});

exports.getMe = async (req, res) => {
  res.json({ success: true, user: req.user, role: req.userRole });
};

// ─────────────────────────────────────────────────────────
//  REFRESH TOKEN
// ─────────────────────────────────────────────────────────

// POST /auth/refresh
exports.refreshToken = asyncHandler(async (req, res) => {
  const { refreshToken } = req.body;
  if (!refreshToken)
    throw new AppError(401, 'Refresh token required');

  const { verifyRefreshToken, generateTokens } = require('../utils/jwt');
  let decoded;
  try {
    decoded = verifyRefreshToken(refreshToken);
  } catch {
    throw new AppError(401, 'Invalid or expired refresh token. Please login again.');
  }

  // Verify user still exists and is active
  const Worker   = require('../models/Worker');
  const Employer = require('../models/Employer');
  const Admin    = require('../models/Admin');

  let user;
  if (decoded.role === 'worker')       user = await Worker.findById(decoded.id);
  else if (decoded.role === 'employer') user = await Employer.findById(decoded.id);
  else if (decoded.role === 'admin')    user = await Admin.findById(decoded.id);

  if (!user || user.isDeleted || user.isActive === false)
    throw new AppError(401, 'Account no longer active. Please login again.');

  const { accessToken, refreshToken: newRefreshToken } = generateTokens({
    id: decoded.id,
    role: decoded.role,
  });

  res.json({
    success: true,
    token: accessToken,
    refreshToken: newRefreshToken,
  });
});
