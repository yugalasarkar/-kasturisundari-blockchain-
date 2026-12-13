'use strict';

const { DatabaseSync } = require('node:sqlite');
const { Ledger } = require('./ledger.cjs');
const { NativeChain, blockId, validateActivation, MAX_COMMANDS, MAX_BYTES } = require('./continuation.cjs');
const { approve, authenticate } = require('./wallet.cjs');
const { ACCOUNT, CONTRACT, HASH, canonical, exactKeys, requireRule, uint } = require('./format.cjs');
const { chunkBytes, verifyImportedText, MAX_EDITION_CHUNKS } = require('./editions.cjs');

const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_QUEUE = 128;
const MAX_SYNC_BLOCKS = 8;
const numbered = value => uint(String(value), MAX_UINT64).toString().padStart(20, '0');

function nativeId(block) {
  return '0x' + blockId(block.header);
}

class NodeStore {
  constructor(file, journal, trustedKeys, editionSeed, release) {
    exactKeys(journal, ['activation', 'blocks']);
    validateActivation(journal.activation);
    requireRule(Array.isArray(journal.blocks) && journal.blocks.length <= 1000, 'BOOTSTRAP_SIZE');
    this.chain = new NativeChain(journal.activation, trustedKeys, new Map(), release);
    this.database = new DatabaseSync(file);
    try {
      this.database.exec(`
        PRAGMA trusted_schema = OFF;
        PRAGMA busy_timeout = 3000;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS anchor (
          key TEXT PRIMARY KEY CHECK(key = 'chain'),
          value TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS blocks (
          height TEXT PRIMARY KEY,
          hash TEXT NOT NULL UNIQUE,
          record TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS pending (
          position INTEGER PRIMARY KEY,
          id TEXT NOT NULL UNIQUE,
          sender TEXT NOT NULL,
          nonce TEXT NOT NULL,
          expiry TEXT NOT NULL,
          command BLOB NOT NULL,
          UNIQUE(sender, nonce)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS pending_expiry ON pending(expiry);
        CREATE TABLE IF NOT EXISTS receipts (
          id TEXT PRIMARY KEY,
          record TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS edition_chunks (
          edition TEXT NOT NULL,
          position INTEGER NOT NULL,
          bytes BLOB NOT NULL,
          PRIMARY KEY(edition, position)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS validator_state (
          identity TEXT PRIMARY KEY,
          state TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS ledger_checkpoint (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          binding TEXT NOT NULL,
          height TEXT NOT NULL,
          parent TEXT NOT NULL,
          root TEXT NOT NULL,
          state TEXT NOT NULL
        ) STRICT;`);
      this.statements = {
        anchor: this.database.prepare("SELECT value FROM anchor WHERE key = 'chain'"),
        setAnchor: this.database.prepare("INSERT INTO anchor (key, value) VALUES ('chain', ?)"),
        getCheckpoint: this.database.prepare('SELECT binding, height, parent, root, state FROM ledger_checkpoint WHERE id = 1'),
        setCheckpoint: this.database.prepare('INSERT INTO ledger_checkpoint (id, binding, height, parent, root, state) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET binding = excluded.binding, height = excluded.height, parent = excluded.parent, root = excluded.root, state = excluded.state'),
        block: this.database.prepare('SELECT * FROM blocks WHERE height = ?'),
        after: this.database.prepare('SELECT * FROM blocks WHERE height > ? ORDER BY height LIMIT ?'),
        insert: this.database.prepare('INSERT INTO blocks VALUES (?, ?, ?)'),
        queued: this.database.prepare('SELECT * FROM pending WHERE id = ?'),
        pending: this.database.prepare('SELECT * FROM pending ORDER BY position LIMIT ?'),
        count: this.database.prepare('SELECT count(*) AS size FROM pending'),
        latest: this.database.prepare('SELECT nonce FROM pending WHERE sender = ? ORDER BY nonce DESC LIMIT 1'),
        enqueue: this.database.prepare('INSERT INTO pending (id, sender, nonce, expiry, command) VALUES (?, ?, ?, ?, ?)'),
        expired: this.database.prepare('SELECT sender, min(nonce) AS nonce FROM pending WHERE expiry < ? GROUP BY sender'),
        discard: this.database.prepare('DELETE FROM pending WHERE sender = ? AND nonce >= ?'),
        dequeue: this.database.prepare('DELETE FROM pending WHERE id = ?'),
        receipt: this.database.prepare('SELECT record FROM receipts WHERE id = ?'),
        addReceipt: this.database.prepare('INSERT INTO receipts VALUES (?, ?) ON CONFLICT(id) DO NOTHING'),
        saveChunk: this.database.prepare('INSERT INTO edition_chunks VALUES (?, ?, ?)'),
        chunk: this.database.prepare('SELECT bytes FROM edition_chunks WHERE edition = ? AND position = ?'),
        chunkCount: this.database.prepare('SELECT count(*) AS size FROM edition_chunks WHERE edition = ?'),
        importRows: this.database.prepare('SELECT position, bytes FROM edition_chunks WHERE edition = ? ORDER BY position'),
        validatorState: this.database.prepare('SELECT state FROM validator_state WHERE identity = ?'),
        addValidatorState: this.database.prepare('INSERT INTO validator_state VALUES (?, ?) ON CONFLICT(identity) DO NOTHING'),
        saveValidatorState: this.database.prepare('UPDATE validator_state SET state = ? WHERE identity = ? AND state = ?'),
      };
      this.binding = canonical({ version: '1', plan: this.chain.plan });
      const binding = this.binding;
      this.atomic(() => {
        const previous = this.statements.anchor.get();
        if (previous) {
          requireRule(previous.value === binding, 'DB_ANCHOR_MISMATCH');
          this.loadEditionSeed();
          for (const committed of journal.blocks) {
            const row = this.statements.block.get(numbered(committed.block.header.height));
            requireRule(row && row.hash === nativeId(committed.block), 'DB_BOOTSTRAP_MISMATCH');
          }
          const cp = this.statements.getCheckpoint.get();
          if (cp && cp.binding === binding && BigInt(cp.height) > this.chain.height && this.checkCheckpoint(cp)) {
            this.chain.ledger = Ledger.restore(JSON.parse(cp.state), cp.root);
            this.chain.ledger.network = this.chain.plan.network;
            this.chain.height = BigInt(cp.height);
            this.chain.parent = cp.parent;
            this.chain.emptyRoot = cp.root;
            this.chain.emptyVersion = this.chain.ledger.version;
          }
          return;
        }
        this.loadEditionSeed(editionSeed);
        this.statements.setAnchor.run(binding);
        for (const committed of journal.blocks) this.commit(committed);
      });
      const beforeRefresh = this.chain.height;
      this.refresh();
      if (this.chain.height - beforeRefresh >= 250n) {
        this.atomic(() => this.saveCheckpoint());
      }
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  loadEditionSeed(seedFile) {
    const source = seedFile ? new DatabaseSync(seedFile, { readOnly: true }) : null;
    try {
      const importGroups = [];
      for (const upgrade of this.chain.plan.upgrades ?? []) {
        if (upgrade.importedEditions?.length) {
          importGroups.push({ records: new Map(upgrade.satyaRecords.map(row => [row.id, row])), items: upgrade.importedEditions });
        }
      }
      if (this.chain.plan.importedEditions?.length) {
        importGroups.push({
          records: new Map(this.chain.ledger.satyaRecords.map(row => [row.id, row])),
          items: this.chain.plan.importedEditions,
        });
      }
      for (const { records, items } of importGroups) {
        for (const { id, manifest } of items) {
          const iterator = source ? source.prepare('SELECT position, bytes FROM edition_chunks WHERE edition = ? ORDER BY position') : this.statements.importRows;
          const local = this.statements.saveChunk;
          function* bytes() {
            let index = 0;
            for (const item of iterator.iterate(id)) {
              requireRule(index++ === item.position, 'SATYA_EDITION_DATA_REQUIRED');
              if (source) local.run(id, item.position, item.bytes);
              yield item.bytes;
            }
          }
          const progress = verifyImportedText(manifest, bytes(), records.get(manifest.legacyId).contentSha256);
          this.chain.seed.set(id, progress);
        }
      }
    } finally { source?.close(); }
  }

  atomic(fn) {
    this.database.exec('BEGIN IMMEDIATE');
    const { height, parent, ledger } = this.chain;
    try {
      const result = fn();
      this.database.exec('COMMIT');
      return result;
    } catch (error) {
      // SQLite may already have undone the transaction on a full disk.
      try { if (this.database.isTransaction) this.database.exec('ROLLBACK'); } catch {}
      Object.assign(this.chain, { height, parent, ledger, emptyRoot: null, emptyVersion: null });
      throw error;
    }
  }

  checkCheckpoint(cp) {
    const row = this.statements.block.get(numbered(cp.height));
    if (!row || row.hash !== cp.parent) return false;
    const { block, certificate } = JSON.parse(row.record);
    const header = block.header;
    requireRule(header.height === cp.height && header.root === cp.root &&
      header.version === (JSON.parse(cp.state).version ?? '1') &&
      '0x' + this.chain.verifyHeader(header, certificate) === cp.parent, 'DB_CHECKPOINT_CERTIFICATE');
    const release = this.chain.release;
    if (release && BigInt(release.anchorHeight) > this.chain.height && BigInt(release.anchorHeight) <= BigInt(cp.height)) {
      const anchor = this.statements.block.get(numbered(release.anchorHeight));
      requireRule(anchor && anchor.hash === release.anchorHash, 'RELEASE_ANCHOR');
      const signedAnchor = JSON.parse(anchor.record);
      requireRule(signedAnchor.block.header.height === release.anchorHeight &&
        '0x' + this.chain.verifyHeader(signedAnchor.block.header, signedAnchor.certificate) === release.anchorHash, 'RELEASE_ANCHOR');
    }
    if (header.version === '5' || release && BigInt(release.height) <= BigInt(cp.height)) {
      requireRule(release, 'RELEASE_REQUIRED');
      const row = this.statements.block.get(numbered(release.height));
      requireRule(row, 'RELEASE_REQUIRED');
      const signed = JSON.parse(row.record);
      requireRule(signed.block.header.height === release.height && signed.block.header.release === release.id &&
        '0x' + this.chain.verifyHeader(signed.block.header, signed.certificate) === row.hash, 'RELEASE_REQUIRED');
    }
    return true;
  }

  saveCheckpoint() {
    if (!this.binding) return;
    const { state, root } = this.chain.ledger.commitment();
    this.statements.setCheckpoint.run(this.binding, this.chain.height.toString(), this.chain.parent, root, canonical(state));
  }

  refresh() {
    let batch;
    do {
      batch = this.statements.after.all(numbered(this.chain.height), MAX_SYNC_BLOCKS);
      for (const row of batch) {
        const committed = JSON.parse(row.record);
        const height = numbered(committed.block.header.height);
        requireRule(row.height === height && row.hash === nativeId(committed.block), 'DB_BLOCK_MISMATCH');
        const result = this.chain.append(committed.block, committed.certificate);
        requireRule(row.hash === result.hash, 'DB_BLOCK_MISMATCH');
        this.indexChunks(committed.block, result, true);
      }
    } while (batch.length === MAX_SYNC_BLOCKS);
  }

  commit(committed) {
    exactKeys(committed, ['block', 'certificate']);
    const { block, certificate } = committed;
    const result = this.chain.append(block, certificate);
    this.statements.insert.run(numbered(result.height), result.hash, canonical(committed));
    this.indexChunks(block, result, false);
    for (const receipt of result.receipts) {
      if (!receipt.id) continue;
      this.statements.addReceipt.run(receipt.id, canonical({ height: result.height, block: result.hash, ...receipt }));
      this.statements.dequeue.run(receipt.id);
    }
    if (BigInt(result.height) % 500n === 0n) this.saveCheckpoint();
    return result;
  }

  indexChunks(block, result, verify) {
    for (let i = 0; i < result.receipts.length; i++) {
      const event = result.receipts[i];
      if (!event.ok || event.chunk === undefined) continue;
      const index = Number(event.chunk);
      const { body } = JSON.parse(Buffer.from(block.transactions[i], 'base64'));
      const bytes = chunkBytes(body.operation.data);
      if (verify) {
        const row = this.statements.chunk.get(event.edition, index);
        requireRule(row && bytes.equals(row.bytes), 'DB_EDITION_CHUNK_MISMATCH');
      } else this.statements.saveChunk.run(event.edition, index, bytes);
    }
  }

  status() {
    this.refresh();
    const { height, parent, ledger, plan, policy } = this.chain;
    return { network: plan.network, mode: policy.mode, threshold: policy.threshold, version: ledger.version,
      height: height.toString(), hash: parent, root: ledger.commitment(true).root };
  }

  satyaRecords() {
    this.refresh();
    const { ledger, plan } = this.chain;
    const editions = [
      ...(plan.upgrades ?? []).flatMap(upgrade => upgrade.importedEditions ?? []),
      ...(plan.importedEditions ?? []),
    ];
    const byLegacy = new Map(editions.filter(({ id }) => ledger.editions.get(id)?.sealed).map(({ id, manifest }) => [manifest.legacyId, id]));
    return ledger.satyaRecords.map(record => ({ ...record, nativeEditionId: record.nativeEditionId ?? byLegacy.get(record.id) ?? null }));
  }

  rtaStatus() {
    this.refresh();
    const { serializeRtaState } = require('./rta-native.cjs');
    return serializeRtaState(this.chain.ledger.rta);
  }

  satyaNfts() {
    this.refresh();
    const { serializeSatyaNfts } = require('./legacy-cutover.cjs');
    return serializeSatyaNfts(this.chain.ledger.satyaNfts);
  }

  legacyPending() {
    this.refresh();
    const { serializeLegacyPending } = require('./legacy-cutover.cjs');
    return serializeLegacyPending(this.chain.ledger.legacyPending);
  }

  satyaMarket() {
    this.refresh();
    const { serializeNftListings } = require('./market-dex.cjs');
    const { serializeSatyaNfts } = require('./legacy-cutover.cjs');
    const ledger = this.chain.ledger;
    return {
      version: ledger.version,
      listings: serializeNftListings(ledger.nftListings),
      nfts: serializeSatyaNfts(ledger.satyaNfts),
    };
  }

  dexState() {
    this.refresh();
    const { serializeDexTokens, serializeDexPools } = require('./market-dex.cjs');
    const ledger = this.chain.ledger;
    return {
      version: ledger.version,
      tokens: serializeDexTokens(ledger.dexTokens),
      pools: serializeDexPools(ledger.dexPools),
    };
  }

  blockRange(after, limit = MAX_SYNC_BLOCKS) {
    requireRule(Number.isSafeInteger(limit) && limit > 0 && limit <= MAX_SYNC_BLOCKS, 'BLOCK_RANGE');
    return this.statements.after.all(numbered(after), limit).map(row => JSON.parse(row.record));
  }

  account(address) {
    requireRule(typeof address === 'string' && (ACCOUNT.test(address) || CONTRACT.test(address)), 'RECIPIENT');
    this.refresh();
    const ledger = this.chain.ledger;
    return { address, balance: ledger.balance(address).toString(), nonce: String(ledger.nonces.get(address) ?? 0n) };
  }

  edition(id) {
    requireRule(typeof id === 'string' && HASH.test(id), 'EDITION_ID');
    this.refresh();
    return this.chain.ledger.editions.get(id) ?? null;
  }

  editionChunk(id, index) {
    const offset = Number(uint(index, BigInt(MAX_EDITION_CHUNKS - 1)));
    const edition = this.edition(id);
    if (!edition || offset >= Number(edition.progress.chunks)) return null;
    const row = this.statements.chunk.get(id, offset);
    requireRule(row, 'DB_EDITION_CHUNK_MISMATCH');
    return Buffer.from(row.bytes);
  }

  editionText(id) {
    const edition = this.edition(id);
    if (!edition?.sealed) return null;
    const count = Number(edition.progress.chunks);
    const select = this.statements.chunk;
    requireRule(this.statements.chunkCount.get(id).size === count, 'DB_EDITION_CHUNK_MISMATCH');
    return { bytes: Number(edition.progress.bytes), chunks: (function* () {
      for (let index = 0; index < count; index++) {
        const row = select.get(id, index);
        requireRule(row, 'DB_EDITION_CHUNK_MISMATCH');
        yield Buffer.from(row.bytes);
      }
    })() };
  }

  receipt(id) {
    requireRule(typeof id === 'string' && HASH.test(id), 'TRANSACTION_ID');
    const row = this.statements.receipt.get(id);
    if (row) return { status: 'finalized', ...JSON.parse(row.record) };
    return this.statements.queued.get(id) ? { status: 'queued', id } : null;
  }

  purge(height) {
    for (const row of this.statements.expired.all(numbered(height))) this.statements.discard.run(row.sender, row.nonce);
  }

  enqueue(bytes) {
    return this.atomic(() => {
      this.refresh();
      const { body, id } = authenticate(bytes, this.chain.plan.network, 0n);
      const seen = this.receipt(id);
      if (seen?.status === 'finalized') return seen;
      const height = this.chain.height + 1n;
      requireRule(uint(body.validThrough, MAX_UINT64) >= height, 'DOMAIN_EXPIRED');
      this.purge(height);
      if (this.statements.queued.get(id)) return { status: 'queued', id };
      requireRule(this.statements.count.get().size < MAX_QUEUE, 'QUEUE_FULL');
      const queued = this.statements.latest.get(body.sender);
      const previous = queued ? BigInt(queued.nonce) : this.chain.ledger.nonces.get(body.sender) ?? 0n;
      requireRule(BigInt(body.nonce) === previous + 1n, 'REPLAY_OR_NONCE');
      this.statements.enqueue.run(id, body.sender, numbered(body.nonce), numbered(body.validThrough), bytes);
      return { status: 'queued', id };
    });
  }

  produce(wallet, empty) {
    return this.atomic(() => {
      this.refresh();
      const { chain } = this;
      requireRule(chain.policy.mode === 'single-operator' && chain.policy.identities.has(wallet.address), 'OPERATOR_POLICY');
      const inputs = this.pendingInputs();
      if (!empty && inputs.length === 0) return null;
      const block = chain.propose(inputs);
      const certificate = [approve(wallet, 'BLOCK', blockId(block.header))];
      return this.commit({ block, certificate });
    });
  }

  pendingInputs() {
    this.purge(this.chain.height + 1n);
    const inputs = [];
    let size = 0;
    for (const row of this.statements.pending.all(MAX_COMMANDS)) {
      if (size + row.command.length > MAX_BYTES) break;
      size += row.command.length;
      inputs.push(Buffer.from(row.command).toString('base64'));
    }
    return inputs;
  }

  loadValidatorState(identity) {
    return this.statements.validatorState.get(identity)?.state ?? null;
  }

  saveValidatorState(identity, state, previous) {
    const encoded = JSON.stringify(state);
    const result = previous === null ? this.statements.addValidatorState.run(identity, encoded) :
      this.statements.saveValidatorState.run(encoded, identity, previous);
    requireRule(result.changes === 1, 'BFT_VALIDATOR_STATE_RACE');
    return encoded;
  }

  ingest(batch) {
    requireRule(Array.isArray(batch) && batch.length <= MAX_SYNC_BLOCKS, 'BLOCK_RANGE');
    return this.atomic(() => {
      this.refresh();
      return batch.map(committed => {
        exactKeys(committed, ['block', 'certificate']);
        const height = numbered(committed.block.header.height);
        if (BigInt(height) <= this.chain.height) {
          const current = this.statements.block.get(height);
          requireRule(current && current.hash === nativeId(committed.block), 'PEER_DIVERGED');
          return BigInt(height).toString();
        }
        return this.commit(committed).height;
      });
    });
  }

  close() { this.database.close(); }
}

module.exports = { NodeStore, MAX_SYNC_BLOCKS };
