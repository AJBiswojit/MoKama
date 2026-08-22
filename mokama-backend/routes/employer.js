const express = require('express');
const router = express.Router();
const Employer = require('../models/Employer');
const Job = require('../models/Job');
const { protect, requireRole } = require('../middlewares/auth');
const { JOB_STATUS, ACTIVE_JOB_STATUSES } = require('../models/Job');
const asyncHandler = require('../utils/asyncHandler');

router.get('/profile', protect, requireRole('employer'), (req, res) => {
  res.json({ success: true, employer: req.user });
});

router.put('/profile', protect, requireRole('employer'), asyncHandler(async (req, res) => {
  const { address, state, district, block, pincode, labourCardNumber, labourLicenseNumber } = req.body;
  const employer = await Employer.findByIdAndUpdate(
    req.user._id,
    { address, state, district, block, pincode, labourCardNumber, labourLicenseNumber },
    { new: true }
  ).select('-emailOtp -emailOtpExpiry');
  res.json({ success: true, employer });
}));

router.get('/dashboard', protect, requireRole('employer'), asyncHandler(async (req, res) => {
  const [activeJobs, completedJobs, openJobs] = await Promise.all([
    Job.countDocuments({ employer: req.user._id, status: { $in: ACTIVE_JOB_STATUSES } }),
    Job.countDocuments({ employer: req.user._id, status: JOB_STATUS.COMPLETED }),
    Job.countDocuments({ employer: req.user._id, status: JOB_STATUS.OPEN })
  ]);
  res.json({ success: true, stats: {
    honourScore: req.user.honourScore,
    activeJobs,
    completedJobs,
    openJobs
  }});
}));


// ── Honour Score Log ──
router.get('/honour-log', protect, requireRole('employer'), asyncHandler(async (req, res) => {
  const HonourLog = require('../models/HonourLog');
  const logs = await HonourLog.find({ userId: req.user._id, userType: 'employer' })
    .sort({ createdAt: -1 })
    .limit(30);
  res.json({ success: true, logs });
}));

module.exports = router;
