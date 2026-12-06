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
const { ACCOUNT, CONTRACT, HASH, MAX_LOCKED, RuleError, canonical, checked, digest, exactKeys,
  requireRule, uint } = require('./format.cjs');

const UINT64 = (1n << 64n) - 1n;

const orderedItems = map => Array.from(map.entries()).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);

function displayState(value) { return typeof value === 'bigint' ? value.toString() : value; }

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
    this.version = '1';
    this.locked = 0n;
  }

  static restore(snapshot, expectedRoot) {
    const { version, core, sections } = snapshotFields(snapshot);
    requireRule(digest(stateCodec(version).domain, snapshot) === expectedRoot, 'SNAPSHOT_ROOT');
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
      exactKeys(value, ['owner', 'source', 'state']);
      requireRule(CONTRACT.test(key) && typeof value.owner === 'string' && ACCOUNT.test(value.owner), 'SNAPSHOT_ADDRESS');
      const program = compile(value.source);
      const state = rows(value.state, (name, item) => {
        const field = program.state.get(name);
        requireRule(field, 'SNAPSHOT_STATE');
        return runtimeValue(item, field.type);
      });
      requireRule(state.size === program.state.size, 'SNAPSHOT_STATE');
      checkInvariants(program, state, value.owner, ledger.balance(key));
      return { owner: value.owner, source: value.source, program, state };
    });
    if (version === '2' || version === '3' || version === '4') ledger.satyaRecords = satyaRecords(sections.satyaRecords);
    if (version === '2' || version === '3' || version === '4') ledger.editions = rows(sections.satyaEditions, (key, value) => {
      requireRule(HASH.test(key), 'EDITION_ID');
      return restoreEdition(value);
    });
    if (version === '3' || version === '4') {
      ledger.satyaNfts = restoreSatyaNfts(sections.satyaNfts);
      requireRule(sections.satyaPublisher === null || ACCOUNT.test(sections.satyaPublisher), 'SATYA_PUBLISHER');
      ledger.satyaPublisher = sections.satyaPublisher;
      ledger.validatorEscrow = uint(sections.validatorEscrow, MAX_LOCKED);
      ledger.legacyPending = restoreLegacyPending(sections.legacyPending);
      ledger.rta = restoreRtaState(sections.rta);
    }
    if (version === '4') {
      ledger.nftListings = restoreNftListings(sections.nftListings, ledger.satyaNfts);
      ledger.dexTokens = restoreDexTokens(sections.dexTokens);
      ledger.dexPools = restoreDexPools(sections.dexPools, ledger.dexTokens);
    }
    for (const key of ledger.balances.keys()) {
      requireRule(ACCOUNT.test(key) || ledger.contracts.has(key), 'SNAPSHOT_ADDRESS');
    }
    requireRule(canonical(ledger.commitment().state) === canonical(snapshot), 'SNAPSHOT_CANONICAL');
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
      requireRule(this.version === '2' || this.version === '3' || this.version === '4', 'EDITION_NATIVE_ONLY');
      return applyEdition(this.editions, this.network, sender, id, current);
    }
    if (current.kind.startsWith('rta-')) {
      requireRule(this.version === '3' || this.version === '4', 'RTA_NATIVE_ONLY');
      return applyRtaOperation(this, sender, current, height, parentHash);
    }
    if (current.kind === 'legacy-claim') {
      requireRule(this.version === '3' || this.version === '4', 'CUTOVER_V3_ONLY');
      return applyLegacyClaim(this, sender, current, height);
    }
    if (current.kind === 'satya-publish') {
      requireRule(this.version === '3' || this.version === '4', 'CUTOVER_V3_ONLY');
      return applySatyaPublish(this, sender, current);
    }
    if (current.kind === 'nft-transfer') {
      requireRule(this.version === '3' || this.version === '4', 'CUTOVER_V3_ONLY');
      return applyNftTransfer(this, sender, current);
    }
    if (MARKET_KINDS.has(current.kind)) {
      requireRule(this.version === '4', 'MARKET_V4_ONLY');
      return applyMarketOperation(this, sender, current, height);
    }
    if (DEX_KINDS.has(current.kind)) {
      requireRule(this.version === '4', 'DEX_V4_ONLY');
      return applyDexOperation(this, sender, id, current);
    }
    const scratch = new Map();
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
      const program = compile(current.source);
      const contract = 'सूत्र१' + digest('KasturiChain/सूत्र/contract/v1', { network: this.network, id });
      requireRule(!this.contracts.has(contract), 'CONTRACT_EXISTS');
      const state = initialState(program, sender);
      checkInvariants(program, state, sender, 0n);
      modified = [contract, { owner: sender, source: current.source, program, state }];
    } else {
      const contract = current.contract;
      const instance = this.contracts.get(contract);
      requireRule(instance, 'NO_CONTRACT');
      const amount = uint(current.value, MAX_LOCKED);
      if (amount > 0n) transfer(sender, contract, amount);
      const state = execute(instance.program, instance.state, current.entry, current.args,
        instance.owner, sender, amount, (recipient, value) => transfer(contract, recipient, value));
      checkInvariants(instance.program, state, instance.owner, balance(contract));
      modified = [contract, { ...instance, state }];
    }
    for (const [key, value] of scratch) {
      if (value === 0n) this.balances.delete(key);
      else this.balances.set(key, value);
    }
    if (modified) this.contracts.set(...modified);
    return modified ? { contract: modified[0] } : {};
  }

  commitment() {
    const balances = orderedItems(this.balances).map(([key, value]) => [key, value.toString()]);
    const nonces = orderedItems(this.nonces).map(([key, value]) => [key, value.toString()]);
    const contracts = orderedItems(this.contracts).map(([key, item]) => [key, {
      owner: item.owner,
      source: item.source,
      state: orderedItems(item.state).map(([name, value]) => [name, displayState(value)]),
    }]);
    const locked = this.locked.toString();
    const hasV3 = this.version === '3' || this.version === '4';
    const escrow = hasV3
      ? (this.rta ? BigInt(this.rta.postedBonds) : 0n) + this.validatorEscrow + legacyPendingWeiTotal(this.legacyPending) +
        (this.version === '4' ? dexNilaEscrow(this.dexPools) : 0n)
      : 0n;
    const represented = balances.reduce((sum, [, value]) => sum + BigInt(value), 0n) + escrow;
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
          ...(this.version === '4' ? {
            nftListings: serializeNftListings(this.nftListings),
            dexTokens: serializeDexTokens(this.dexTokens),
            dexPools: serializeDexPools(this.dexPools),
          } : {}),
        }
      : { satyaRecords: this.satyaRecords, satyaEditions: orderedItems(this.editions) };
    return stateCommitment(this.version, { network: this.network, locked, balances, nonces, contracts }, sections);
  }
}

module.exports = { Ledger };
