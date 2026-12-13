import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Wallet } from 'ethers';
import { DEFAULT_RPC, generateWallet, encryptKeystore, decryptKeystore, sealTransaction, formatNila } from '../src/crypto.js';
import { MAINNET, LEGACY_GENESIS, normalizeRpc, assertNetwork, prepareTransfer, restoreProfiles, requestLegacyProof } from '../src/wallet-policy.js';
import { formatTithiLabel, formatVrStripText, formatVrTxLabel, liveVrSnapshot, vrFromUnixMs } from '../src/vr-calendar.js';

const require = createRequire(import.meta.url);
const paniniWalletPath = ['../../mantra-v3/panini/wallet.cjs', '../../kasturi-rta/panini/wallet.cjs']
  .map(p => new URL(p, import.meta.url))
  .find(u => existsSync(u));
const { authenticate } = require(paniniWalletPath.pathname);
const account = char => 'निल१' + char.repeat(64);
const status = { name: 'Mantra', network: MAINNET, height: '700000' };

test('validates a transfer exactly without rounding or using a stale balance', () => {
  const body = prepareTransfer({ recipient: account('a'), sender: account('b'), amount: '0.000000000000000001', balance: '1' });
  assert.deepEqual(body, { kind: 'send', to: account('a'), amount: '1' });
  assert.equal(formatNila('1'), '0.000000000000000001');
  assert.equal(formatNila('9999999999999999999999'), '9,999.999999999999999999');
  assert.throws(() => prepareTransfer({ recipient: account('a'), sender: account('b'), amount: '2', balance: '1' }), /exceeds/);
  assert.throws(() => prepareTransfer({ recipient: account('b'), sender: account('b'), amount: '1', balance: '1' }), /other than/);
});

test('pins mainnet, and requires an explicit fingerprint on another endpoint', () => {
  assert.equal(assertNetwork(status, DEFAULT_RPC), status);
  assert.throws(() => assertNetwork({ ...status, network: 'b'.repeat(64) }, DEFAULT_RPC), /trusted/);
  assert.throws(() => assertNetwork(status, 'http://127.0.0.1:19042'), /trusted/);
  assert.equal(assertNetwork(status, 'http://127.0.0.1:19042', MAINNET), status);
  assert.throws(() => normalizeRpc('http://external.example'));
  assert.throws(() => normalizeRpc('https://user:pass@external.example'));
  assert.equal(normalizeRpc(DEFAULT_RPC + '/'), DEFAULT_RPC);
});

test('retains an encrypted pre-upgrade wallet and produces a node-compatible hybrid signature', async () => {
  const wallet = generateWallet();
  const backup = await encryptKeystore(wallet, 'test-only encrypted vault passphrase');
  const profiles = restoreProfiles({ keystore: backup, activeAddress: wallet.address });
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].keystore, backup);
  assert.equal(restoreProfiles({ accounts: profiles, keystore: backup, activeAddress: wallet.address }).length, 1);
  const unlocked = await decryptKeystore(backup, 'test-only encrypted vault passphrase');
  const raw = sealTransaction(unlocked, { version: '1', network: MAINNET, sender: wallet.address, nonce: '1', validThrough: '700100',
    operation: { kind: 'send', to: account('a'), amount: '1' } });
  assert.equal(authenticate(Buffer.from(raw), MAINNET, 700000n).body.operation.amount, '1');
});

test('legacy migration asks only for account selection and an EIP-712 signature and verifies the recovered owner', async () => {
  const legacy = Wallet.createRandom();
  const pending = { chainId: '108108', legacyGenesis: LEGACY_GENESIS, checkpointHeight: '282239', checkpointHash: '0x' + '1'.repeat(64),
    allocationRoot: '2'.repeat(64), claimCutoffHeight: '930239', entries: [[legacy.address, { wei: '5' }]] };
  const methods = [];
  const provider = { request: async ({ method, params }) => {
    methods.push(method);
    if (method === 'eth_requestAccounts') return [legacy.address];
    if (method === 'eth_chainId') return '0x1a64c';
    if (method === 'eth_getBlockByNumber') return { hash: LEGACY_GENESIS };
    const { domain, types: { BindLegacyWallet }, message } = JSON.parse(params[1]);
    assert.equal(message.nativeAccount, account('c'));
    assert.equal(message.checkpointHash, pending.checkpointHash);
    return legacy.signTypedData(domain, { BindLegacyWallet }, message);
  } };
  assert.equal((await requestLegacyProof(provider, pending, status, account('c'))).legacyAddress, legacy.address.toLowerCase());
  assert.deepEqual(methods, ['eth_requestAccounts','eth_chainId','eth_getBlockByNumber','eth_signTypedData_v4']);
  await assert.rejects(requestLegacyProof(provider, pending, { ...status, height: pending.claimCutoffHeight }, account('c')), /window has ended/);
});

test('computes deterministic Viśākhā Sakhī Saṁvat calendar snapshots and ticks Mathurā VR-MT and Ghaṭī', () => {
  const base = vrFromUnixMs(Date.UTC(2026, 11, 13, 11, 49, 17));
  assert.equal(base.vrYear, 5254);
  assert.match(base.vrMt, /^\d{2}:\d{2}:\d{2}$/);
  assert.equal(formatTithiLabel(5, 'Shukla'), 'Pañcamī (5)');
  assert.equal(formatTithiLabel(15, 'Krishna'), 'Amāvāsyā (15)');
  const snap = {
    vrYear: 5254,
    chandraMasa: 'Mārgaśīrṣa',
    solarMasa: 'Vṛścika',
    paksha: 'Shukla',
    tithi: 5,
    nakshatra: 'Śravaṇa',
    pada: 2,
    vara: 'Ravivāra',
    ritu: 'Hemanta',
    ghati: '25:46:12',
    vrMt: '16:59:52',
    site: 'Mathurā',
  };
  const live = liveVrSnapshot(snap, 1000, 11000);
  assert.equal(live.vrMt, '17:00:02');
  assert.equal(live.ghati, '25:46:37');
  assert.match(formatVrStripText(live), /VR 5254 · Mārgaśīrṣa Śukla 5 · Śravaṇa · Ravivāra · 17:00:02 VR-MT/);
  assert.equal(formatVrTxLabel(snap), 'VR 5254 · Mārgaśīrṣa Śukla 5 · Ghaṭī 25:46:12');
});
