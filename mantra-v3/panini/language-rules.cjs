'use strict';

const MAX_VALUE = (1n << 256n) - 1n;
const ACCOUNT = /^निल१[0-9a-f]{64}$/u;
const MAX_SOURCE_BYTES = 4096;

class RuleError extends Error {
  constructor(code, detail) {
    super(detail || code);
    this.code = code;
  }
}

function requireRule(condition, code, detail) {
  if (!condition) throw new RuleError(code, detail);
}


function uint(value, max = MAX_VALUE) {
  requireRule(typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value), 'INTEGER');
  return checked(BigInt(value), max);
}

function checked(value, max = MAX_VALUE) {
  requireRule(value >= 0n && value <= max, 'ARITHMETIC');
  return value;
}

module.exports = { ACCOUNT, MAX_VALUE, MAX_SOURCE_BYTES, RuleError, requireRule, uint, checked };
