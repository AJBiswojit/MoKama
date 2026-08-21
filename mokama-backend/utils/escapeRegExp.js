/**
 * Escape user-controlled input before embedding it in a RegExp.
 * Prevents accidental metacharacter interpretation and ReDoS from
 * crafted patterns (e.g. "(a+)+$") — audit finding S7.
 */
const escapeRegExp = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = escapeRegExp;
