'use strict';

const assert = require('node:assert/strict');
const { Wallet } = require('ethers');
const { CHAIN_ID, GENESIS_HASH, CAP, YEAR_BLOCKS } = require('../scripts/chain.cjs');
const { digest } = require('../panini/format.cjs');
const { approve, createWallet } = require('../panini/wallet.cjs');
const { bindingMessage, verifyBinding, verifyBindings } = require('../migration/bindings.cjs');
const { miningWindow, emissionSchedule } = require('../migration/rta.cjs');
const { EMPTY_CODE } = require('../migration/trie.cjs');

const hash = value => value.repeat(64);

function planFor(wallet) {
  const catalog = { records: [] };
  const blockHash = '0x' + hash('1');
  const commitment = { anchor: { chainId: CHAIN_ID.toString(), legacyGenesis: GENESIS_HASH, height: '281402', blockHash },
    nativeParent: blockHash, firstNativeHeight: '281403', catalogRoot: digest('Mantra/Satya/catalog/v1', catalog),
    entitlements: [{ legacyAddress: wallet.address.toLowerCase(), codeHash: EMPTY_CODE, rights: [{ kind: 'balance', wei: '400' }] }] };
  return { commitment, catalog, allocationRoot: digest('Mantra/legacy/migration-plan/v1', commitment) };
}

describe('Mantra live snapshot migration tools', function () {
  it('binds a legacy EOA to a hybrid wallet, the exact allocation, and the destination network', async function () {
    const old = Wallet.createRandom();
    const next = createWallet();
    const plan = planFor(old);
    const network = hash('2');
    const typed = bindingMessage(plan, network, old.address, next.keys);
    const entry = { legacyAddress: old.address, nativeKeys: next.keys,
      legacySignature: await old.signTypedData(typed.domain, typed.types, typed.message),
      nativeApproval: approve(next, 'BIND_WALLET', typed.subject) };
    assert.equal(verifyBinding(plan, network, entry).nativeAddress, next.address);
    assert.throws(() => verifyBinding(plan, hash('3'), entry), /Invalid signature/);
    const foreign = createWallet();
    assert.throws(() => verifyBinding(plan, network, { ...entry, nativeKeys: foreign.keys }), /Invalid signature/);
    assert.throws(() => verifyBinding(plan, network, { ...entry, nativeApproval: approve(foreign, 'BIND_WALLET', typed.subject) }), /APPROVAL_MEMBER/);
    assert.deepEqual(verifyBindings(plan, network, []).unresolved, [old.address.toLowerCase()]);
    assert.deepEqual(verifyBindings(plan, network, [entry]).unresolved, []);
  });

  it('preserves proven mining anchors, the 500-year cap and the original idle emission policy inputs', function () {
    const state = { anchor: { epoch: '62', start: '166696', nextStart: '166804', target: '55' },
      successfulEpochs: '1', forkBlock: '160000', endBlock: '3942160000' };
    const window = miningWindow(state, 166802);
    assert.equal(window.epoch, 62n);
    assert.equal(window.target, 55n);
    assert.equal(window.activeNow, true);
    assert.equal(miningWindow(state, 166804).epoch, 63n);
    assert.equal(miningWindow(state, 3942160000).activeNow, false);
    const before = emissionSchedule(160000, YEAR_BLOCKS);
    assert.equal(before(160000n), 0n);
    assert.equal(before(166804n) - before(166696n), 1093703004948978000n);
    assert.equal(before(3942160000n), CAP);
  });
});
