'use strict';

const { authenticate } = require('./wallet.cjs');
const { compile, execute, initialState, checkInvariants, runtimeValue } = require('./language.cjs');
const { restoreEdition, applyEdition } = require('./editions.cjs');
const { restoreRtaState, serializeRtaState, applyRtaOperation } = require('./rta-native.cjs');
const {
  restoreLegacyPending, serializeLegacyPending, restoreSatyaNfts, serializeSatyaNfts,
  legacyPendingWeiTotal, applyLegacyClaim, applySatyaPublish, applyNftTransfer,
} = require('./legacy-cutover.cjs');
const {
  MARKET_KINDS, DEX_KINDS,
  restoreNftListings, serializeNftListings,
  restoreDexTokens, serializeDexTokens,
  restoreDexPools, serializeDexPools,
  dexNilaEscrow, applyMarketOperation, applyDexOperation,
} = require('./market-dex.cjs');
const { stateCodec, stateCommitment, snapshotFields, satyaRecords } = require('./state-version.cjs');
const { StateTree } = require('./state-tree.cjs');
const { ACCOUNT, CONTRACT, HASH, MAX_LOCKED, RuleError, canonical, checked, digest, exactKeys,
  requireRule, uint } = require('./format.cjs');
const { splitToTotalNs, sutraVrContext, verifyVrSkySeal } = require('./vr-time.cjs');

const MAX_VR_ANCHORS = 256;
function restoreVrAnchors(raw) {
  requireRule(Array.isArray(raw) && raw.length <= MAX_VR_ANCHORS, 'VR_ANCHORS');
  let prevTt = null;
  return raw.map(item => {
    exactKeys(item, ['height', 'sender', 'seal']);
    uint(item.height, (1n << 64n) - 1n);
    requireRule(typeof item.sender === 'string' && ACCOUNT.test(item.sender), 'VR_ANCHOR_SENDER');
    const verified = verifyVrSkySeal(item.seal);
    const tt = splitToTotalNs(verified.ttDay, verified.ttNs);
    if (prevTt !== null) requireRule(tt > prevTt, 'VR_ANCHOR_ORDER');
    prevTt = tt;
    return { height: item.height, sender: item.sender, seal: verified };
  });
}

const UINT64 = (1n << 64n) - 1n;

const orderedItems = map => Array.from(map.entries()).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);

function displayState(value) { return typeof value === 'bigint' ? value.toString() : value; }

function exportContractValue(value, field) {
  return field.type === 'map' ? orderedItems(value.items).map(([key, item]) => [key, displayState(item)]) : displayState(value);
}

function rows(value, validator) {
  requireRule(Array.isArray(value), 'SNAPSHOT');
  const result = new Map();
  for (const entry of value) {
    requireRule(Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' &&
      !result.has(entry[0]), 'SNAPSHOT');
    result.set(entry[0], validator(entry[0], entry[1]));
  }
  return result;
}

class Ledger {
  constructor(network) {
    requireRule(HASH.test(network), 'NETWORK');
    this.network = network;
    this.balances = new Map();
    this.nonces = new Map();
    this.contracts = new Map();
    this.editions = new Map();
    this.satyaRecords = [];
    this.satyaNfts = new Map();
    this.satyaPublisher = null;
    this.validatorEscrow = 0n;
    this.legacyPending = null;
    this.rta = null;
    this.nftListings = new Map();
    this.dexTokens = new Map();
    this.dexPools = new Map();
    this.vrAnchors = [];
    this.version = '1';
    this.locked = 0n;
  }

  static restore(snapshot, expectedRoot) {
    const { version, core, sections } = snapshotFields(snapshot);
    if (version !== '5') requireRule(digest(stateCodec(version).domain, snapshot) === expectedRoot, 'SNAPSHOT_ROOT');
    const ledger = new Ledger(core.network);
    ledger.version = version;
    ledger.locked = uint(core.locked, MAX_LOCKED);
    ledger.balances = rows(core.balances, (key, value) => {
      requireRule(ACCOUNT.test(key) || CONTRACT.test(key), 'SNAPSHOT_ADDRESS');
      const amount = uint(value, MAX_LOCKED);
      requireRule(amount > 0n, 'SNAPSHOT_AMOUNT');
      return amount;
    });
    ledger.nonces = rows(core.nonces, (key, value) => {
      requireRule(ACCOUNT.test(key), 'SNAPSHOT_ADDRESS');
      const nonce = uint(value, UINT64);
      requireRule(nonce > 0n, 'SNAPSHOT_NONCE');
      return nonce;
    });
    ledger.contracts = rows(core.contracts, (key, value) => {
      exactKeys(value, version === '5' ? ['owner', 'source', 'state', 'languageVersion'] : ['owner', 'source', 'state']);
      requireRule(CONTRACT.test(key) && typeof value.owner === 'string' && ACCOUNT.test(value.owner), 'SNAPSHOT_ADDRESS');
      const languageVersion = version === '5' ? value.languageVersion : '1';
      requireRule(languageVersion === '1' || languageVersion === '2', 'LANGUAGE_VERSION');
      const program = compile(value.source, { vrBuiltins: languageVersion === '2' });
      const state = rows(value.state, (name, item) => {
        const field = program.state.get(name);
        requireRule(field, 'SNAPSHOT_STATE');
        if (field.type === 'map') {
          const items = rows(item, (key, value) => {
            runtimeValue(key, field.keyType);
            const resolved = runtimeValue(value, field.valueType);
            requireRule(resolved !== false && resolved !== 0n, 'SNAPSHOT_MAP_VALUE');
            return resolved;
          });
          requireRule(items.size <= field.limit, 'MAP_CAPACITY');
          return { valueType: field.valueType, items };
        }
        return runtimeValue(item, field.type);
      });
      requireRule(state.size === program.state.size, 'SNAPSHOT_STATE');
      checkInvariants(program, state, value.owner, ledger.balance(key));
      return { owner: value.owner, source: value.source, languageVersion, program, state };
    });
    const isV2Plus = ['2', '3', '4', '5'].includes(version);
    const isV3Plus = ['3', '4', '5'].includes(version);
    const isV4Plus = ['4', '5'].includes(version);
    if (isV2Plus) ledger.satyaRecords = satyaRecords(sections.satyaRecords);
    if (isV2Plus) ledger.editions = rows(sections.satyaEditions, (key, value) => {
      requireRule(HASH.test(key), 'EDITION_ID');
      return restoreEdition(value, version === '5');
    });
    if (isV3Plus) {
      ledger.satyaNfts = restoreSatyaNfts(sections.satyaNfts);
      requireRule(sections.satyaPublisher === null || ACCOUNT.test(sections.satyaPublisher), 'SATYA_PUBLISHER');
      ledger.satyaPublisher = sections.satyaPublisher;
      ledger.validatorEscrow = uint(sections.validatorEscrow, MAX_LOCKED);
      ledger.legacyPending = restoreLegacyPending(sections.legacyPending);
      ledger.rta = restoreRtaState(sections.rta);
    }
    if (isV4Plus) {
      ledger.nftListings = restoreNftListings(sections.nftListings, ledger.satyaNfts);
      ledger.dexTokens = restoreDexTokens(sections.dexTokens);
      ledger.dexPools = restoreDexPools(sections.dexPools, ledger.dexTokens);
    }
    if (version === '5') {
      ledger.balances = new StateTree(ledger.balances);
      ledger.nonces = new StateTree(ledger.nonces);
      ledger.vrAnchors = restoreVrAnchors(sections.vrAnchors);
    }
    for (const key of ledger.balances.keys()) {
      requireRule(ACCOUNT.test(key) || ledger.contracts.has(key), 'SNAPSHOT_ADDRESS');
    }
    const restored = ledger.commitment();
    requireRule(restored.root === expectedRoot, 'SNAPSHOT_ROOT');
    requireRule(canonical(restored.state) === canonical(snapshot), 'SNAPSHOT_CANONICAL');
    return ledger;
  }

  balance(address) { return this.balances.get(address) ?? 0n; }

  upgrade({ version, satyaRecords: records }) {
    requireRule(this.version === '1' && version === '2', 'PROTOCOL_UPGRADE_VERSION');
    this.satyaRecords = satyaRecords(records);
    this.version = version;
  }

  upgradeToV4() {
    requireRule(this.version === '3', 'PROTOCOL_UPGRADE_VERSION');
    this.version = '4';
  }

  upgradeToV5() {
    requireRule(this.version === '4', 'PROTOCOL_UPGRADE_VERSION');
    this.balances = new StateTree(this.balances);
    this.nonces = new StateTree(this.nonces);
    this.version = '5';
  }

  forkV5() {
    requireRule(this.version === '5', 'STATE_VERSION');
    const { balances, nonces, ...rest } = this;
    return Object.assign(new Ledger(this.network), structuredClone(rest), { balances: balances.fork(), nonces: nonces.fork() });
  }

  latestVrAnchor() {
    return this.vrAnchors.length ? this.vrAnchors[this.vrAnchors.length - 1] : null;
  }

  vrContext() {
    const anchor = this.latestVrAnchor();
    return this.version === '5' && anchor ? sutraVrContext(anchor) : null;
  }

  lock(recipient, value) {
    requireRule(typeof recipient === 'string' && ACCOUNT.test(recipient), 'RECIPIENT');
    const amount = uint(value, MAX_LOCKED);
    requireRule(amount > 0n, 'LOCK_AMOUNT');
    const total = checked(this.locked + amount, MAX_LOCKED);
    this.balances.set(recipient, checked(this.balance(recipient) + amount, MAX_LOCKED));
    this.locked = total;
  }

  submit(envelope, height, parentHash = null) {
    let id;
    try {
      let body;
      ({ body, id } = authenticate(envelope, this.network, height));
      const nonce = uint(body.nonce);
      requireRule(nonce === (this.nonces.get(body.sender) ?? 0n) + 1n, 'REPLAY_OR_NONCE');
      this.nonces.set(body.sender, nonce);
      const effects = this.apply(body, id, height, parentHash);
      return { id, ok: true, ...effects };
    } catch (error) {
      if (!(error instanceof RuleError)) throw error;
      return { id: id ?? null, ok: false, code: error.code };
    }
  }

  apply(body, id, height = 0n, parentHash = null) {
    const current = body.operation;
    const sender = body.sender;
    if (current.kind.startsWith('edition-')) {
      requireRule(['2', '3', '4', '5'].includes(this.version), 'EDITION_NATIVE_ONLY');
      if (current.manifest && Object.hasOwn(current.manifest, 'vrSeal')) {
        requireRule(this.version === '5', 'EDITION_VR_SEAL_V5_ONLY');
      }
      return applyEdition(this.editions, this.network, sender, id, current, this.version === '5');
    }
    if (current.kind === 'vr-anchor') {
      requireRule(this.version === '5', 'VR_V5_ONLY');
      exactKeys(current, ['kind', 'seal']);
      requireRule(sender === this.satyaPublisher, 'VR_ANCHOR_AUTHORITY');
      const verified = verifyVrSkySeal(current.seal);
      const nextTt = splitToTotalNs(verified.ttDay, verified.ttNs);
      const prev = this.latestVrAnchor();
      if (prev) {
        requireRule(nextTt > splitToTotalNs(prev.seal.ttDay, prev.seal.ttNs), 'VR_ANCHOR_ORDER');
      }
      if (this.vrAnchors.length >= MAX_VR_ANCHORS) this.vrAnchors.shift();
      this.vrAnchors.push({ height: String(height), sender, seal: verified });
      return { vrAnchor: verified.sealSha256, vrYear: verified.vrYear, tithi: verified.tithi, nakshatra: verified.nakshatra };
    }
    if (current.kind.startsWith('rta-')) {
      requireRule(['3', '4', '5'].includes(this.version), 'RTA_NATIVE_ONLY');
      return applyRtaOperation(this, sender, current, height, parentHash);
    }
    if (current.kind === 'legacy-claim') {
      requireRule(['3', '4', '5'].includes(this.version), 'CUTOVER_V3_ONLY');
      return applyLegacyClaim(this, sender, current, height);
    }
    if (current.kind === 'satya-publish') {
      requireRule(['3', '4', '5'].includes(this.version), 'CUTOVER_V3_ONLY');
      return applySatyaPublish(this, sender, current);
    }
    if (current.kind === 'nft-transfer') {
      requireRule(['3', '4', '5'].includes(this.version), 'CUTOVER_V3_ONLY');
      return applyNftTransfer(this, sender, current);
    }
    if (MARKET_KINDS.has(current.kind)) {
      requireRule(['4', '5'].includes(this.version), 'MARKET_V4_ONLY');
      return applyMarketOperation(this, sender, current, height);
    }
    if (DEX_KINDS.has(current.kind)) {
      requireRule(['4', '5'].includes(this.version), 'DEX_V4_ONLY');
      return applyDexOperation(this, sender, id, current);
    }
    const scratch = new Map();
    const events = [];
    const balance = account => scratch.get(account) ?? this.balance(account);
    let modified;
    const transfer = (from, to, value) => {
      if (from === to) {
        requireRule(balance(from) >= value, 'FUNDS');
        return;
      }
      requireRule(balance(from) >= value, 'FUNDS');
      scratch.set(from, balance(from) - value);
      scratch.set(to, checked(balance(to) + value, MAX_LOCKED));
    };
    if (current.kind === 'send') {
      transfer(sender, current.to, uint(current.amount, MAX_LOCKED));
    } else if (current.kind === 'deploy') {
      const languageVersion = this.version === '5' ? '2' : '1';
      const program = compile(current.source, { vrBuiltins: languageVersion === '2' });
      const contract = 'सूत्र१' + digest('KasturiChain/सूत्र/contract/v1', { network: this.network, id });
      requireRule(!this.contracts.has(contract), 'CONTRACT_EXISTS');
      const state = initialState(program, sender);
      checkInvariants(program, state, sender, 0n);
      modified = [contract, { owner: sender, source: current.source, languageVersion, program, state }];
    } else {
      const contract = current.contract;
      const instance = this.contracts.get(contract);
      requireRule(instance, 'NO_CONTRACT');
      const amount = uint(current.value, MAX_LOCKED);
      if (amount > 0n) transfer(sender, contract, amount);
      const state = execute(instance.program, instance.state, current.entry, current.args,
        instance.owner, sender, amount, (recipient, value) => transfer(contract, recipient, value),
        instance.languageVersion === '2' ? this.vrContext() : null,
        (name, value) => events.push({ name, value: displayState(value) }));
      checkInvariants(instance.program, state, instance.owner, balance(contract));
      modified = [contract, { ...instance, state }];
    }
    for (const [key, value] of scratch) {
      if (value === 0n) this.balances.delete(key);
      else this.balances.set(key, value);
    }
    if (modified) this.contracts.set(...modified);
    return modified ? { contract: modified[0], ...(events.length ? { events } : {}) } : {};
  }

  commitment(rootOnly = false) {
    const v5 = this.version === '5';
    const balances = v5 && rootOnly ? [] : orderedItems(this.balances).map(([key, value]) => [key, value.toString()]);
    const nonces = v5 && rootOnly ? [] : orderedItems(this.nonces).map(([key, value]) => [key, value.toString()]);
    const contracts = orderedItems(this.contracts).map(([key, item]) => [key, {
      owner: item.owner,
      source: item.source,
      state: orderedItems(item.state).map(([name, value]) => [name, exportContractValue(value, item.program.state.get(name))]),
      ...(this.version === '5' ? { languageVersion: item.languageVersion } : {}),
    }]);
    const locked = this.locked.toString();
    const hasV3 = ['3', '4', '5'].includes(this.version);
    const hasV4 = ['4', '5'].includes(this.version);
    const escrow = hasV3
      ? (this.rta ? BigInt(this.rta.postedBonds) : 0n) + this.validatorEscrow + legacyPendingWeiTotal(this.legacyPending) +
        (hasV4 ? dexNilaEscrow(this.dexPools) : 0n)
      : 0n;
    const represented = (v5 ? this.balances.total : balances.reduce((sum, [, value]) => sum + BigInt(value), 0n)) + escrow;
    if (represented !== this.locked) throw new Error('unbalanced native ledger');
    const sections = hasV3
      ? {
          satyaEditions: orderedItems(this.editions),
          satyaRecords: this.satyaRecords,
          satyaNfts: serializeSatyaNfts(this.satyaNfts),
          satyaPublisher: this.satyaPublisher,
          validatorEscrow: this.validatorEscrow.toString(),
          legacyPending: serializeLegacyPending(this.legacyPending),
          rta: serializeRtaState(this.rta),
          ...(hasV4 ? {
            nftListings: serializeNftListings(this.nftListings),
            dexTokens: serializeDexTokens(this.dexTokens),
            dexPools: serializeDexPools(this.dexPools),
          } : {}),
          ...(this.version === '5' ? { vrAnchors: this.vrAnchors } : {}),
        }
      : { satyaRecords: this.satyaRecords, satyaEditions: orderedItems(this.editions) };
    return stateCommitment(this.version, { network: this.network, locked, balances, nonces, contracts }, sections,
      v5 ? { balances: this.balances.root, nonces: this.nonces.root } : undefined);
  }
}

module.exports = { Ledger };
