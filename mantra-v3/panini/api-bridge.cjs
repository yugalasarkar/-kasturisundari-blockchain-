'use strict';

const { createServer } = require('node:http');
const { Agent, request: httpsRequest } = require('node:https');
const { readFileSync } = require('node:fs');
const { ACCOUNT, digest } = require('./format.cjs');

const SIGNING_DOMAIN = 'KasturiChain/सूत्र/transaction/v1';
const CUTOVER_ANCHOR_HEIGHT = 282239n;

const [observerUpstream, validatorUpstream, port, cert, key, ca] = process.argv.slice(2);
const agent = new Agent({
  cert: readFileSync(cert),
  key: readFileSync(key),
  ca: readFileSync(ca),
  minVersion: 'TLSv1.3',
  maxVersion: 'TLSv1.3',
  ecdhCurve: 'X25519MLKEM768',
  rejectUnauthorized: true,
  keepAlive: true,
  maxSockets: 6,
});

function upstreamJson(baseUrl, path) {
  return new Promise((resolve, reject) => {
    const target = new URL(path, baseUrl);
    const req = httpsRequest(target, { method: 'GET', agent }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
        catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

let lastIndexedHeight = CUTOVER_ANCHOR_HEIGHT;
let activeSync = null;
const historyByAddress = new Map();

function pushHistory(addr, entry) {
  if (!addr || !ACCOUNT.test(addr)) return;
  let list = historyByAddress.get(addr);
  if (!list) {
    list = [];
    historyByAddress.set(addr, list);
  }
  if (!list.some(x => x.id === entry.id && x.height === entry.height)) {
    list.push(entry);
  }
}

async function syncHistory() {
  if (activeSync) return activeSync;
  activeSync = (async () => {
    try {
      while (true) {
        const res = await upstreamJson(observerUpstream, `/v1/blocks?after=${lastIndexedHeight}&limit=8`);
        if (res.status !== 200 || !Array.isArray(res.body) || res.body.length === 0) break;
        for (const item of res.body) {
          const blk = item?.block;
          if (!blk?.header) continue;
          const height = blk.header.height;
          if (Array.isArray(blk.transactions) && blk.transactions.length > 0) {
            for (const txB64 of blk.transactions) {
              try {
                const env = JSON.parse(Buffer.from(txB64, 'base64').toString('utf8'));
                const body = env?.body;
                if (!body?.operation || !body?.sender) continue;
                const id = digest(SIGNING_DOMAIN, body);
                const recRes = await upstreamJson(observerUpstream, `/v1/receipts/${id}`).catch(() => null);
                const receipt = recRes?.status === 200 ? recRes.body : null;
                const op = body.operation;
                const entry = {
                  id,
                  height,
                  kind: op.kind,
                  sender: body.sender,
                  to: op.to || null,
                  amount: op.amount || receipt?.wei || receipt?.rtaClaimed || receipt?.rtaBond || receipt?.rtaUnbond || null,
                  tokenId: op.tokenId || receipt?.tokenId || null,
                  nfts: receipt?.nfts || null,
                  legacyAddress: op.legacyAddress || receipt?.legacyClaimed || null,
                  ok: receipt?.ok ?? true,
                  code: receipt?.code ?? null,
                };
                pushHistory(body.sender, entry);
                if (op.to && op.to !== body.sender) pushHistory(op.to, entry);
              } catch {}
            }
          }
          lastIndexedHeight = BigInt(height);
        }
      }
    } finally {
      activeSync = null;
    }
  })();
  return activeSync;
}

void syncHistory().catch(() => {});
setInterval(() => { void syncHistory().catch(() => {}); }, 2500).unref();

createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }
  const parsed = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'GET' && parsed.pathname === '/v1/history') {
    const addr = (parsed.searchParams.get('address') || '').trim();
    const limit = Math.min(100, Math.max(1, Number(parsed.searchParams.get('limit') || 50)));
    if (!ACCOUNT.test(addr)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'INVALID_ADDRESS' }));
    }
    try {
      await syncHistory();
      const raw = historyByAddress.get(addr) || [];
      const entries = raw.slice(-limit).reverse();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ address: addr, syncedHeight: lastIndexedHeight.toString(), entries }));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'HISTORY_SYNC_ERROR', message: err.message }));
    }
  }

  const isPostTx = req.method === 'POST' && req.url === '/v1/transactions';
  if (req.method !== 'GET' && req.method !== 'HEAD' && !isPostTx) {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'METHOD_NOT_ALLOWED' }));
  }
  const upstream = isPostTx ? validatorUpstream : observerUpstream;
  const target = new URL(req.url, upstream);
  const headers = {};
  if (isPostTx) {
    if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
    if (req.headers['content-length']) headers['content-length'] = req.headers['content-length'];
  }
  const proxy = httpsRequest(target, { method: req.method, headers, agent }, up => {
    const outHeaders = { ...up.headers };
    delete outHeaders['access-control-allow-origin'];
    res.writeHead(up.statusCode, outHeaders);
    up.pipe(res);
  });
  proxy.on('error', err => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'UPSTREAM_ERROR', message: err.message }));
  });
  if (isPostTx) req.pipe(proxy);
  else proxy.end();
}).listen(Number(port), '127.0.0.1', () => console.log('API bridge ready on 127.0.0.1:' + port));
