const mongoose = require('mongoose');

const workerTypeSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true, trim: true },
  description: { type: String, default: '' },
  isActive: { type: Boolean, default: true }
}, { timestamps: true });

const employerCategorySchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true, trim: true },
  description: { type: String, default: '' },
  isActive: { type: Boolean, default: true }
}, { timestamps: true });

const WorkerType = mongoose.model('WorkerType', workerTypeSchema);
const EmployerCategory = mongoose.model('EmployerCategory', employerCategorySchema);

// Seed defaults
async function seedDefaults() {
  const workerTypes = [
    'Mason', 'Carpenter', 'Electrician', 'Plumber', 'Painter',
    'Welder', 'Helper/Labourer', 'Driver', 'Gardener', 'Security Guard',
    'Housekeeping', 'Cook', 'Tailor', 'Mechanic', 'Loader/Unloader'
  ];

  const employerCategories = [
    'Individual / Household', 'Construction Company', 'Factory / Industry',
    'Farm Owner', 'Shop / Retail', 'Restaurant / Hotel', 'IT Company',
    'Government Contractor', 'NGO / Social Organization', 'Other'
  ];

  for (const name of workerTypes) {
    await WorkerType.findOneAndUpdate({ name }, { name }, { upsert: true });
  }

  for (const name of employerCategories) {
    await EmployerCategory.findOneAndUpdate({ name }, { name }, { upsert: true });
  }
}

// NOTE: no implicit `setTimeout(seedDefaults, 3000)` here any more (audit §9.1,
// Phase 2 task 2.9). Importing this module performs no delayed database write;
// `seedDefaults` is exported and invoked explicitly from server.js after the
// MongoDB connection succeeds — deterministic, and never pollutes tests.
module.exports = { WorkerType, EmployerCategory, seedDefaults };
