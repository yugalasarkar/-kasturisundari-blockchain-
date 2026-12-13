'use strict';

const { createServer } = require('node:http');
const { Agent, request: httpsRequest } = require('node:https');
const { mkdirSync, readFileSync } = require('node:fs');
const { dirname } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { ACCOUNT, HASH, digest } = require('./format.cjs');
const { vrSnapshotCached } = require('./vr-time.cjs');

const SIGNING_DOMAIN = 'KasturiChain/सूत्र/transaction/v1';
const BLOCK_DOMAIN = 'KasturiChain/सूत्र/native-block/v1';
const CUTOVER_ANCHOR_HEIGHT = 282239n;
const MAX_POST_BODY = 64 * 1024;
const KEEP_EMPTY_BLOCKS = 250n;

const [observerUpstream, validatorUpstreamArg, port, cert, key, ca, dbPathArg] = process.argv.slice(2);
const validatorUpstreams = [...new Set(
  [
    ...String(validatorUpstreamArg || '').split(','),
    ...String(process.env.EXTRA_VALIDATORS || '').split(','),
  ].map(s => s.trim()).filter(Boolean)
)];
const dbPath = (dbPathArg || process.env.HISTORY_DB_PATH || ':memory:').trim();
const isPersistent = dbPath !== ':memory:';

if (isPersistent) mkdirSync(dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
if (isPersistent) {
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
}
db.exec(`
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS txs (
    id TEXT PRIMARY KEY,
    height INTEGER NOT NULL,
    tx_idx INTEGER NOT NULL,
    kind TEXT NOT NULL,
    sender TEXT NOT NULL,
    to_addr TEXT,
    amount TEXT,
    token_id TEXT,
    nfts TEXT,
    legacy_address TEXT,
    edition_id TEXT,
    ok INTEGER NOT NULL,
    code TEXT,
    raw_json TEXT NOT NULL,
    vr_json TEXT
  );
  CREATE TABLE IF NOT EXISTS tx_accounts (
    address TEXT NOT NULL,
    height INTEGER NOT NULL,
    tx_idx INTEGER NOT NULL,
    id TEXT NOT NULL,
    PRIMARY KEY (address, id)
  );
  CREATE TABLE IF NOT EXISTS blocks (
    height INTEGER PRIMARY KEY,
    hash TEXT NOT NULL,
    parent TEXT NOT NULL,
    root TEXT NOT NULL,
    receipt_root TEXT NOT NULL,
    tx_root TEXT NOT NULL,
    tx_count INTEGER NOT NULL,
    tx_ids_json TEXT NOT NULL,
    vr_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_txs_order ON txs(height DESC, tx_idx DESC);
  CREATE INDEX IF NOT EXISTS idx_tx_accounts_order ON tx_accounts(address, height DESC, tx_idx DESC);
`);
try { db.exec('ALTER TABLE txs ADD COLUMN vr_json TEXT'); } catch {}
try { db.exec('ALTER TABLE blocks ADD COLUMN vr_json TEXT'); } catch {}

const stmts = {
  getMeta: db.prepare('SELECT value FROM meta WHERE key = ?'),
  setMeta: db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
  upsertTx: db.prepare(`
    INSERT INTO txs(id, height, tx_idx, kind, sender, to_addr, amount, token_id, nfts, legacy_address, edition_id, ok, code, raw_json, vr_json)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET height = excluded.height, tx_idx = excluded.tx_idx, ok = excluded.ok, code = excluded.code, raw_json = excluded.raw_json, vr_json = COALESCE(excluded.vr_json, txs.vr_json)
  `),
  linkAcc: db.prepare('INSERT OR IGNORE INTO tx_accounts(address, height, tx_idx, id) VALUES(?, ?, ?, ?)'),
  upsertBlock: db.prepare(`
    INSERT INTO blocks(height, hash, parent, root, receipt_root, tx_root, tx_count, tx_ids_json, vr_json)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(height) DO UPDATE SET hash = excluded.hash, tx_count = excluded.tx_count, tx_ids_json = excluded.tx_ids_json, vr_json = COALESCE(excluded.vr_json, blocks.vr_json)
  `),
  pruneEmptyBlocks: db.prepare('DELETE FROM blocks WHERE tx_count = 0 AND height < ?'),
  txsByAddr: db.prepare(`
    SELECT t.raw_json FROM tx_accounts a
    JOIN txs t ON t.id = a.id
    WHERE a.address = ?
    ORDER BY a.height DESC, a.tx_idx DESC
    LIMIT ?
  `),
  recentTxs: db.prepare('SELECT raw_json FROM txs ORDER BY height DESC, tx_idx DESC LIMIT ?'),
  txById: db.prepare('SELECT raw_json FROM txs WHERE id = ?'),
  txsByHeight: db.prepare('SELECT raw_json FROM txs WHERE height = ? ORDER BY tx_idx ASC'),
  recentBlocks: db.prepare('SELECT * FROM blocks ORDER BY height DESC LIMIT ?'),
  blockByHeight: db.prepare('SELECT * FROM blocks WHERE height = ?'),
};

const savedHeight = stmts.getMeta.get('last_indexed_height')?.value;
let lastIndexedHeight = savedHeight ? BigInt(savedHeight) : CUTOVER_ANCHOR_HEIGHT;
let activeSync = null;
let indexError = null;
let lastHead = null;
let lastHeadAdvance = null;
let peerProbe;
let probeExpiry = 0;

const agent = new Agent({
  cert: readFileSync(cert),
  key: readFileSync(key),
  ca: readFileSync(ca),
  minVersion: 'TLSv1.3',
  maxVersion: 'TLSv1.3',
  ecdhCurve: 'X25519MLKEM768',
  rejectUnauthorized: true,
  keepAlive: true,
  maxSockets: 12,
});

function upstreamRequest(baseUrl, path, { method = 'GET', headers = {}, body = null, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(path, baseUrl);
    const req = httpsRequest(target, { method, headers, agent }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('UPSTREAM_TIMEOUT')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function upstreamJson(baseUrl, path) {
  const sources = baseUrl === observerUpstream ? [baseUrl, ...validatorUpstreams] : [baseUrl];
  let failure;
  for (const source of sources) {
    try {
      const res = await upstreamRequest(source, path, { timeoutMs: 3200 });
      if (res.status < 500) return { status: res.status, body: JSON.parse(res.body.toString('utf8')) };
      failure = new Error('UPSTREAM_' + res.status);
    } catch (error) { failure = error; }
  }
  throw failure;
}

function peerHealth() {
  if (peerProbe && Date.now() < probeExpiry) return peerProbe;
  probeExpiry = Date.now() + 3500;
  async function inspect(endpoint) {
    try {
      const response = await upstreamRequest(endpoint, '/v1/status', { timeoutMs: 2000 });
      const item = JSON.parse(response.body.toString('utf8'));
      if (response.status !== 200 || !/^[0-9]{1,20}$/.test(item.height) ||
        !/^0x[0-9a-f]{64}$/.test(item.hash)) return null;
      return { role: item.role, version: item.version, height: item.height, hash: item.hash,
        round: item.round ?? null, syncError: item.syncError ?? null };
    } catch { return null; }
  }
  peerProbe = Promise.all([inspect(observerUpstream), ...validatorUpstreams.map(inspect)]).then(([observer, ...validators]) => {
    if (observer && lastHead !== null && BigInt(observer.height) > BigInt(lastHead)) lastHeadAdvance = Date.now();
    if (observer) lastHead = observer.height;
    return { observer, validators };
  });
  return peerProbe;
}

function normalizeEntry(id, height, body, receipt) {
  const op = body.operation;
  return {
    id,
    height: String(height),
    kind: op.kind,
    sender: body.sender,
    to: op.to || receipt?.seller || null,
    amount: op.amount || op.price || op.amountIn || receipt?.price || receipt?.wei || receipt?.rtaClaimed || receipt?.rtaBond || receipt?.rtaUnbond || null,
    tokenId: op.tokenId || receipt?.tokenId || null,
    poolId: op.poolId || receipt?.poolId || null,
    dexToken: op.token || receipt?.dexToken || null,
    nfts: receipt?.nfts || null,
    legacyAddress: op.legacyAddress || receipt?.legacyClaimed || null,
    editionId: op.edition || receipt?.edition || null,
    ok: receipt?.ok ?? true,
    code: receipt?.code ?? null,
  };
}

function decodeBlockTransactions(blk) {
  const list = [];
  if (!Array.isArray(blk?.transactions)) return list;
  for (let i = 0; i < blk.transactions.length; i++) {
    try {
      const env = JSON.parse(Buffer.from(blk.transactions[i], 'base64').toString('utf8'));
      const body = env?.body;
      if (!body?.operation || !body?.sender) continue;
      list.push({ idx: i, id: digest(SIGNING_DOMAIN, body), body });
    } catch {}
  }
  return list;
}

async function syncHistory() {
  if (activeSync) return activeSync;
  activeSync = (async () => {
    try {
      while (true) {
        const res = await upstreamJson(observerUpstream, `/v1/blocks?after=${lastIndexedHeight}&limit=8`);
        if (res.status !== 200) throw new Error(`OBSERVER_BLOCKS_${res.status}`);
        if (!Array.isArray(res.body)) throw new Error('OBSERVER_BLOCKS_FORMAT');
        if (res.body.length === 0) break;

        const batch = [];
        for (const [index, item] of res.body.entries()) {
          const blk = item?.block;
          if (blk?.header?.height !== String(lastIndexedHeight + BigInt(index + 1))) throw new Error('OBSERVER_HISTORY_GAP');
          const decoded = decodeBlockTransactions(blk);
          const receipts = new Map();
          for (const tx of decoded) {
            const recRes = await upstreamJson(observerUpstream, `/v1/receipts/${tx.id}`).catch(() => null);
            receipts.set(tx.id, recRes?.status === 200 ? recRes.body : null);
          }
          batch.push({ blk, decoded, receipts });
        }

        let maxH = lastIndexedHeight;
        db.exec('BEGIN');
        try {
          const blockVr = vrSnapshotCached(Date.now(), 1);
          const blockVrJson = JSON.stringify(blockVr);
          for (const { blk, decoded, receipts } of batch) {
            const hNum = Number(blk.header.height);
            const hBig = BigInt(blk.header.height);
            const hash = '0x' + digest(BLOCK_DOMAIN, blk.header);
            const txIds = [];
            for (const tx of decoded) {
              const receipt = receipts.get(tx.id);
              const entry = {
                ...normalizeEntry(tx.id, blk.header.height, tx.body, receipt),
                vrCalendar: blockVr,
              };
              const rawJson = JSON.stringify(entry);
              txIds.push(tx.id);
              stmts.upsertTx.run(
                entry.id, hNum, tx.idx, entry.kind, entry.sender,
                entry.to, entry.amount, entry.tokenId, entry.nfts,
                entry.legacyAddress, entry.editionId, entry.ok ? 1 : 0, entry.code, rawJson, blockVrJson
              );
              if (ACCOUNT.test(entry.sender)) stmts.linkAcc.run(entry.sender, hNum, tx.idx, entry.id);
              if (entry.to && entry.to !== entry.sender && ACCOUNT.test(entry.to)) {
                stmts.linkAcc.run(entry.to, hNum, tx.idx, entry.id);
              }
            }
            stmts.upsertBlock.run(
              hNum, hash, blk.header.parent, blk.header.root,
              blk.header.receiptRoot, blk.header.transactionRoot, decoded.length, JSON.stringify(txIds), blockVrJson
            );
            if (hBig > maxH) maxH = hBig;
          }
          const pruneBelow = maxH > KEEP_EMPTY_BLOCKS ? Number(maxH - KEEP_EMPTY_BLOCKS) : 0;
          if (pruneBelow > 0) stmts.pruneEmptyBlocks.run(pruneBelow);
          stmts.setMeta.run('last_indexed_height', maxH.toString());
          db.exec('COMMIT');
          lastIndexedHeight = maxH;
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch {}
          throw err;
        }
      }
      indexError = null;
    } catch (error) {
      indexError = error.message?.startsWith('OBSERVER_') ? error.message : 'INDEX_SYNC_FAILED';
      throw error;
    } finally {
      activeSync = null;
    }
  })();
  return activeSync;
}

void syncHistory().catch(() => {});
setInterval(() => { void syncHistory().catch(() => {}); }, 2500).unref();

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(data));
}

function readBoundedBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('BODY_TOO_LARGE'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function formatBlockRow(row) {
  let vrCalendar = null;
  if (row.vr_json) {
    try { vrCalendar = JSON.parse(row.vr_json); } catch {}
  }
  return {
    height: String(row.height),
    hash: row.hash,
    parent: row.parent,
    root: row.root,
    receiptRoot: row.receipt_root,
    transactionRoot: row.tx_root,
    txCount: row.tx_count,
    txIds: JSON.parse(row.tx_ids_json),
    vrCalendar,
  };
}

const server = createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }
  const parsed = new URL(req.url, 'http://127.0.0.1');

  if (req.method === 'GET' && parsed.pathname === '/v1/vr/now') {
    const siteParam = Number(parsed.searchParams.get('site') ?? 1);
    const siteIdx = Number.isInteger(siteParam) && siteParam >= 0 && siteParam <= 6 ? siteParam : 1;
    return sendJson(res, 200, vrSnapshotCached(Date.now(), siteIdx));
  }

  if (req.method === 'GET' && parsed.pathname === '/v1/rta') {
    try {
      const rtaRes = await upstreamJson(observerUpstream, '/v1/rta');
      if (rtaRes.status !== 200) return sendJson(res, rtaRes.status, rtaRes.body);
      const vrSeason = vrSnapshotCached(Date.now(), 1);
      const ayana = ['Makara', 'Kumbha', 'Mīna', 'Meṣa', 'Vṛṣabha', 'Mithuna'].includes(vrSeason.solarMasa)
        ? 'Uttarāyaṇa'
        : 'Dakṣiṇāyana';
      return sendJson(res, 200, { ...rtaRes.body, vrSeason: { ...vrSeason, ayana } });
    } catch (err) {
      return sendJson(res, 502, { error: 'RTA_LOOKUP_ERROR', message: err.message });
    }
  }

  if (req.method === 'GET' && parsed.pathname === '/v1/peers') {
    const { observer, validators } = await peerHealth();
    const activeHead = observer ?? validators.find(peer => peer && !peer.syncError);
    const lag = activeHead ? BigInt(activeHead.height) - lastIndexedHeight : null;
    return sendJson(res, 200, {
      observer: observer ? 'connected' : 'unreachable',
      validatorPeers: validatorUpstreams.length,
      reachableValidators: validators.filter(Boolean).length,
      healthyValidators: validators.filter(peer => peer?.role === 'validator' && !peer.syncError).length,
      validators,
      observerHead: observer,
      readHead: activeHead ?? null,
      indexedLag: lag?.toString() ?? null,
      indexError: indexError ?? (lag > 0n && (!lastHeadAdvance || Date.now() - lastHeadAdvance > 15_000) ? 'INDEX_BEHIND_HEAD' : null),
      lastObservedAdvanceAt: lastHeadAdvance ? new Date(lastHeadAdvance).toISOString() : null,
      broadcastMode: validatorUpstreams.length > 1 ? 'multi-peer-fanout' : 'single-validator',
      persistentHistory: isPersistent,
      syncedHeight: lastIndexedHeight.toString(),
    });
  }

  if (req.method === 'GET' && parsed.pathname === '/v1/history') {
    const addr = (parsed.searchParams.get('address') || '').trim();
    const limit = Math.min(100, Math.max(1, Number(parsed.searchParams.get('limit') || 50)));
    if (!ACCOUNT.test(addr)) return sendJson(res, 400, { error: 'INVALID_ADDRESS' });
    try {
      await syncHistory();
      const rows = stmts.txsByAddr.all(addr, limit);
      const entries = rows.map(r => JSON.parse(r.raw_json));
      return sendJson(res, 200, { address: addr, syncedHeight: lastIndexedHeight.toString(), persistent: isPersistent, entries });
    } catch (err) {
      return sendJson(res, 502, { error: 'HISTORY_SYNC_ERROR', message: err.message });
    }
  }

  if (req.method === 'GET' && parsed.pathname === '/v1/history/recent') {
    const limit = Math.min(100, Math.max(1, Number(parsed.searchParams.get('limit') || 25)));
    try {
      await syncHistory();
      const rows = stmts.recentTxs.all(limit);
      const entries = rows.map(r => JSON.parse(r.raw_json));
      return sendJson(res, 200, { syncedHeight: lastIndexedHeight.toString(), persistent: isPersistent, entries });
    } catch (err) {
      return sendJson(res, 502, { error: 'HISTORY_SYNC_ERROR', message: err.message });
    }
  }

  if (req.method === 'GET' && parsed.pathname === '/v1/blocks/recent') {
    const limit = Math.min(50, Math.max(1, Number(parsed.searchParams.get('limit') || 12)));
    try {
      await syncHistory();
      const rows = stmts.recentBlocks.all(limit);
      return sendJson(res, 200, { syncedHeight: lastIndexedHeight.toString(), blocks: rows.map(formatBlockRow) });
    } catch (err) {
      return sendJson(res, 502, { error: 'BLOCKS_SYNC_ERROR', message: err.message });
    }
  }

  if (req.method === 'GET' && parsed.pathname === '/v1/block') {
    const hStr = (parsed.searchParams.get('height') || '').trim();
    if (!/^(0|[1-9][0-9]{0,14})$/.test(hStr)) return sendJson(res, 400, { error: 'INVALID_HEIGHT' });
    try {
      await syncHistory();
      const hNum = Number(hStr);
      const cached = stmts.blockByHeight.get(hNum);
      if (cached) {
        const block = formatBlockRow(cached);
        const transactions = stmts.txsByHeight.all(hNum).map(r => JSON.parse(r.raw_json));
        return sendJson(res, 200, { block, transactions });
      }
      const hBig = BigInt(hStr);
      if (hBig === 0n) return sendJson(res, 404, { error: 'NOT_FOUND' });
      const resBlk = await upstreamJson(observerUpstream, `/v1/blocks?after=${hBig - 1n}&limit=1`);
      const blk = resBlk.status === 200 && Array.isArray(resBlk.body) ? resBlk.body[0]?.block : null;
      if (!blk?.header || blk.header.height !== hStr) return sendJson(res, 404, { error: 'NOT_FOUND' });
      const decoded = decodeBlockTransactions(blk);
      const transactions = [];
      for (const tx of decoded) {
        const recRes = await upstreamJson(observerUpstream, `/v1/receipts/${tx.id}`).catch(() => null);
        transactions.push(normalizeEntry(tx.id, blk.header.height, tx.body, recRes?.status === 200 ? recRes.body : null));
      }
      return sendJson(res, 200, {
        block: {
          height: blk.header.height,
          hash: '0x' + digest(BLOCK_DOMAIN, blk.header),
          parent: blk.header.parent,
          root: blk.header.root,
          receiptRoot: blk.header.receiptRoot,
          transactionRoot: blk.header.transactionRoot,
          txCount: transactions.length,
          txIds: transactions.map(t => t.id),
        },
        transactions,
      });
    } catch (err) {
      return sendJson(res, 502, { error: 'BLOCK_LOOKUP_ERROR', message: err.message });
    }
  }

  if (req.method === 'GET' && parsed.pathname === '/v1/tx') {
    const id = (parsed.searchParams.get('id') || '').trim().toLowerCase().replace(/^0x/, '');
    if (!HASH.test(id)) return sendJson(res, 400, { error: 'INVALID_TX_ID' });
    try {
      await syncHistory();
      const row = stmts.txById.get(id);
      const entry = row ? JSON.parse(row.raw_json) : null;
      const recRes = await upstreamJson(observerUpstream, `/v1/receipts/${id}`).catch(() => null);
      const receipt = recRes?.status === 200 ? recRes.body : null;
      if (!entry && !receipt) return sendJson(res, 404, { error: 'NOT_FOUND' });
      return sendJson(res, 200, { id, indexed: Boolean(entry), transaction: entry, receipt });
    } catch (err) {
      return sendJson(res, 502, { error: 'TX_LOOKUP_ERROR', message: err.message });
    }
  }

  const isPostTx = req.method === 'POST' && parsed.pathname === '/v1/transactions';
  if (req.method !== 'GET' && req.method !== 'HEAD' && !isPostTx) {
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  }

  if (isPostTx) {
    try {
      const body = await readBoundedBody(req, MAX_POST_BODY);
      const headers = { 'content-length': String(body.length) };
      if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
      const results = await Promise.allSettled(
        validatorUpstreams.map(peer => upstreamRequest(peer, '/v1/transactions', { method: 'POST', headers, body, timeoutMs: 10000 }))
      );
      const fulfilled = results.filter(r => r.status === 'fulfilled').map(r => r.value);
      const delivered = fulfilled.filter(r => r.status >= 200 && r.status < 300);
      const best = delivered.find(r => r.status === 200) || delivered[0] || fulfilled.find(r => r.status < 500) || fulfilled[0];
      if (!best) return sendJson(res, 502, { error: 'ALL_VALIDATORS_UNREACHABLE' });
      const outHeaders = { ...best.headers, 'x-mantra-broadcast-peers': `${delivered.length}/${validatorUpstreams.length}` };
      delete outHeaders['access-control-allow-origin'];
      res.writeHead(best.status, outHeaders);
      return res.end(best.body);
    } catch (err) {
      return sendJson(res, err.status || 502, { error: 'SUBMIT_ERROR', message: err.message });
    }
  }

  if (req.method !== 'GET' || !parsed.pathname.startsWith('/v1/')) {
    return sendJson(res, 404, { error: 'NOT_FOUND' });
  }
  const sources = [observerUpstream, ...validatorUpstreams];
  function relay(index) {
    if (res.destroyed || res.headersSent) return;
    if (index >= sources.length) return sendJson(res, 502, { error: 'UPSTREAM_UNAVAILABLE' });
    const target = new URL(parsed.pathname + parsed.search, sources[index]);
    const proxy = httpsRequest(target, { method: req.method, agent }, up => {
      if (up.statusCode >= 500) {
        up.resume();
        return relay(index + 1);
      }
      const outHeaders = { ...up.headers, 'x-mantra-read-peer': index === 0 ? 'observer' : 'validator' };
      delete outHeaders['access-control-allow-origin'];
      res.writeHead(up.statusCode, outHeaders);
      up.on('error', () => res.destroy());
      up.pipe(res);
    });
    proxy.setTimeout(4000, () => proxy.destroy(new Error('UPSTREAM_TIMEOUT')));
    proxy.on('error', () => res.headersSent ? res.destroy() : relay(index + 1));
    proxy.end();
  }
  relay(0);
});

const shutdown = () => {
  try { db.close(); } catch {}
  server.close(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(Number(port), '127.0.0.1', () => {
  console.log(`API bridge ready on 127.0.0.1:${port} (peers=${validatorUpstreams.length}, db=${isPersistent ? dbPath : 'memory'})`);
});
