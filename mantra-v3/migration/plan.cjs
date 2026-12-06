'use strict';

const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { AbiCoder, getAddress, keccak256, ZeroAddress, ZeroHash } = require('ethers');
const { CHAIN_ID, GENESIS_HASH, LIVE_RTA, stringify } = require('../scripts/chain.cjs');
const { canonical, digest, uint } = require('../panini/format.cjs');
const { authenticateBlock, check } = require('./legacy.cjs');
const { accountProof, EMPTY_CODE } = require('./trie.cjs');
const { miningWindow } = require('./rta.cjs');

const lowercase = value => getAddress(value).toLowerCase();
const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const normalized = value => JSON.parse(JSON.stringify(value, (_, item) => typeof item === 'number' ? String(item) : item));
const amount = (s, key) => uint(s[key]);
const sum = list => list.reduce((total, value) => total + BigInt(value), 0n);

function catalogFrom(report) {
  const catalog = normalized(report.catalog);
  const known = new Map();
  const nftOwners = new Map();
  for (const nft of catalog.nfts) {
    const key = lowercase(nft.collection) + '|' + uint(nft.tokenId);
    check(!nftOwners.has(key) && lowercase(nft.owner) !== ZeroAddress, 'Duplicate or burned active NFT');
    nftOwners.set(key, nft);
  }
  for (const record of catalog.records) {
    const id = keccak256(AbiCoder.defaultAbiCoder().encode(['uint8','bytes32'], [uint(record.kind, 4n), record.contentSha256]));
    const previous = known.get(record.previousId);
    check(record.id === id && !known.has(id) && (record.previousId === ZeroHash || previous?.kind === record.kind), 'Invalid Satya revision graph');
    check(!record.hasNft || nftOwners.has(report.contracts.satya + '|' + BigInt(id)), 'Missing owner for Satya NFT');
    known.set(id, record);
  }
  const edition = Buffer.from(catalog.edition.archiveBase64, 'base64');
  check(BigInt(edition.length) === uint(catalog.edition.archiveLength) &&
    '0x' + createHash('sha256').update(edition).digest('hex') === catalog.edition.archiveSha256, 'Edition archive is incomplete');
  return catalog;
}

function buildPlan(report) {
  const checkpoint = report.checkpoint;
  check(checkpoint.chainId === CHAIN_ID.toString() && checkpoint.genesisHash === GENESIS_HASH &&
    Number(BigInt(checkpoint.block.number)) === checkpoint.height, 'Wrong migration checkpoint');
  authenticateBlock(checkpoint.block);
  const balances = new Map();
  for (const row of report.accounts) {
    const key = lowercase(row.address);
    check(!balances.has(key) && key === lowercase(row.proof.address), 'Duplicate or mismatched account proof');
    accountProof(checkpoint.block.stateRoot, row.proof);
    check(BigInt(row.proof.balance) === amount(row, 'balanceWei') && row.proof.codeHash === row.codeHash &&
      row.proof.storageHash === row.storageRoot, 'Account data does not match its proof');
    balances.set(key, row);
  }
  const { mining, validators, corpora } = report.protocol;
  const proof = balances.get(LIVE_RTA.engine)?.proof;
  const provenSlots = new Map(proof?.storageProof?.map(entry => [BigInt(entry.key), BigInt(entry.value)]));
  const slot = name => BigInt(keccak256(Buffer.from('kasturichain.rta.mint.' + name + '.v1', 'utf8')));
  check(proof?.codeHash === LIVE_RTA.engineCodeHash && provenSlots.get(slot('requested')) === amount(mining, 'mintRequested') &&
    provenSlots.get(slot('fulfilled')) === amount(mining, 'mintFulfilled'), 'Mining issuance counters require storage proofs');
  for (const [index, name] of ['epoch','start','nextStart','target'].entries()) {
    check(provenSlots.get(BigInt(5 + index)) === amount(mining.anchor, name), 'Mining anchor lacks its storage proof');
  }
  const nativeWindow = JSON.parse(stringify(miningWindow(mining, checkpoint.height + 1)));
  check(canonical(mining.firstNativeWindow) === canonical(nativeWindow), 'First native mining window differs from the anchored clock');
  for (const item of report.runtime) {
    check(keccak256(item.bytecode) === balances.get(item.address)?.codeHash && item.codeHash === balances.get(item.address).codeHash,
      'Invalid archived runtime');
  }
  check(amount(mining, 'minedPaid') <= amount(mining, 'mintFulfilled') && amount(mining, 'mintFulfilled') <= amount(mining, 'mintRequested') &&
    amount(mining, 'mintRequested') <= amount(mining, 'MAX_MINED'), 'Mining liabilities exceed the issuance cap');
  const opening = sum(Object.values(require('../config/mainnet.genesis.original.json').alloc).map(row => row.balance));
  const supply = opening + amount(mining, 'mintFulfilled');
  check(sum([...balances.values()].map(row => row.balanceWei)) === supply, 'Proven balance total is incomplete');
  const claimants = new Map();
  const custodies = [];
  const rights = (key, kind, details) => {
    const owner = lowercase(key);
    const account = balances.get(owner);
    check(account, 'Missing account proof for rights holder ' + owner);
    if (!claimants.has(owner)) claimants.set(owner, { legacyAddress: owner, codeHash: account.codeHash, rights: [] });
    claimants.get(owner).rights.push({ kind, ...normalized(details) });
  };
  for (const account of balances.values()) {
    if (!amount(account, 'balanceWei')) continue;
    if (account.codeHash === EMPTY_CODE) rights(account.address, 'balance', { wei: account.balanceWei });
    else custodies.push({ legacyAddress: account.address, wei: account.balanceWei });
  }
  for (const item of mining.miners) {
    if (amount(item.bond, 'amount')) rights(item.miner, 'mining-bond', item.bond);
    if (amount(item.reward, 'amount')) rights(item.miner, 'reward-credit', item.reward);
  }
  const liveClaims = mining.claims.filter(item => item.status !== 'expired');
  for (const item of liveClaims) rights(item.miner, 'proof-rta-claim', item);
  for (const item of validators.positions) if (amount(item, 'bond')) rights(item.address, 'validator-bond', item);
  const catalog = catalogFrom(report);
  for (const nft of catalog.nfts) rights(nft.owner, 'nft', { collection: nft.collection, tokenId: nft.tokenId });
  for (const [key, wei] of catalog.proceeds) if (uint(wei)) rights(key, 'market-proceeds', { wei });
  rights(catalog.publisher, 'satya-publisher', {});
  rights(corpora.owner, 'akshara-governor', {});
  if (lowercase(corpora.pendingOwner) !== ZeroAddress) rights(corpora.pendingOwner, 'akshara-pending-governor', {});
  const bonds = sum(mining.miners.map(item => item.bond.amount));
  const miningFunded = amount(mining, 'mintFulfilled') - amount(mining, 'minedPaid');
  const miningRequested = amount(mining, 'mintRequested') - amount(mining, 'minedPaid');
  const validatorBonds = sum(validators.positions.map(item => item.bond));
  const proceeds = sum(catalog.proceeds.map(([, wei]) => wei));
  check(bonds === amount(mining, 'postedBonds') && sum(mining.miners.map(item => item.reward.amount)) === miningRequested,
    'Mining position and reward totals do not reconcile');
  for (const [key, required] of [[report.contracts.mining, bonds + miningFunded], [report.contracts.validators, validatorBonds],
    [report.contracts.market, proceeds]]) {
    check(amount(balances.get(key), 'balanceWei') >= required, 'Contract custody cannot cover liabilities');
  }
  const entitlements = [...claimants.values()].sort((a, b) => order(a.legacyAddress, b.legacyAddress));
  const escrow = { custodies, miningBondsWei: String(bonds), fundedRewardsWei: String(miningFunded),
    unfundedRequestedWei: String(miningRequested - miningFunded), unclaimedProofRewardsWei: String(sum(liveClaims.map(item => item.amount))),
    validatorBondsWei: String(validatorBonds), marketProceedsWei: String(proceeds),
    remainingIssuanceCapWei: String(amount(mining, 'MAX_MINED') - amount(mining, 'mintRequested')) };
  const anchor = { chainId: checkpoint.chainId, legacyGenesis: checkpoint.genesisHash, height: String(checkpoint.height),
    blockHash: checkpoint.block.hash, stateRoot: checkpoint.block.stateRoot, receiptsRoot: checkpoint.block.receiptsRoot };
  const commitment = { anchor, firstNativeHeight: String(BigInt(anchor.height) + 1n), nativeParent: anchor.blockHash,
    supplyWei: String(supply), escrow, entitlements, catalogRoot: digest('Mantra/Satya/catalog/v1', catalog),
    protocolRoot: digest('Mantra/legacy/protocol/v1', normalized(report.protocol)),
    runtimeRoot: digest('Mantra/legacy/runtime/v1', normalized(report.runtime)),
    unclassifiedContracts: normalized(report.otherContracts) };
  const allocationRoot = digest('Mantra/legacy/migration-plan/v1', commitment);
  return { commitment, allocationRoot, catalog, readiness: 'rehearsal-only' };
}

function validatePlan(plan) {
  const { commitment, catalog, allocationRoot } = plan;
  check(commitment.anchor.chainId === CHAIN_ID.toString() && commitment.anchor.legacyGenesis === GENESIS_HASH &&
    commitment.nativeParent === commitment.anchor.blockHash && uint(commitment.firstNativeHeight) === uint(commitment.anchor.height) + 1n,
  'Invalid migration lineage');
  check(allocationRoot === digest('Mantra/legacy/migration-plan/v1', commitment) &&
    commitment.catalogRoot === digest('Mantra/Satya/catalog/v1', catalog), 'Migration or catalog commitment mismatch');
  return plan;
}

function main() {
  const { values } = parseArgs({ options: { inventory: { type: 'string' }, out: { type: 'string' } } });
  check(values.inventory && values.out, 'Use --inventory and --out');
  const plan = validatePlan(buildPlan(JSON.parse(readFileSync(values.inventory, 'utf8'))));
  process.umask(0o077);
  writeFileSync(values.out, canonical(plan) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(stringify({ allocationRoot: plan.allocationRoot, catalogRoot: plan.commitment.catalogRoot, anchor: plan.commitment.anchor,
    claimants: plan.commitment.entitlements.length, escrow: plan.commitment.escrow, readiness: plan.readiness }));
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.stack); process.exitCode = 1; }
}

module.exports = { buildPlan, validatePlan };
