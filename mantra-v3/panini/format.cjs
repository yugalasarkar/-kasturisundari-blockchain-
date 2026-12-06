'use strict';

const { createHash } = require('node:crypto');

const MAX_VALUE = (1n << 256n) - 1n;
const ACCOUNT = /^निल१[0-9a-f]{64}$/u;
const CONTRACT = /^सूत्र१[0-9a-f]{64}$/u;
const HASH = /^[0-9a-f]{64}$/;
const MAX_SOURCE_BYTES = 4096;
const MAX_ENVELOPE_BYTES = 32_000;
const MAX_LOCKED = 21_000_000n * 10n ** 18n;

class RuleError extends Error {
  constructor(code, detail) {
    super(detail || code);
    this.code = code;
  }
}

function requireRule(condition, code, detail) {
  if (!condition) throw new RuleError(code, detail);
}

function exactKeys(value, names) {
  requireRule(value && typeof value === 'object' && !Array.isArray(value), 'STRUCTURE');
  const keys = Object.keys(value);
  requireRule(keys.length === names.length && names.every(name => Object.hasOwn(value, name)), 'STRUCTURE');
}

function canonical(value, depth = 0) {
  requireRule(depth <= 20, 'CANONICAL_DEPTH');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  requireRule(value && typeof value === 'object', 'CANONICAL_TYPE');
  if (Array.isArray(value)) return '[' + value.map(item => canonical(item, depth + 1)).join(',') + ']';
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key], depth + 1)).join(',') + '}';
}

function digest(domain, value) {
  return createHash('sha3-256').update(domain + '\0', 'utf8').update(canonical(value), 'utf8').digest('hex');
}

function uint(value, max = MAX_VALUE) {
  requireRule(typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value), 'INTEGER');
  return checked(BigInt(value), max);
}

function checked(value, max = MAX_VALUE) {
  requireRule(value >= 0n && value <= max, 'ARITHMETIC');
  return value;
}

function base64(value, max, length = null) {
  requireRule(typeof value === 'string' && value.length <= Math.ceil(max / 3) * 4, 'ENCODING');
  const bytes = Buffer.from(value, 'base64');
  requireRule(bytes.length > 0 && bytes.length <= max && (length === null || bytes.length === length) &&
    bytes.toString('base64') === value, 'ENCODING');
  return bytes;
}

module.exports = {
  MAX_VALUE, MAX_LOCKED, ACCOUNT, CONTRACT, HASH, MAX_SOURCE_BYTES, MAX_ENVELOPE_BYTES,
  RuleError, requireRule, exactKeys, canonical, digest, uint, checked, base64,
};
