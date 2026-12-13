'use strict';

const assert = require('node:assert/strict');
const { Ledger } = require('../panini/ledger.cjs');
const { createWallet, seal } = require('../panini/wallet.cjs');
const { prepareEdition } = require('../panini/editions.cjs');
const { buildVrSkySeal, verifyVrSkySeal, vrSnapshotCached } = require('../panini/vr-time.cjs');

function submitOp(ledger, wallet, nonce, height, operation) {
  const env = seal(wallet, {
    version: '1',
    network: ledger.network,
    sender: wallet.address,
    nonce: String(nonce),
    validThrough: String(height + 50n),
    operation,
  });
  return ledger.submit(env, height);
}

describe('Mantra v5 Viśākhā Sakhī Saṁvat (VR) Integration', function () {
  it('computes VR snapshot and deterministic sky seals, rejecting tampered astronomy', function () {
    const snap = vrSnapshotCached(Date.now(), 1);
    assert.ok(snap.vrYear >= 5254);
    assert.ok(snap.chandraMasa.length > 0);
    assert.equal(snap.site, 'Mathurā');

    const sky = buildVrSkySeal(542227, 52034721209457n, 0); // VR 0 Barsana
    assert.equal(sky.vrYear, '0');
    assert.equal(sky.vara, 'Somavāra');
    assert.equal(sky.grahas.length, 9);
    verifyVrSkySeal(sky);

    assert.throws(() => verifyVrSkySeal({ ...sky, tithi: '9' }), /VR_SKY_SEAL_MISMATCH/);
  });

  it('commits monotonic vr-anchor, edition vrSeal, and deterministic Sūtra VR builtins in v5', function () {
    const network = 'b'.repeat(64);
    const publisher = createWallet();
    const caller = createWallet();
    const ledger = new Ledger(network);
    ledger.version = '4';
    ledger.satyaPublisher = publisher.address;
    ledger.lock(publisher.address, (1000n * 10n ** 18n).toString());
    ledger.lock(caller.address, (1000n * 10n ** 18n).toString());

    const sealVr0 = buildVrSkySeal(542227, 52034721209457n, 0);
    const sealVr5254 = buildVrSkySeal(2461384, 72501451005042n, 1);

    // Must block v5 ops in v4
    const earlyAnchor = submitOp(ledger, publisher, 1, 10n, { kind: 'vr-anchor', seal: sealVr0 });
    assert.equal(earlyAnchor.ok, false);
    assert.equal(earlyAnchor.code, 'VR_V5_ONLY');

    const earlyEd = prepareEdition(Buffer.from('ॐ श्रीराधिकायै नमः', 'utf8'), {
      title: 'Rādhā Stava',
      author: 'Yugala',
      coverSha256: null,
      legacyId: null,
      vrSeal: sealVr0,
    });
    const earlyOpen = submitOp(ledger, publisher, 2, 11n, { kind: 'edition-open', manifest: earlyEd.manifest });
    assert.equal(earlyOpen.ok, false);
    assert.equal(earlyOpen.code, 'EDITION_VR_SEAL_V5_ONLY');

    // Upgrade to v5 cleanly
    ledger.upgradeToV5();
    const r0 = submitOp(ledger, publisher, 3, 12n, { kind: 'vr-anchor', seal: sealVr5254 });
    assert.equal(r0.ok, true);
    assert.equal(r0.vrAnchor, sealVr5254.sealSha256);

    // Reject backwards TT timestamp
    const backwards = submitOp(ledger, publisher, 4, 13n, { kind: 'vr-anchor', seal: sealVr0 });
    assert.equal(backwards.ok, false);
    assert.equal(backwards.code, 'VR_ANCHOR_ORDER');

    // Publish edition with verified VR Sky Seal
    const opened = submitOp(ledger, publisher, 5, 14n, { kind: 'edition-open', manifest: earlyEd.manifest });
    assert.equal(opened.ok, true);
    assert.equal(opened.vrSeal, sealVr0.sealSha256);

    // Deploy Sūtra contract reading deterministic संवत्, तिथिः, नक्षत्रम्, अहर्गणः
    const source = [
      'संविदा कालसाक्षी ।',
      'संज्ञा अङ्कः पूर्णाङ्कः = ० ।',
      'संज्ञा तिथिचिह्नम् पूर्णाङ्कः = ० ।',
      'अधिकारः मुद्रय() {',
      '  आवश्यकम् संवत् ≥ ५२५४ ।',
      '  स्थापय अङ्कः = संवत् ।',
      '  स्थापय तिथिचिह्नम् = तिथिः + नक्षत्रम् + अहर्गणः × ० ।',
      '}',
    ].join('\n');

    const dep = submitOp(ledger, publisher, 6, 15n, { kind: 'deploy', source });
    assert.equal(dep.ok, true);
    const call = submitOp(ledger, caller, 1, 16n, { kind: 'call', contract: dep.contract, entry: 'मुद्रय', args: [], value: '0' });
    assert.equal(call.ok, true);

    // Restore full v5 state and confirm stateCommitment determinism
    const { state, root } = ledger.commitment();
    const restored = Ledger.restore(state, root);
    assert.equal(restored.version, '5');
    assert.equal(restored.vrAnchors.length, 1);
    assert.equal(restored.contracts.get(dep.contract).state.get('अङ्कः'), 5254n);
  });
});
