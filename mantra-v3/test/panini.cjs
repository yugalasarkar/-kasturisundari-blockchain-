'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { ethers, network } = require('hardhat');
const { compile } = require('../panini/language.cjs');
const { canonical } = require('../panini/format.cjs');
const { Ledger } = require('../panini/ledger.cjs');
const { createWallet, loadWallet, saveWallet, seal, authenticate } = require('../panini/wallet.cjs');
const { rehearse } = require('../panini/rehearsal.cjs');
const { reserveVote } = require('../panini/native-cli.cjs');

const NATIVE_CHAIN = 'dc'.repeat(32);
const minimal = 'संविदा कोशः ।\nअधिकारः पठनम् () { आवश्यकम् सत्यम् । }';
const body = (wallet, nonce, operation) => ({
  version: '1', sender: wallet.address, network: NATIVE_CHAIN, nonce: String(nonce), validThrough: '25', operation,
});
const expects = (fn, code) => assert.throws(fn, error => error.code === code);

describe('Mantra native contract engine and wallet', function () {
  it('compiles Sanskrit rules and rejects stray spellings, controls, floats and untyped expressions', function () {
    const program = compile(minimal);
    assert.equal(program.name, 'कोशः');
    assert(program.rules.has('पठनम्'));
    expects(() => compile(minimal.replace('कोशः', 'Vault')), 'SOURCE_TOKEN');
    expects(() => compile(minimal.replace('कोशः', 'को\u200dशः')), 'SOURCE_TOKEN');
    expects(() => compile(minimal.replace('सत्यम्', '१२.१')), 'SOURCE_TOKEN');
    expects(() => compile(minimal.replace('सत्यम्', 'कर्तृ + १')), 'SOURCE_TYPE');
    expects(() => compile(minimal.replace('सत्यम्', 'गुप्तम् = ०')), 'SOURCE_UNBOUND');
    expects(() => compile(minimal.replace('पठनम् ()', 'पठनम् (द्रव्यम् पूर्णाङ्कः, द्रव्यम् सत्यता)')), 'SOURCE_ARGUMENTS');
  });

  it('unlocks an encrypted native wallet and verifies both independently generated signatures', function () {
    const folder = mkdtempSync(join(tmpdir(), 'sutra-test-'));
    try {
      const wallet = createWallet();
      const filepath = join(folder, 'wallet.json');
      const password = 'rehearsal-only-' + wallet.address;
      saveWallet(filepath, wallet, password);
      assert.equal(statSync(filepath).mode & 0o077, 0);
      const restored = loadWallet(filepath, password);
      assert.equal(restored.address, wallet.address);
      expects(() => loadWallet(filepath, password + '!'), 'KEYSTORE_AUTH');
      const op = { kind: 'send', to: createWallet().address, amount: '1' };
      const raw = seal(restored, body(restored, 1, op));
      assert.equal(authenticate(raw, NATIVE_CHAIN, 10n).body.sender, wallet.address);
      const original = JSON.parse(raw);
      const missing = { ...original, signatures: { ed25519: original.signatures.ed25519 } };
      expects(() => authenticate(Buffer.from(canonical(missing)), NATIVE_CHAIN, 10n), 'STRUCTURE');
      const tampered = { ...original, body: { ...original.body, operation: { ...op, amount: '2' } } };
      expects(() => authenticate(Buffer.from(canonical(tampered)), NATIVE_CHAIN, 10n), 'SIGNATURE');
      const invalidPq = { ...original, signatures: { ...original.signatures,
        'ml-dsa-65': Buffer.alloc(3309).toString('base64') } };
      expects(() => authenticate(Buffer.from(canonical(invalidPq)), NATIVE_CHAIN, 10n), 'SIGNATURE');
      expects(() => authenticate(raw, '44'.repeat(32), 10n), 'DOMAIN_EXPIRED');
      expects(() => authenticate(raw, NATIVE_CHAIN, 26n), 'DOMAIN_EXPIRED');
      expects(() => authenticate(Buffer.from(JSON.stringify(original, null, 1)), NATIVE_CHAIN, 10n), 'ENVELOPE_CANONICAL');
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });

  it('rejects invariant failures atomically and applies shared rules to every entry', function () {
    const ledger = new Ledger(NATIVE_CHAIN);
    const owner = createWallet();
    const guest = createWallet();
    ledger.lock(owner.address, '1000');
    ledger.lock(guest.address, '5');
    const source = `संविदा कोशः ।
संज्ञा सञ्चयः पूर्णाङ्कः = ० ।
परिभाषा कर्तृ = स्वामी ।
नियमः सञ्चयः = शेषम् ।
अधिकारः निक्षेपः () { स्थापय सञ्चयः = सञ्चयः + निवेशः । }
अधिकारः विपर्यासः () { प्रेषय स्वामी, १ । स्थापय सञ्चयः = ० । }`;
    const apply = (wallet, nonce, op) => ledger.submit(seal(wallet, body(wallet, nonce, op)), 10n);
    const deployed = apply(owner, 1, { kind: 'deploy', source });
    assert(deployed.ok);
    const contract = deployed.contract;
    const call = (entry, value) => ({ kind: 'call', contract, entry, value, args: [] });
    assert(apply(owner, 2, call('निक्षेपः', '10')).ok);
    assert.equal(apply(guest, 1, call('निक्षेपः', '1')).code, 'SHARED_RULE');
    assert.equal(apply(owner, 3, call('विपर्यासः', '0')).code, 'INVARIANT');
    assert.equal(ledger.balance(owner.address), 990n);
    assert.equal(ledger.balance(contract), 10n);
    assert.equal(ledger.balance(guest.address), 5n);
    assert.equal(apply(owner, 3, call('विपर्यासः', '0')).code, 'REPLAY_OR_NONCE');
    assert.equal(new Map(ledger.commitment().state.contracts).get(contract).state[0][1], '10');
  });

  it('reserves durable local votes and refuses a second subject at the same height', function () {
    const folder = mkdtempSync(join(tmpdir(), 'sutra-votes-'));
    try {
      const member = createWallet().address;
      reserveVote(folder, member, 'BLOCK', NATIVE_CHAIN, '77', 'aa'.repeat(32));
      reserveVote(folder, member, 'BLOCK', NATIVE_CHAIN, '77', 'aa'.repeat(32));
      expects(() => reserveVote(folder, member, 'BLOCK', NATIVE_CHAIN, '77', 'bb'.repeat(32)), 'DOUBLE_VOTE');
      reserveVote(folder, member, 'BLOCK', NATIVE_CHAIN, '78', 'bb'.repeat(32));
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });

  it('continues from an existing finalized ledger while preserving the legacy block, balance and contract', async function () {
    await network.provider.send('hardhat_reset');
    const [legacy, relay, historic] = await ethers.getSigners();
    const { report: result } = await rehearse({ provider: ethers.provider, legacy, relay, historic: historic.address,
      afterSubmissions: () => network.provider.send('hardhat_mine', ['0x46']) });
    assert.equal(result.lockedWei, ethers.parseEther('10').toString());
    assert.match(result.checkpointId, /^[\da-f]{64}$/);
    assert.equal(result.firstNativeParent, result.finalizedHash);
    assert.equal(BigInt(result.nativeHeight), BigInt(result.finalizedHeight) + 2n);
  });
});
