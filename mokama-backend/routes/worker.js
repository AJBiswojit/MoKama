const express = require('express');
const router = express.Router();
const Worker = require('../models/Worker');
const { protect, requireRole } = require('../middlewares/auth');
const { ACTIVE_JOB_STATUSES } = require('../models/Job');
const AppError     = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');

router.get('/profile', protect, requireRole('worker'), (req, res) => {
  res.json({ success: true, worker: req.user });
});

router.put('/profile', protect, requireRole('worker'), asyncHandler(async (req, res) => {
  const { address, state, district, block, pincode, experience, labourCardNumber } = req.body;
  const worker = await Worker.findByIdAndUpdate(
    req.user._id,
    { address, state, district, block, pincode, experience, labourCardNumber },
    { new: true, runValidators: true }
  ).select('-emailOtp -emailOtpExpiry');
  res.json({ success: true, worker });
}));

router.get('/dashboard', protect, requireRole('worker'), asyncHandler(async (req, res) => {
  const Job = require('../models/Job');
  const JobRequest = require('../models/JobRequest');
  const [pendingRequests, activeJob, completedJobs] = await Promise.all([
    JobRequest.countDocuments({ worker: req.user._id, status: 'PENDING' }),
    Job.findOne({ worker: req.user._id, status: { $in: ACTIVE_JOB_STATUSES } })
      .populate('employer', 'name mobile employerCategoryName'),
    Job.countDocuments({ worker: req.user._id, status: 'COMPLETED' })
  ]);
  res.json({ success: true, stats: {
    honourScore: req.user.honourScore,
    pendingRequests,
    activeJob,
    completedJobs
  }});
}));

// ── Availability Toggle ──
router.patch('/availability', protect, requireRole('worker'), asyncHandler(async (req, res) => {
  const { availabilityStatus } = req.body;
  if (typeof availabilityStatus !== 'boolean') {
    throw new AppError(400, 'availabilityStatus must be a boolean');
  }

  // Block turning ON availability while an active job exists
  if (availabilityStatus === true) {
    const Job = require('../models/Job');
    const activeJob = await Job.findOne({
      worker: req.user._id,
      status: { $in: ACTIVE_JOB_STATUSES }
    });
    if (activeJob) {
      throw new AppError(400, 'You have an active job. Complete it before marking yourself as available.');
    }
  }

  const worker = await Worker.findByIdAndUpdate(
    req.user._id,
    { availabilityStatus },
    { new: true }
  ).select('-emailOtp -emailOtpExpiry');
  res.json({
    success: true,
    availabilityStatus: worker.availabilityStatus,
    message: availabilityStatus ? 'You are now available for jobs' : 'You are now unavailable'
  });
}));


// ── Honour Score Log — worker sees their own history ──
router.get('/honour-log', protect, requireRole('worker'), asyncHandler(async (req, res) => {
  const HonourLog = require('../models/HonourLog');
  const logs = await HonourLog.find({ userId: req.user._id, userType: 'worker' })
    .sort({ createdAt: -1 })
    .limit(30);
  res.json({ success: true, logs });
}));

module.exports = router;
