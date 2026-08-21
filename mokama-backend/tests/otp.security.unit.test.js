/**
 * Task 10 — OTP generation must use crypto.randomInt (6 digits, numeric).
 * Task 8 — regex metacharacter escaping.
 * Task 5 — OTP fields must not leak (covered end-to-end in profile tests;
 *          the unit-level checks for the generator live here).
 */
const { generateEmailOTP } = require('../utils/emailOtp');
const escapeRegExp = require('../utils/escapeRegExp');

describe('OTP generation (crypto.randomInt)', () => {
  test('produces a 6-digit numeric string', () => {
    for (let i = 0; i < 500; i++) {
      const otp = generateEmailOTP();
      expect(otp).toMatch(/^\d{6}$/);
      const n = parseInt(otp, 10);
      expect(n).toBeGreaterThanOrEqual(100000);
      expect(n).toBeLessThanOrEqual(999999);
    }
  });

  test('produces distinct values across a large sample (not one repeated value)', () => {
    const seen = new Set();
    for (let i = 0; i < 200; i++) seen.add(generateEmailOTP());
    // 200 draws from 900k values — collisions are possible but degenerate
    // output (e.g. a single constant from a broken generator) is not.
    expect(seen.size).toBeGreaterThan(100);
  });
});

describe('escapeRegExp', () => {
  test('escapes all metacharacters', () => {
    expect(escapeRegExp('(a+)+$')).toBe('\\(a\\+\\)\\+\\$');
    expect(escapeRegExp('a.b*c?d[e]f{g}h|i^j\\k')).toBe(
      'a\\.b\\*c\\?d\\[e\\]f\\{g\\}h\\|i\\^j\\\\k'
    );
  });

  test('leaves plain input untouched', () => {
    expect(escapeRegExp('carp')).toBe('carp');
    expect(escapeRegExp('Paint er')).toBe('Paint er');
  });

  test('escaped input matches literally, not as a regex', () => {
    expect(new RegExp(escapeRegExp('Carpen.er')).test('Carpenter')).toBe(false);
    expect(new RegExp(escapeRegExp('Carpenter')).test('Carpenter')).toBe(true);
    expect(new RegExp(escapeRegExp('carp'), 'i').test('Carpenter')).toBe(true);
  });

  test('handles empty and long input', () => {
    expect(escapeRegExp('')).toBe('');
    expect(escapeRegExp('a'.repeat(1000))).toBe('a'.repeat(1000));
  });
});
