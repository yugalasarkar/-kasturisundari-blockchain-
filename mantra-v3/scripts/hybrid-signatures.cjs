'use strict';

const { createHash, createPublicKey, sign, verify } = require('node:crypto');
const { readFileSync } = require('node:fs');

const algorithms = Object.freeze([
  { id: 'ed25519', signatureBytes: 64 },
  { id: 'ml-dsa-65', signatureBytes: 3309 },
]);
const scopes = new Set(['corpus', 'upgrade']);

function payload(bytes, context) {
  const { scope, genesisHash } = context;
  const chainId = BigInt(context.chainId);
  if (!scopes.has(scope) || chainId <= 0n || !/^0x[\da-fA-F]{64}$/.test(genesisHash)) {
    throw new Error('invalid hybrid signature context');
  }
  const header = Buffer.from('KasturiChain/RTA/hybrid-attestation/v1\0' + scope + '\0' +
    chainId.toString() + '\0' + genesisHash.toLowerCase() + '\0', 'ascii');
  return Buffer.concat([header, createHash('sha512').update(bytes).digest()]);
}

function trustKeys(policy) {
  const keys = {};
  for (const { id } of algorithms) {
    if (typeof policy[id] !== 'string' || !policy[id].startsWith('-----BEGIN PUBLIC KEY-----')) {
      throw new Error('trusted public key missing: ' + id);
    }
    const key = createPublicKey(policy[id]);
    if (key.asymmetricKeyType !== id) throw new Error('wrong trusted key type: ' + id);
    keys[id] = key;
  }
  return keys;
}

function readTrust(path) {
  if (!path) throw new Error('set --trust or RTA_HYBRID_TRUST to an independently provisioned public-key policy');
  return trustKeys(JSON.parse(readFileSync(path, 'utf8')));
}

function signBytes(bytes, privateKey, context) {
  const algorithm = algorithms.find(entry => entry.id === privateKey.asymmetricKeyType);
  if (!algorithm || privateKey.type !== 'private') throw new Error('unsupported signing key type');
  const signature = sign(null, payload(bytes, context), privateKey);
  if (signature.length !== algorithm.signatureBytes) throw new Error('unexpected signature size');
  return signature;
}

function verifyBytes(bytes, signatures, keys, context) {
  const message = payload(bytes, context);
  for (const { id, signatureBytes } of algorithms) {
    const signature = signatures[id];
    if (!keys[id] || keys[id].asymmetricKeyType !== id || !Buffer.isBuffer(signature) ||
        signature.length !== signatureBytes || !verify(null, message, keys[id], signature)) {
      throw new Error('missing or invalid hybrid signature: ' + id);
    }
  }
}

function signaturePath(input, algorithm) { return input + '.' + algorithm + '.sig'; }

function verifySignedBytes(file, bytes, keys, context) {
  const signatures = {};
  for (const { id } of algorithms) signatures[id] = readFileSync(signaturePath(file, id));
  verifyBytes(bytes, signatures, keys, context);
}

module.exports = { readTrust, trustKeys, signBytes, verifyBytes, verifySignedBytes, signaturePath };
