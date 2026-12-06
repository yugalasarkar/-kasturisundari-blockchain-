'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { keccak256, parseEther, toQuantity } = require('ethers');
const { ROOT, artifact, deploy } = require('../scripts/chain.cjs');
const { createConfig, finalizedHeight, labIdentity, networkId, replay } = require('./anchor.cjs');
const { approve, createWallet, seal } = require('./wallet.cjs');
const { activationPlan, activationId, blockId, makePolicy, NativeChain, verifyJournal } = require('./continuation.cjs');
const { digest } = require('./format.cjs');

const ether = parseEther;

async function txReceipt(transaction) {
  const receipt = await (await transaction).wait();
  assert.equal(receipt.status, 1);
  return receipt;
}

async function finalizedAt(provider, height) {
  for (let i = 0; i < 120; ++i) {
    if (await finalizedHeight(provider) >= height) return;
    await delay(500);
  }
  throw new Error('finalized RPC never reached the rehearsal checkpoint');
}

async function rehearse({ provider, legacy, relay, historic, witnesses = [], opts = {}, afterSubmissions }) {
  const chain = await labIdentity(provider);
  const genesis = chain.genesis.hash;
  const oldPayment = await txReceipt(legacy.sendTransaction({ to: historic, value: ether('3'), ...opts }));
  const baselineBlock = oldPayment.blockNumber;
  const oldHeader = await provider.send('eth_getBlockByNumber', [toQuantity(baselineBlock), false]);
  const oldBalance = await provider.getBalance(historic);
  const start = Number(BigInt(oldHeader.timestamp)) + 86400;
  const { instance: oldVault } = await deploy('FounderTimelockVault', legacy, [historic, start, start, start + 1080],
    { value: ether('5'), ...opts });
  const oldVaultAddress = await oldVault.getAddress();
  const oldCode = await provider.getCode(oldVaultAddress);

  const { instance: inbox } = await deploy('PaniniInboxLab', legacy, [], opts);
  const inboxAddress = await inbox.getAddress();
  const config = await createConfig(provider, BigInt(baselineBlock), inboxAddress,
    keccak256(artifact('PaniniInboxLab').deployedBytecode));
  const network = networkId(config);
  const author = createWallet();
  const guest = createWallet();
  const relayAddress = await relay.getAddress();
  assert.notEqual(relayAddress.toLowerCase(), (await legacy.getAddress()).toLowerCase());

  const published = inbox.connect(relay);
  await txReceipt(inbox.lock('0x' + author.address.slice('निल१'.length), { value: ether('10'), ...opts }));
  const envelope = (wallet, nonce, operation) => {
    const body = { version: '1', network, sender: wallet.address, nonce: String(nonce),
      validThrough: String(baselineBlock + 1000), operation };
    return { body, raw: seal(wallet, body) };
  };

  const transfer = envelope(author, 1, { kind: 'send', to: guest.address, amount: ether('2').toString() });
  await txReceipt(published.submit(transfer.raw, opts));
  await txReceipt(published.submit(transfer.raw, opts));
  const source = readFileSync(join(ROOT, 'examples', 'निधिः.मन्त्र'), 'utf8');
  const deployed = envelope(author, 2, { kind: 'deploy', source });
  await txReceipt(published.submit(deployed.raw, opts));
  const id = digest('KasturiChain/सूत्र/transaction/v1', deployed.body);
  const nativeContract = 'सूत्र१' + digest('KasturiChain/सूत्र/contract/v1', { network, id });
  const deposit = envelope(author, 3, { kind: 'call', contract: nativeContract, entry: 'निक्षेपः',
    args: [], value: ether('4').toString() });
  await txReceipt(published.submit(deposit.raw, opts));
  const bad = envelope(guest, 1, { kind: 'call', contract: nativeContract, entry: 'मोचनम्',
    args: [guest.address, ether('2').toString()], value: ether('1').toString() });
  await txReceipt(published.submit(bad.raw, opts));
  const release = envelope(author, 4, { kind: 'call', contract: nativeContract, entry: 'मोचनम्',
    args: [guest.address, ether('1').toString()], value: '0' });
  await txReceipt(published.submit(release.raw, opts));
  await assert.rejects(published.close.staticCall(), /NotCoordinator/);
  const final = await txReceipt(inbox.close(opts));
  await assert.rejects(published.submit.staticCall(release.raw), /OrderingClosed/);
  await assert.rejects(inbox.lock.staticCall('0x' + author.address.slice('निल१'.length), { value: 1n }), /OrderingClosed/);
  const subsequentLegacy = await txReceipt(legacy.sendTransaction({ to: relayAddress, value: 1n, ...opts }));
  assert(subsequentLegacy.blockNumber > final.blockNumber);
  if (afterSubmissions) await afterSubmissions();

  const cutoff = BigInt(final.blockNumber);
  const endpoints = [provider, ...witnesses];
  await Promise.all(endpoints.map(endpoint => finalizedAt(endpoint, cutoff)));
  const results = await Promise.all(endpoints.map(endpoint => replay(endpoint, config, { through: cutoff })));
  const [first] = results;
  for (const item of results) assert.deepEqual(item, first);
  assert.deepEqual(first, await replay(provider, config, { through: cutoff }));
  assert.deepEqual(first.receipts.map(receipt => receipt.ok ? 'OK' : receipt.code),
    ['OK', 'REPLAY_OR_NONCE', 'OK', 'OK', 'REQUIRE', 'OK']);
  const balances = new Map(first.state.balances);
  assert.equal(balances.get(author.address), ether('4').toString());
  assert.equal(balances.get(guest.address), ether('3').toString());
  assert.equal(balances.get(nativeContract), ether('3').toString());
  assert.equal(first.state.locked, ether('10').toString());
  assert.equal(await provider.getBalance(inboxAddress), ether('10'));
  const contractState = new Map(first.state.contracts).get(nativeContract).state;
  assert.equal(new Map(contractState).get('सञ्चयः'), ether('3').toString());
  const preservesHistory = await Promise.all(endpoints.map(async endpoint => {
    const currentGenesis = await endpoint.send('eth_getBlockByNumber', ['0x0', false]);
    const historicHeader = await endpoint.send('eth_getBlockByNumber', [toQuantity(baselineBlock), false]);
    assert.equal(currentGenesis.hash, genesis);
    assert.equal(historicHeader.hash, oldHeader.hash);
    assert.equal(await endpoint.getBalance(historic), oldBalance);
    assert.equal(await endpoint.getCode(oldVaultAddress), oldCode);
    return true;
  }));
  assert(preservesHistory.every(Boolean));
  assert.equal(await oldVault.allocation(), ether('5'));

  const validators = Array.from({ length: 4 }, () => createWallet());
  const trust = validators.map(wallet => wallet.keys);
  const policy = makePolicy(trust);
  const plan = activationPlan(first.checkpoint, policy);
  const votes = (phase, subject) => validators.slice(0, 3).map(wallet => approve(wallet, phase, subject));
  const activation = { checkpoint: first.checkpoint, state: first.state,
    certificate: votes('ACTIVATE', activationId(plan)) };
  assert.throws(() => new NativeChain({ ...activation, certificate: activation.certificate.slice(0, 2) }, trust),
    error => error.code === 'QUORUM_THRESHOLD');
  const [vote, ...remaining] = activation.certificate;
  assert.throws(() => new NativeChain({ ...activation, certificate: [vote, vote, ...remaining.slice(0, 1)] }, trust),
    error => error.code === 'QUORUM_VOTER');
  const continuation = new NativeChain(activation, trust);
  const nativeEnvelope = (wallet, nonce, operation) => seal(wallet, { version: '1', network: plan.network,
    sender: wallet.address, nonce: String(nonce), validThrough: String(cutoff + 10n), operation }).toString('base64');
  const firstNativeBlock = continuation.propose([release.raw.toString('base64'), nativeEnvelope(author, 5, {
    kind: 'call', contract: nativeContract, entry: 'मोचनम्',
    args: [guest.address, ether('1').toString()], value: '0',
  })]);
  const firstNativeCertificate = votes('BLOCK', blockId(firstNativeBlock.header));
  const firstNativeResult = continuation.append(firstNativeBlock, firstNativeCertificate);
  assert.equal(firstNativeBlock.header.parent, first.checkpoint.hash);
  assert.equal(firstNativeBlock.header.height, String(cutoff + 1n));
  assert.deepEqual(firstNativeResult.receipts.map(receipt => receipt.ok ? 'OK' : receipt.code), ['DOMAIN_EXPIRED', 'OK']);

  const secondBlock = continuation.propose([nativeEnvelope(guest, 2, {
    kind: 'send', to: author.address, amount: ether('1').toString(),
  })]);
  const secondCertificate = votes('BLOCK', blockId(secondBlock.header));
  assert.throws(() => continuation.append({ ...secondBlock, transactions: [] }, secondCertificate),
    error => error.code === 'BLOCK_DIVERGENCE');
  const secondResult = continuation.append(secondBlock, secondCertificate);
  assert.equal(secondBlock.header.parent, firstNativeResult.hash);
  assert.equal(secondBlock.header.height, String(cutoff + 2n));
  assert(secondResult.receipts[0].ok);
  const journal = { activation, blocks: [
    { block: firstNativeBlock, certificate: firstNativeCertificate },
    { block: secondBlock, certificate: secondCertificate },
  ] };
  const offline = verifyJournal(journal, trust);
  assert.equal(offline.root, secondResult.root);
  const finalBalances = new Map(offline.state.balances);
  assert.equal(finalBalances.get(author.address), ether('5').toString());
  assert.equal(finalBalances.get(guest.address), ether('3').toString());
  assert.equal(finalBalances.get(nativeContract), ether('2').toString());
  assert.equal(offline.state.locked, first.state.locked);
  const report = {
    chainId: chain.chainId, genesisHash: genesis, beforeHash: oldHeader.hash, finalizedHeight: cutoff.toString(),
    finalizedHash: first.checkpoint.hash, nativeRoot: first.checkpoint.root, checkpointId: first.checkpointId,
    peers: endpoints.length, legacyInbox: inboxAddress, relay: relayAddress, oldContract: oldVaultAddress,
    nativeContract, nativeAccounts: [author.address, guest.address], nativeBalances: first.state.balances,
    lockedWei: first.state.locked, outcomes: first.receipts.map(receipt => receipt.ok ? 'OK' : receipt.code),
    firstNativeHeight: firstNativeBlock.header.height, firstNativeParent: firstNativeBlock.header.parent,
    nativeHeight: offline.height, nativeHead: offline.hash, finalNativeRoot: offline.root, finalNativeBalances: offline.state.balances,
    legacyStillProducedAt: String(subsequentLegacy.blockNumber), quorum: '3-of-4 Ed25519 + ML-DSA-65',
  };
  return { report, journal, trust };
}

module.exports = { rehearse };
