'use strict';

const { networkId } = require('./anchor.cjs');
const { Ledger } = require('./ledger.cjs');
const { address, publicKeys, verifyApproval } = require('./wallet.cjs');
const { base64, canonical, digest, exactKeys, HASH, MAX_ENVELOPE_BYTES, requireRule, uint } = require('./format.cjs');
const { activationUpgrades } = require('./state-version.cjs');
const { importedId, restoreEdition } = require('./editions.cjs');
const { verifyRoundCommit } = require('./votes.cjs');
const { checkRelease } = require('./upgrade-release.cjs');

const MAX_HEIGHT = (1n << 64n) - 1n;
const MAX_COMMANDS = 16;
const MAX_BYTES = 160_000;
const MAINNET_NETWORK = '5267c175f6a2e73b6a0d4c8eb5e16e2d09e0d8831ba120ec7aa8a03c62f320b5';
const MAINNET_V4_HEIGHT = 388840n;

function makePolicy(publicKeyPairs) {
  requireRule(Array.isArray(publicKeyPairs) && [1, 4].includes(publicKeyPairs.length), 'QUORUM_POLICY');
  const identities = new Map();
  const classical = new Set();
  const quantum = new Set();
  for (const keys of publicKeyPairs) {
    publicKeys(keys);
    requireRule(!classical.has(keys.ed25519) && !quantum.has(keys['ml-dsa-65']), 'QUORUM_KEY_REUSE');
    classical.add(keys.ed25519);
    quantum.add(keys['ml-dsa-65']);
    identities.set(address(keys), Object.freeze({ ...keys }));
  }
  const ordered = Array.from(identities.entries()).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  if (identities.size === 1) {
    return { identities, threshold: 1, mode: 'single-operator',
      hash: digest('KasturiChain/सूत्र/single-operator-policy/v1', ordered) };
  }
  return { identities, threshold: 3, mode: 'quorum',
    hash: digest('KasturiChain/सूत्र/quorum-policy/v1', ordered) };
}

function verifyCertificate(certificate, policy, phase, subject) {
  requireRule(Array.isArray(certificate) && certificate.length >= policy.threshold &&
    certificate.length <= policy.identities.size, 'QUORUM_THRESHOLD');
  const voters = new Set();
  for (const approval of certificate) {
    exactKeys(approval, ['member', 'signatures']);
    const keys = policy.identities.get(approval.member);
    requireRule(keys && !voters.has(approval.member), 'QUORUM_VOTER');
    verifyApproval(approval, keys, phase, subject);
    voters.add(approval.member);
  }
}

function activationPlan(checkpoint, policy, upgrades = [], consensus) {
  exactKeys(checkpoint, ['config', 'height', 'hash', 'root', 'closed', 'closedAt']);
  requireRule(checkpoint.closed === true && checkpoint.height === checkpoint.closedAt &&
    typeof checkpoint.hash === 'string' && /^0x[0-9a-f]{64}$/.test(checkpoint.hash) &&
    typeof checkpoint.root === 'string' && HASH.test(checkpoint.root), 'CUTOVER_CHECKPOINT');
  const firstHeight = uint(checkpoint.height, MAX_HEIGHT - 1n) + 1n;
  const priorNetwork = networkId(checkpoint.config);
  const cutover = {
    version: '1', priorNetwork, height: firstHeight.toString(), parent: checkpoint.hash,
    legacyGenesis: checkpoint.config.genesisHash, anchoredNativeRoot: checkpoint.root, policy: policy.hash,
  };
  const schedule = activationUpgrades(upgrades, firstHeight);
  if (schedule.length) cutover.upgrades = schedule;
  if (consensus !== undefined) {
    requireRule(consensus === 'bft-v1' && policy.mode === 'quorum', 'CONSENSUS_POLICY');
    cutover.consensus = consensus;
  }
  return { ...cutover, network: digest('KasturiChain/सूत्र/continuation/v1', cutover) };
}

function mainnetActivationPlan(cutover, policy, consensus) {
  exactKeys(cutover, ['version', 'chainId', 'legacyGenesis', 'height', 'hash', 'allocationRoot', 'stateRoot', 'importedEditions']);
  requireRule(cutover.version === '3' && consensus === 'bft-v1' && policy.mode === 'quorum', 'MAINNET_CUTOVER_POLICY');
  uint(cutover.chainId, MAX_HEIGHT);
  requireRule(/^0x[0-9a-f]{64}$/.test(cutover.legacyGenesis) && /^0x[0-9a-f]{64}$/.test(cutover.hash) &&
    HASH.test(cutover.allocationRoot) && HASH.test(cutover.stateRoot), 'CUTOVER_CHECKPOINT');
  const firstHeight = uint(cutover.height, MAX_HEIGHT - 1n) + 1n;
  requireRule(Array.isArray(cutover.importedEditions), 'SATYA_IMPORT_COUNT');
  for (const item of cutover.importedEditions) {
    exactKeys(item, ['id', 'manifest']);
    requireRule(item.id === importedId(item.manifest), 'SATYA_IMPORT_RECORD');
  }
  const planBody = {
    version: '3',
    mode: 'mainnet-cutover',
    chainId: cutover.chainId,
    legacyGenesis: cutover.legacyGenesis,
    height: firstHeight.toString(),
    parent: cutover.hash,
    allocationRoot: cutover.allocationRoot,
    stateRoot: cutover.stateRoot,
    importedEditions: cutover.importedEditions,
    policy: policy.hash,
    consensus,
  };
  return { ...planBody, network: digest('Mantra/mainnet-cutover/v3', planBody) };
}

function activationId(plan) { return digest('KasturiChain/सूत्र/cutover/v1', plan); }

function blockId(header) { return digest('KasturiChain/सूत्र/native-block/v1', header); }

function commands(input) {
  requireRule(Array.isArray(input) && input.length <= MAX_COMMANDS, 'BLOCK_COMMANDS');
  let size = 0;
  return input.map(encoded => {
    const envelope = base64(encoded, MAX_ENVELOPE_BYTES);
    size += envelope.length;
    requireRule(size <= MAX_BYTES, 'BLOCK_BYTES');
    return envelope;
  });
}

class NativeChain {
  constructor({ checkpoint, mainnetCutover, state, certificate, upgrades, consensus }, trustedKeyPairs, seed = new Map(), release) {
    this.policy = makePolicy(trustedKeyPairs);
    if (mainnetCutover) {
      this.plan = Object.freeze(mainnetActivationPlan(mainnetCutover, this.policy, consensus));
      verifyCertificate(certificate, this.policy, 'ACTIVATE', activationId(this.plan));
      requireRule(state?.version === '3' && state?.core?.network === mainnetCutover.allocationRoot, 'CUTOVER_NETWORK');
      this.ledger = Ledger.restore(state, mainnetCutover.stateRoot);
      this.ledger.network = this.plan.network;
      this.seed = seed;
      this.height = uint(mainnetCutover.height, MAX_HEIGHT);
      this.parent = this.plan.parent;
      this.emptyRoot = null;
      this.emptyVersion = null;
      this.setRelease(release);
      return;
    }
    this.plan = Object.freeze(activationPlan(checkpoint, this.policy, upgrades, consensus));
    verifyCertificate(certificate, this.policy, 'ACTIVATE', activationId(this.plan));
    requireRule(state.network === this.plan.priorNetwork, 'CUTOVER_NETWORK');
    requireRule(!Object.hasOwn(state, 'version'), 'EDITION_NATIVE_ONLY');
    this.ledger = Ledger.restore(state, checkpoint.root);
    this.seed = seed;
    this.ledger.network = this.plan.network;
    this.height = uint(checkpoint.height, MAX_HEIGHT);
    this.parent = this.plan.parent;
    this.emptyRoot = null;
    this.emptyVersion = null;
    this.setRelease(release);
  }

  setRelease(release) {
    if (!release) return;
    requireRule(this.plan.consensus === 'bft-v1', 'RELEASE_POLICY');
    const checked = checkRelease(release, this.plan.network, this.height);
    verifyCertificate(release.certificate, this.policy, 'PROTOCOL_RELEASE', checked.id);
    if (BigInt(checked.anchorHeight) === this.height) {
      requireRule(checked.anchorHash === this.parent, 'RELEASE_ANCHOR');
    }
    requireRule(!this.release || this.release.id === checked.id, 'RELEASE_ALREADY_SET');
    this.release = checked;
  }

  emptyStepMeta(height) {
    const hasUpgrade = this.plan.upgrades?.some(item => item.height === height.toString()) ||
      (this.ledger.version === '3' && this.plan.network === MAINNET_NETWORK && height === MAINNET_V4_HEIGHT) ||
      this.release?.height === height.toString();
    if (hasUpgrade) return null;
    if (this.emptyRoot === null || this.emptyVersion !== this.ledger.version) {
      this.emptyRoot = this.ledger.commitment(true).root;
      this.emptyVersion = this.ledger.version;
    }
    return {
      header: {
        version: this.emptyVersion, network: this.plan.network, height: height.toString(), parent: this.parent,
        root: this.emptyRoot,
        transactionRoot: digest('KasturiChain/सूत्र/transactions/v1', []),
        receiptRoot: digest('KasturiChain/सूत्र/receipts/v1', []),
      },
      receipts: [],
    };
  }

  restoreLedger() {
    const current = this.ledger.commitment();
    return Ledger.restore(current.state, current.root);
  }

  preview(input) {
    const transactions = commands(input);
    requireRule(this.height < MAX_HEIGHT, 'BLOCK_HEIGHT');
    const height = this.height + 1n;
    if (transactions.length === 0) {
      const fast = this.emptyStepMeta(height);
      if (fast) return { ...fast, candidate: this.ledger };
    }
    const candidate = this.ledger.version === '5' ? this.ledger.forkV5() : this.restoreLedger();
    const upgrade = this.plan.upgrades?.find(item => item.height === height.toString());
    if (upgrade) {
      candidate.upgrade(upgrade);
      for (const { id, manifest } of upgrade.importedEditions ?? []) {
        const progress = this.seed.get(id);
        requireRule(progress, 'SATYA_EDITION_DATA_REQUIRED');
        candidate.editions.set(id, restoreEdition({ owner: upgrade.satyaPublisher, manifest, progress, sealed: true }));
      }
    }
    if (candidate.version === '3' && this.plan.network === MAINNET_NETWORK && height === MAINNET_V4_HEIGHT) {
      candidate.upgradeToV4();
    }
    const activation = this.release?.height === height.toString() ? this.release.id : null;
    if (activation) candidate.upgradeToV5();
    const receipts = transactions.map(transaction => candidate.submit(transaction, height, this.parent));
    const root = candidate.commitment(true).root;
    const header = {
      version: candidate.version, network: this.plan.network, height: height.toString(), parent: this.parent, root,
      transactionRoot: digest('KasturiChain/सूत्र/transactions/v1', input),
      receiptRoot: digest('KasturiChain/सूत्र/receipts/v1', receipts),
      ...(activation ? { release: activation } : {}),
    };
    return { header, receipts, candidate };
  }

  propose(transactions) {
    const { header } = this.preview(transactions);
    return { header, transactions: [...transactions] };
  }

  verifyHeader(header, certificate) {
    requireRule(header?.network === this.plan.network, 'BLOCK_NETWORK');
    const id = blockId(header);
    if (this.plan.consensus === 'bft-v1') verifyRoundCommit(this.policy, header, id, certificate);
    else verifyCertificate(certificate, this.policy, 'BLOCK', id);
    return id;
  }

  append(block, certificate) {
    exactKeys(block, ['header', 'transactions']);
    const fields = ['version', 'network', 'height', 'parent', 'root', 'transactionRoot', 'receiptRoot'];
    if (Object.hasOwn(block.header || {}, 'release')) fields.push('release');
    exactKeys(block.header, fields);
    for (const value of Object.values(block.header)) requireRule(typeof value === 'string' && value.length <= 66, 'BLOCK_HEADER');
    const id = this.verifyHeader(block.header, certificate);
    if (this.release?.anchorHeight === block.header.height) {
      requireRule('0x' + id === this.release.anchorHash, 'RELEASE_ANCHOR');
    }
    const { header, receipts, candidate } = this.preview(block.transactions);
    requireRule(canonical(header) === canonical(block.header), 'BLOCK_DIVERGENCE');
    this.height = BigInt(header.height);
    this.parent = '0x' + id;
    if (candidate !== this.ledger) {
      this.ledger = candidate;
      this.emptyRoot = null;
      this.emptyVersion = null;
    }
    return { height: header.height, hash: this.parent, root: header.root, receipts };
  }
}

function openJournal(journal, trustedKeyPairs, release) {
  exactKeys(journal, ['activation', 'blocks']);
  validateActivation(journal.activation);
  requireRule(Array.isArray(journal.blocks) && journal.blocks.length <= 1000, 'JOURNAL_SIZE');
  const chain = new NativeChain(journal.activation, trustedKeyPairs, new Map(), release);
  let last;
  for (const committed of journal.blocks) {
    exactKeys(committed, ['block', 'certificate']);
    last = chain.append(committed.block, committed.certificate);
  }
  return { chain, last };
}

function validateActivation(activation) {
  if (activation && Object.hasOwn(activation, 'mainnetCutover')) {
    exactKeys(activation, ['mainnetCutover', 'state', 'certificate', 'consensus']);
    return;
  }
  const keys = ['checkpoint', 'state', 'certificate'];
  if (activation && Object.hasOwn(activation, 'upgrades')) keys.push('upgrades');
  if (activation && Object.hasOwn(activation, 'consensus')) keys.push('consensus');
  exactKeys(activation, keys);
}

function verifyJournal(journal, trustedKeyPairs, release) {
  const { chain, last } = openJournal(journal, trustedKeyPairs, release);
  const { state, root } = chain.ledger.commitment();
  return { activation: chain.plan, height: chain.height.toString(), hash: chain.parent, root, state, last: last ?? null };
}

module.exports = { makePolicy, activationPlan, mainnetActivationPlan, activationId, blockId, NativeChain, openJournal, verifyJournal,
  validateActivation, MAX_COMMANDS, MAX_BYTES };
