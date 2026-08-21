/**
 * Direct-model fixtures for surgical Phase 1 tests.
 * Auth tokens are minted with the same util the OTP-verify endpoints use,
 * so business-logic tests don't each need the full OTP flow.
 */
const mongoose = require('mongoose');
const Worker = require('../../models/Worker');
const Employer = require('../../models/Employer');
const Admin = require('../../models/Admin');
const Job = require('../../models/Job');
const { JOB_STATUS } = require('../../models/Job');
const { generateTokens } = require('../../utils/jwt');

let seq = 0;
const uniq = () => `${Date.now()}${++seq}${Math.floor(Math.random() * 1000)}`;

async function createWorker(overrides = {}) {
  const n = uniq();
  return Worker.create({
    name: 'Test Worker ' + n,
    fatherName: 'Father',
    gender: 'male',
    dob: new Date('1990-01-01'),
    mobile: '9' + String(n).slice(-9).padStart(9, '8'),
    email: `worker${n}@test.local`,
    address: '1 Test Street',
    pincode: '800001',
    workerTypeName: 'Carpenter',
    isVerified: true,
    isEmailVerified: true,
    status: 'approved',
    availabilityStatus: true,
    ...overrides,
  });
}

async function createEmployer(overrides = {}) {
  const n = uniq();
  return Employer.create({
    name: 'Test Employer ' + n,
    mobile: '8' + String(n).slice(-9).padStart(9, '7'),
    email: `employer${n}@test.local`,
    address: '2 Test Street',
    pincode: '800001',
    employerType: 'individual',
    isVerified: true,
    isEmailVerified: true,
    status: 'approved',
    ...overrides,
  });
}

async function createAdmin(overrides = {}) {
  const n = uniq();
  return Admin.create({
    name: 'Test Admin ' + n,
    email: `admin${n}@test.local`,
    password: 'admin-password-123',
    isActive: true,
    ...overrides,
  });
}

async function createJob(employerId, overrides = {}) {
  const n = uniq();
  return Job.create({
    title: 'Test Job ' + n,
    workerTypeName: 'Carpenter',
    jobType: 'per_day',
    address: '3 Test Street',
    district: 'Patna',
    block: 'Patna',
    state: 'Bihar',
    pincode: '800001',
    startDate: new Date(),
    numberOfDays: 1,
    workingDays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    wage: 500,
    paymentMode: 'cash',
    employer: employerId,
    status: JOB_STATUS.OPEN,
    ...overrides,
  });
}

function authHeader(userId, role = 'worker') {
  const { accessToken } = generateTokens({ id: userId, role });
  return { Authorization: `Bearer ${accessToken}` };
}

module.exports = { createWorker, createEmployer, createAdmin, createJob, authHeader, uniq };
