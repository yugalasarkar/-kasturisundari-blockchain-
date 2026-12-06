'use strict';

const { createPrivateKey } = require('node:crypto');
const { readFileSync, statSync, writeFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { CHAIN_ID, GENESIS_HASH } = require('./chain.cjs');
const { readTrust, trustKeys, signBytes, signaturePath, verifySignedBytes } = require('./hybrid-signatures.cjs');

function confidentialFile(path) {
  if (!path) throw new Error('provide the encrypted key and its passphrase file');
  const stat = statSync(path);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error('private inputs must be owner-only files');
  return readFileSync(path, 'utf8');
}

function main() {
  const [action, ...args] = process.argv.slice(2);
  const { values } = parseArgs({ args, options: {
    input: { type: 'string' }, scope: { type: 'string' }, key: { type: 'string' },
    'passphrase-file': { type: 'string' }, trust: { type: 'string' }, ed25519: { type: 'string' },
    'ml-dsa-65': { type: 'string' }, out: { type: 'string' },
  } });
  if (action === 'trust') {
    if (!values.ed25519 || !values['ml-dsa-65'] || !values.out) throw new Error('provide both public keys and --out');
    const policy = {
      ed25519: readFileSync(values.ed25519, 'utf8'),
      'ml-dsa-65': readFileSync(values['ml-dsa-65'], 'utf8'),
    };
    trustKeys(policy);
    writeFileSync(values.out, JSON.stringify(policy, null, 2) + '\n', { flag: 'wx', mode: 0o644 });
    return;
  }
  if (!values.input || !values.scope || !['sign', 'verify'].includes(action)) {
    throw new Error('usage: npm run attest -- sign|verify --scope corpus|upgrade --input FILE');
  }
  const bytes = readFileSync(values.input);
  const context = { scope: values.scope, chainId: CHAIN_ID, genesisHash: GENESIS_HASH };
  if (action === 'sign') {
    const key = confidentialFile(values.key);
    if (!key.startsWith('-----BEGIN ENCRYPTED PRIVATE KEY-----')) throw new Error('use encrypted PKCS#8 for attestation keys');
    const passphrase = confidentialFile(values['passphrase-file']).replace(/\r?\n$/, '');
    if (passphrase.length === 0) throw new Error('empty key passphrase');
    const privateKey = createPrivateKey({ key, passphrase });
    const output = signaturePath(values.input, privateKey.asymmetricKeyType);
    writeFileSync(output, signBytes(bytes, privateKey, context), { flag: 'wx' });
    console.log(output);
    return;
  }
  verifySignedBytes(values.input, bytes, readTrust(values.trust || process.env.RTA_HYBRID_TRUST), context);
  console.log('Verified Ed25519 and ML-DSA-65 attestations');
}

try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
