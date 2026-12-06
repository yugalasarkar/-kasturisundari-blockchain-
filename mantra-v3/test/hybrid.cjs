'use strict';

const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { trustKeys, signBytes, verifyBytes } = require('../scripts/hybrid-signatures.cjs');

describe('hybrid release attestations', function () {
  it('requires both independent signatures for the same file, chain and purpose', function () {
    const ed = generateKeyPairSync('ed25519');
    const pq = generateKeyPairSync('ml-dsa-65');
    const stranger = generateKeyPairSync('ml-dsa-65');
    const pem = key => key.export({ type: 'spki', format: 'pem' });
    const trust = trustKeys({ ed25519: pem(ed.publicKey), 'ml-dsa-65': pem(pq.publicKey) });
    const context = { chainId: 108108n, genesisHash: '0x' + '26'.repeat(32), scope: 'corpus' };
    const bytes = Buffer.from('{"corpus":"release"}\n');
    const signatures = {
      ed25519: signBytes(bytes, ed.privateKey, context),
      'ml-dsa-65': signBytes(bytes, pq.privateKey, context),
    };

    verifyBytes(bytes, signatures, trust, context);
    assert.throws(() => verifyBytes(bytes, { ed25519: signatures.ed25519 }, trust, context), /ml-dsa-65/);
    assert.throws(() => verifyBytes(bytes, { 'ml-dsa-65': signatures['ml-dsa-65'] }, trust, context), /ed25519/);
    assert.throws(() => verifyBytes(bytes, signatures, trust, { ...context, scope: 'upgrade' }), /invalid hybrid/);
    assert.throws(() => verifyBytes(bytes, signatures, trust, { ...context, chainId: 1 }), /invalid hybrid/);
    assert.throws(() => verifyBytes(bytes, signatures, trust, { ...context, genesisHash: '0x' + '11'.repeat(32) }), /invalid hybrid/);
    assert.throws(() => verifyBytes(Buffer.from('tampered'), signatures, trust, context), /invalid hybrid/);
    assert.throws(() => verifyBytes(bytes, {
      ...signatures, 'ml-dsa-65': signBytes(bytes, stranger.privateKey, context),
    }, trust, context), /ml-dsa-65/);
  });
});
