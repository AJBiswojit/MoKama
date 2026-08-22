const mongoose = require('mongoose');

const jobRequestSchema = new mongoose.Schema({
  job: { type: mongoose.Schema.Types.ObjectId, ref: 'Job', required: true },
  worker: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker', required: true },
  employer: { type: mongoose.Schema.Types.ObjectId, ref: 'Employer', required: true },
  status: {
    type: String,
    enum: ['PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED'],
    default: 'PENDING'
  },
  expiresAt: {
    type: Date,
    default: () => new Date(Date.now() + 10 * 60 * 1000) // 10 minutes
  },
  workerNote: { type: String, default: '' }
}, { timestamps: true });

// Expiry cron hot path (audit §9.2 / §12.2): every 2 minutes the cron queries
// { status: 'PENDING', expiresAt: { $lt: now } } — index it so it never
// becomes a collection scan.
jobRequestSchema.index({ status: 1, expiresAt: 1 });

module.exports = mongoose.model('JobRequest', jobRequestSchema);
