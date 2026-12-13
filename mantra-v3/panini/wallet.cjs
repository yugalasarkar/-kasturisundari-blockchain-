'use strict';

const {
  createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, generateKeyPairSync,
  randomBytes, scryptSync, sign, verify,
} = require('node:crypto');
const { readFileSync, statSync, writeFileSync } = require('node:fs');
const {
  ACCOUNT, CONTRACT, HASH, MAX_ENVELOPE_BYTES, MAX_SOURCE_BYTES, RuleError, canonical,
  digest, base64, exactKeys, requireRule, uint,
} = require('./format.cjs');
const { keyName } = require('./language.cjs');
const { validateEditionOperation } = require('./editions.cjs');
const { validateRtaOperation } = require('./rta-native.cjs');
const { validateCutoverOperation } = require('./legacy-cutover.cjs');
const { MARKET_KINDS, DEX_KINDS, validateMarketDexOperation } = require('./market-dex.cjs');
const { verifyVrSkySeal } = require('./vr-time.cjs');

const UINT64 = (1n << 64n) - 1n;
const ALG = Object.freeze({ ed25519: 64, 'ml-dsa-65': 3309 });
const TYPES = Object.keys(ALG);
const ENVELOPE_FIELDS = ['body', 'keys', 'signatures'];
const BODY_FIELDS = ['version', 'network', 'sender', 'nonce', 'validThrough', 'operation'];
const KEYSTORE_DOMAIN = 'KasturiChain/सूत्र/keystore/v1';
const SIGNING_DOMAIN = 'KasturiChain/सूत्र/transaction/v1';

function publicBytes(key) {
  return key.export({ format: 'der', type: 'spki' }).toString('base64');
}

function address(keys) {
  return 'निल१' + digest('KasturiChain/सूत्र/account/v1', keys);
}

function createWallet() {
  const generated = Object.fromEntries(TYPES.map(type => [type, generateKeyPairSync(type)]));
  const keys = Object.fromEntries(TYPES.map(type => [type, publicBytes(generated[type].publicKey)]));
  const secret = Object.fromEntries(TYPES.map(type =>
    [type, generated[type].privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')]));
  return { address: address(keys), keys, secret };
}

const PUBLIC_KEY_CACHE = new Map();

function publicKeys(keys) {
  exactKeys(keys, TYPES);
  const cacheKey = `${keys.ed25519}\0${keys['ml-dsa-65']}`;
  const cached = PUBLIC_KEY_CACHE.get(cacheKey);
  if (cached) return cached;
  const parsed = Object.fromEntries(TYPES.map(type => {
    try {
      const bytes = base64(keys[type], 2500);
      const key = createPublicKey({ key: bytes, format: 'der', type: 'spki' });
      requireRule(key.asymmetricKeyType === type && publicBytes(key) === keys[type], 'PUBLIC_KEY');
      return [type, key];
    } catch {
      throw new RuleError('PUBLIC_KEY');
    }
  }));
  if (PUBLIC_KEY_CACHE.size < 4096) PUBLIC_KEY_CACHE.set(cacheKey, parsed);
  return parsed;
}

function privateKeys(wallet) {
  exactKeys(wallet, ['address', 'keys', 'secret']);
  exactKeys(wallet.secret, TYPES);
  publicKeys(wallet.keys);
  requireRule(wallet.address === address(wallet.keys), 'KEYSTORE_ADDRESS');
  return Object.fromEntries(TYPES.map(type => {
    const key = createPrivateKey({ key: base64(wallet.secret[type], 5000), format: 'der', type: 'pkcs8' });
    requireRule(key.asymmetricKeyType === type && publicBytes(createPublicKey(key)) === wallet.keys[type], 'KEYSTORE_KEY');
    return [type, key];
  }));
}

function operation(body) {
  const op = body.operation;
  requireRule(op && typeof op === 'object', 'OPERATION');
  if (op.kind === 'send') {
    exactKeys(op, ['kind', 'to', 'amount']);
    requireRule(typeof op.to === 'string' && ACCOUNT.test(op.to), 'RECIPIENT');
    requireRule(uint(op.amount) > 0n, 'AMOUNT');
  } else if (op.kind === 'deploy') {
    exactKeys(op, ['kind', 'source']);
    requireRule(typeof op.source === 'string' && Buffer.byteLength(op.source) <= MAX_SOURCE_BYTES, 'SOURCE_SIZE');
  } else if (op.kind === 'call') {
    exactKeys(op, ['kind', 'contract', 'entry', 'args', 'value']);
    requireRule(typeof op.contract === 'string' && CONTRACT.test(op.contract) &&
      typeof op.entry === 'string' && keyName(op.entry), 'CONTRACT_ADDRESS');
    requireRule(Array.isArray(op.args) && op.args.length <= 8 && op.args.every(arg =>
      typeof arg === 'boolean' || (typeof arg === 'string' && arg.length <= 78)), 'RULE_ARGUMENTS');
    uint(op.value);
  } else if (['edition-open','edition-chunk','edition-seal'].includes(op.kind)) {
    validateEditionOperation(op, Boolean(op.manifest && Object.hasOwn(op.manifest, 'vrSeal')));
  } else if (op.kind === 'vr-anchor') {
    exactKeys(op, ['kind', 'seal']);
    verifyVrSkySeal(op.seal);
  } else if (['rta-bond','rta-unbond','rta-submit','rta-claim','rta-corpus'].includes(op.kind)) {
    validateRtaOperation(op);
  } else if (['legacy-claim','satya-publish','nft-transfer'].includes(op.kind)) {
    validateCutoverOperation(op);
  } else if (MARKET_KINDS.has(op.kind) || DEX_KINDS.has(op.kind)) {
    validateMarketDexOperation(op);
  } else {
    throw new RuleError('OPERATION');
  }
  return op;
}

function validateBody(body) {
  exactKeys(body, BODY_FIELDS);
  requireRule(body.version === '1' && typeof body.network === 'string' && HASH.test(body.network) &&
    typeof body.sender === 'string' && ACCOUNT.test(body.sender), 'DOMAIN');
  requireRule(uint(body.nonce, UINT64) > 0n && uint(body.validThrough, UINT64) > 0n, 'NONCE');
  operation(body);
}

function message(body) {
  return Buffer.from(SIGNING_DOMAIN + '\0' + canonical(body), 'utf8');
}

function seal(wallet, body) {
  const keys = privateKeys(wallet);
  validateBody(body);
  requireRule(body.sender === wallet.address, 'SIGNER');
  const bytes = message(body);
  const signatures = Object.fromEntries(TYPES.map(type => [type, sign(null, bytes, keys[type]).toString('base64')]));
  const envelope = Buffer.from(canonical({ body, keys: wallet.keys, signatures }), 'utf8');
  requireRule(envelope.length <= MAX_ENVELOPE_BYTES, 'ENVELOPE_SIZE');
  return envelope;
}

function authenticate(raw, network, height) {
  requireRule(Buffer.isBuffer(raw) && raw.length > 0 && raw.length <= MAX_ENVELOPE_BYTES, 'ENVELOPE_SIZE');
  let envelope;
  try {
    envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    throw new RuleError('ENVELOPE_JSON');
  }
  exactKeys(envelope, ENVELOPE_FIELDS);
  const { body, keys, signatures } = envelope;
  validateBody(body);
  requireRule(body.network === network && uint(body.validThrough, UINT64) >= height, 'DOMAIN_EXPIRED');
  exactKeys(signatures, TYPES);
  const verifiedKeys = publicKeys(keys);
  requireRule(Buffer.from(canonical(envelope), 'utf8').equals(raw), 'ENVELOPE_CANONICAL');
  requireRule(address(keys) === body.sender, 'SIGNER');
  const bytes = message(body);
  for (const type of TYPES) {
    const signature = base64(signatures[type], ALG[type], ALG[type]);
    const ok = verify(null, bytes, verifiedKeys[type], signature);
    requireRule(ok, 'SIGNATURE', 'Invalid ' + type + ' signature');
  }
  return { body, id: digest(SIGNING_DOMAIN, body) };
}

function approvalMessage(phase, subject) {
  requireRule(['ACTIVATE','BLOCK','BIND_WALLET','BFT_PROPOSAL','BFT_PREVOTE','BFT_PRECOMMIT','PROTOCOL_RELEASE'].includes(phase) &&
    typeof subject === 'string' && HASH.test(subject), 'APPROVAL_DOMAIN');
  return Buffer.from('KasturiChain/सूत्र/quorum/v1\0' + phase + '\0' + subject, 'utf8');
}

function approve(wallet, phase, subject) {
  const keys = privateKeys(wallet);
  const bytes = approvalMessage(phase, subject);
  return { member: wallet.address,
    signatures: Object.fromEntries(TYPES.map(type => [type, sign(null, bytes, keys[type]).toString('base64')])) };
}

function verifyApproval(approval, trustedKeys, phase, subject) {
  exactKeys(approval, ['member', 'signatures']);
  exactKeys(approval.signatures, TYPES);
  requireRule(approval.member === address(trustedKeys), 'APPROVAL_MEMBER');
  const keys = publicKeys(trustedKeys);
  const bytes = approvalMessage(phase, subject);
  for (const type of TYPES) {
    const signature = base64(approval.signatures[type], ALG[type], ALG[type]);
    requireRule(verify(null, bytes, keys[type], signature), 'APPROVAL_SIGNATURE');
  }
}

function passphrase(file) {
  const stat = statSync(file);
  requireRule(stat.isFile() && (stat.mode & 0o077) === 0 && stat.size >= 16 && stat.size <= 1024, 'PASSPHRASE_FILE');
  const phrase = readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  requireRule(Buffer.byteLength(phrase) >= 16, 'PASSPHRASE_FILE');
  return phrase;
}

function derive(phrase, salt) {
  return scryptSync(phrase, salt, 32, { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 });
}

function saveWallet(file, wallet, phrase) {
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const key = derive(phrase, salt);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(KEYSTORE_DOMAIN));
    const encrypted = Buffer.concat([cipher.update(canonical(wallet), 'utf8'), cipher.final()]);
    const entry = {
      version: '1', salt: salt.toString('base64'), iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'), encrypted: encrypted.toString('base64'),
    };
    writeFileSync(file, canonical(entry) + '\n', { flag: 'wx', mode: 0o600 });
  } finally { key.fill(0); }
}

function loadWallet(file, phrase) {
  let key;
  try {
    const stat = statSync(file);
    requireRule(stat.isFile() && (stat.mode & 0o077) === 0 && stat.size <= 20_000, 'KEYSTORE_FILE');
    const entry = JSON.parse(readFileSync(file, 'utf8'));
    exactKeys(entry, ['version', 'salt', 'iv', 'tag', 'encrypted']);
    requireRule(entry.version === '1', 'KEYSTORE_VERSION');
    key = derive(phrase, base64(entry.salt, 32, 32));
    const decipher = createDecipheriv('aes-256-gcm', key, base64(entry.iv, 12, 12));
    decipher.setAAD(Buffer.from(KEYSTORE_DOMAIN));
    decipher.setAuthTag(base64(entry.tag, 16, 16));
    const bytes = Buffer.concat([decipher.update(base64(entry.encrypted, 15000)), decipher.final()]);
    try {
      const wallet = JSON.parse(bytes.toString('utf8'));
      privateKeys(wallet);
      return wallet;
    } finally { bytes.fill(0); }
  } catch {
    throw new RuleError('KEYSTORE_AUTH', 'Unable to open native keystore');
  } finally { key?.fill(0); }
}

module.exports = { createWallet, passphrase, loadWallet, saveWallet, seal, authenticate, address, publicKeys, approve, verifyApproval };
