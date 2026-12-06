'use strict';

const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { parseArgs } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const { randomBytes } = require('node:crypto');
const { Ledger } = require('../panini/ledger.cjs');
const { mainnetActivationPlan, activationId, makePolicy, verifyJournal } = require('../panini/continuation.cjs');
const { approve, createWallet, saveWallet } = require('../panini/wallet.cjs');
const { restoreEdition, verifyImportedText } = require('../panini/editions.cjs');
const { restoreRtaState } = require('../panini/rta-native.cjs');
const { restoreLegacyPending, restoreSatyaNfts } = require('../panini/legacy-cutover.cjs');
const { canonical, requireRule, uint } = require('../panini/format.cjs');
const { validatePlan } = require('./plan.cjs');
const { verifyBindings } = require('./bindings.cjs');
const { YEAR_BLOCKS } = require('../scripts/chain.cjs');

const DEFAULT_CLAIM_CUTOFF_BLOCKS = 648_000n; // ~30 days at 4s blocks

function loadSeedProgress(seedDir, satyaRecords) {
  const editions = JSON.parse(readFileSync(join(seedDir, 'editions.json'), 'utf8'));
  const db = new DatabaseSync(join(seedDir, 'edition-seed.sqlite'), { readOnly: true });
  const recordById = new Map(satyaRecords.map(r => [r.id, r]));
  const progressMap = new Map();
  try {
    const stmt = db.prepare('SELECT position, bytes FROM edition_chunks WHERE edition = ? ORDER BY position');
    for (const { id, manifest } of editions) {
      const rec = recordById.get(manifest.legacyId);
      requireRule(rec, 'SATYA_IMPORT_RECORD');
      function* iter() {
        let idx = 0;
        for (const row of stmt.iterate(id)) {
          requireRule(idx++ === row.position, 'SATYA_EDITION_DATA_REQUIRED');
          yield row.bytes;
        }
      }
      progressMap.set(id, verifyImportedText(manifest, iter(), rec.contentSha256));
    }
  } finally {
    db.close();
  }
  return { editions, progressMap };
}

function buildMainnetCutoverState({
  plan,
  inventory,
  seedDir,
  validatorMembers,
  bindings = [],
  claimCutoffBlocks = DEFAULT_CLAIM_CUTOFF_BLOCKS,
  defaultEditionOwner = null,
}) {
  validatePlan(plan);
  const { commitment, allocationRoot, catalog } = plan;
  const { anchor, entitlements } = commitment;
  const policyKeys = validatorMembers.map(w => w.keys);
  const policy = makePolicy(policyKeys);
  const fallbackOwner = defaultEditionOwner || validatorMembers[0].address;

  const { editions: importedEditions, progressMap } = seedDir
    ? loadSeedProgress(seedDir, catalog.records)
    : { editions: [], progressMap: new Map() };

  // Build bindings map by legacy address (if any pre-cutover bindings supplied)
  const boundMap = new Map();
  if (bindings.length > 0) {
    // Note: pre-cutover bindings can bind directly when network is known, or via verified map
    for (const b of bindings) {
      boundMap.set(b.legacyAddress.toLowerCase(), b.nativeAddress);
    }
  }

  const ledger = new Ledger(allocationRoot);
  ledger.version = '3';
  ledger.locked = uint(commitment.supplyWei);
  ledger.satyaRecords = catalog.records.map(r => ({ ...r }));

  // Build Satya NFTs
  const nftsRaw = catalog.nfts.map(nft => {
    const legacyOwner = nft.owner.toLowerCase();
    const bound = boundMap.get(legacyOwner) ?? null;
    const recordId = '0x' + BigInt(nft.tokenId).toString(16).padStart(64, '0');
    return [nft.tokenId, {
      owner: bound,
      legacyOwner: bound ? null : legacyOwner,
      recordId,
      tokenUri: nft.tokenUri,
    }];
  });
  ledger.satyaNfts = restoreSatyaNfts(nftsRaw);

  // Build RTA state from verified inventory protocol
  const mining = inventory.protocol.mining;
  const corporaList = inventory.protocol.corpora.schedules ?? inventory.protocol.corpora.list ?? [];
  const corpora = corporaList.map(c => ({
    startEpoch: String(c.startEpoch),
    root: c.root,
    chunks: String(c.chunks),
    depth: String(c.depth),
    manifestHash: c.manifestHash,
  }));
  const governorLegacy = inventory.protocol.corpora.owner.toLowerCase();
  const publisherLegacy = catalog.publisher.toLowerCase();
  ledger.satyaPublisher = boundMap.get(publisherLegacy) ?? defaultEditionOwner ?? null;

  const rtaMiners = [];
  let rtaPostedBonds = 0n;
  let validatorEscrow = 0n;
  const legacyPendingEntries = [];

  for (const ent of entitlements) {
    const legacyAddr = ent.legacyAddress.toLowerCase();
    const nativeAddr = boundMap.get(legacyAddr) ?? null;
    let wei = 0n;
    let miningBondWei = 0n;
    let validatorBondWei = 0n;
    const nfts = [];
    const roles = [];
    for (const right of ent.rights) {
      if (right.kind === 'balance' || right.kind === 'reward-credit' || right.kind === 'market-proceeds') {
        wei += BigInt(right.wei ?? right.amount ?? '0');
      } else if (right.kind === 'mining-bond') {
        miningBondWei += BigInt(right.amount ?? '0');
      } else if (right.kind === 'validator-bond') {
        validatorBondWei += BigInt(right.bond ?? '0');
      } else if (right.kind === 'nft') {
        nfts.push(String(right.tokenId));
      } else if (right.kind === 'satya-publisher' || right.kind === 'akshara-governor') {
        roles.push(right.kind);
      }
    }

    if (nativeAddr) {
      if (wei > 0n) ledger.balances.set(nativeAddr, (ledger.balances.get(nativeAddr) ?? 0n) + wei);
      if (miningBondWei > 0n) {
        rtaMiners.push([nativeAddr, { bond: miningBondWei.toString(), lockUntil: '0', frozen: false }]);
        rtaPostedBonds += miningBondWei;
      }
      if (validatorBondWei > 0n) validatorEscrow += validatorBondWei;
    } else {
      legacyPendingEntries.push([legacyAddr, {
        wei: wei.toString(),
        miningBondWei: miningBondWei.toString(),
        validatorBondWei: validatorBondWei.toString(),
        nfts,
        roles,
      }]);
    }
  }

  // Account for any excess contract custody balance (if contract balance > listed liabilities)
  const expectedEscrow = rtaPostedBonds + validatorEscrow +
    legacyPendingEntries.reduce((s, [, v]) => s + BigInt(v.wei) + BigInt(v.miningBondWei) + BigInt(v.validatorBondWei), 0n);
  const currentBalances = Array.from(ledger.balances.values()).reduce((s, v) => s + v, 0n);
  const surplus = ledger.locked - (currentBalances + expectedEscrow);
  requireRule(surplus >= 0n, 'SUPPLY_OVERFLOW');
  if (surplus > 0n) {
    // Any unattributed wei in custody contracts remains locked in validatorEscrow
    validatorEscrow += surplus;
  }
  ledger.validatorEscrow = validatorEscrow;

  ledger.rta = restoreRtaState({
    forkBlock: String(mining.forkBlock),
    yearBlocks: String(mining.yearBlocks ?? YEAR_BLOCKS),
    endBlock: String(mining.endBlock),
    maxMined: String(mining.MAX_MINED),
    bondWei: String(mining.BOND_WEI ?? '100000000000000000000'),
    mintRequested: String(mining.mintRequested),
    mintFulfilled: String(mining.mintFulfilled),
    minedPaid: String(mining.minedPaid),
    postedBonds: rtaPostedBonds.toString(),
    successfulEpochs: String(mining.successfulEpochs),
    governor: boundMap.get(governorLegacy) ?? null,
    anchor: {
      epoch: String(mining.anchor.epoch),
      start: String(mining.anchor.start),
      nextStart: String(mining.anchor.nextStart),
      target: String(mining.anchor.target),
    },
    corpora,
    miners: rtaMiners,
    epochs: [],
  });

  const editionOwner = ledger.satyaPublisher || fallbackOwner;
  for (const { id, manifest } of importedEditions) {
    ledger.editions.set(id, restoreEdition({
      owner: editionOwner,
      manifest,
      progress: progressMap.get(id),
      sealed: true,
    }));
  }

  const cutoffHeight = BigInt(anchor.height) + BigInt(claimCutoffBlocks);
  ledger.legacyPending = restoreLegacyPending({
    allocationRoot,
    chainId: String(anchor.chainId),
    legacyGenesis: anchor.legacyGenesis,
    checkpointHeight: String(anchor.height),
    checkpointHash: anchor.blockHash,
    claimCutoffHeight: cutoffHeight.toString(),
    entries: legacyPendingEntries,
  });

  const { state, root: stateRoot } = ledger.commitment();
  const mainnetCutover = {
    version: '3',
    chainId: String(anchor.chainId),
    legacyGenesis: anchor.legacyGenesis,
    height: String(anchor.height),
    hash: anchor.blockHash,
    allocationRoot,
    stateRoot,
    importedEditions,
  };
  const consensus = 'bft-v1';
  const activation = mainnetActivationPlan(mainnetCutover, policy, consensus);
  const certificate = validatorMembers.slice(0, 3).map(w => approve(w, 'ACTIVATE', activationId(activation)));
  const journal = { activation: { mainnetCutover, state, certificate, consensus }, blocks: [] };
  verifyJournal(journal, policyKeys);

  return { journal, policy: policyKeys, activation, importedEditions };
}

function main() {
  const { values } = parseArgs({
    options: Object.fromEntries(['plan', 'inventory', 'satya-seed', 'cutoff-blocks', 'out'].map(k => [k, { type: 'string' }])),
  });
  requireRule(values.plan && values.inventory && values.out, 'CUTOVER_ARGUMENTS');
  process.umask(0o077);
  const plan = JSON.parse(readFileSync(values.plan, 'utf8'));
  const inventory = JSON.parse(readFileSync(values.inventory, 'utf8'));
  const members = Array.from({ length: 4 }, () => createWallet()).sort((a, b) => (a.address < b.address ? -1 : 1));
  const founder = createWallet();
  const cutoff = values['cutoff-blocks'] ? BigInt(values['cutoff-blocks']) : DEFAULT_CLAIM_CUTOFF_BLOCKS;
  const { journal, policy, activation, importedEditions } = buildMainnetCutoverState({
    plan, inventory, seedDir: values['satya-seed'], validatorMembers: members,
    claimCutoffBlocks: cutoff, defaultEditionOwner: founder.address,
  });

  mkdirSync(values.out, { mode: 0o700 });
  const write = (file, data) => writeFileSync(join(values.out, file), data, { flag: 'wx', mode: 0o600 });
  write('journal.json', canonical(journal) + '\n');
  write('policy.json', canonical(policy) + '\n');
  mkdirSync(join(values.out, 'founder'), { mode: 0o700 });
  const founderPhrase = randomBytes(32).toString('hex');
  saveWallet(join(values.out, 'founder', 'key.json'), founder, founderPhrase);
  write(join('founder', 'key.pass'), founderPhrase + '\n');
  for (let i = 0; i < members.length; i++) {
    const dir = join(values.out, 'member-' + i);
    mkdirSync(dir, { mode: 0o700 });
    mkdirSync(join(dir, 'db'), { mode: 0o700 });
    const phrase = randomBytes(32).toString('hex');
    saveWallet(join(dir, 'key.json'), members[i], phrase);
    write(join('member-' + i, 'key.pass'), phrase + '\n');
  }
  console.log(JSON.stringify({
    mode: 'mainnet-cutover-v3',
    chainId: activation.chainId,
    legacyHeight: journal.activation.mainnetCutover.height,
    legacyHash: activation.parent,
    firstNativeHeight: activation.height,
    network: activation.network,
    stateRoot: activation.stateRoot,
    importedBooks: importedEditions.length,
    legacyPendingAccounts: journal.activation.state.sections.legacyPending.entries.length,
    founder: founder.address,
    members: members.map(m => m.address),
  }, null, 2));
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.stack || error.message); process.exitCode = 1; }
}

module.exports = { buildMainnetCutoverState, verifyBindings, DEFAULT_CLAIM_CUTOFF_BLOCKS };
