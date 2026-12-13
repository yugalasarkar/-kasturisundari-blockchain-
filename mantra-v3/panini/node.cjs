'use strict';

const { createServer } = require('node:http');
const { Agent, createServer: createSecureServer, request: secureRequest } = require('node:https');
const { isIP } = require('node:net');
const { once } = require('node:events');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { statfsSync } = require('node:fs');
const { dirname } = require('node:path');
const { NodeStore, MAX_SYNC_BLOCKS } = require('./store.cjs');
const { blockId } = require('./continuation.cjs');
const { Consensus } = require('./bft.cjs');
const { RuleError, MAX_ENVELOPE_BYTES, requireRule, uint } = require('./format.cjs');

const MAX_FETCH = 1_950_000;
const MAX_VOTE = 265_000;
const LOCAL = new Set(['127.0.0.1', '[::1]', 'localhost']);
const UINT64 = (1n << 64n) - 1n;
const DISK_RESERVE = 512 * 1024 * 1024;
const TLS = { minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: 'X25519MLKEM768', rejectUnauthorized: true };

async function boundedBody(stream, maximum, code) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    requireRule(size <= maximum, code);
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

function reply(response, status, value) {
  if (response.destroyed) return;
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(value));
}

function operatorPeer(value, secure, allowPublicObserver = false) {
  const url = new URL(value);
  const pathOk = allowPublicObserver ? (!url.pathname.includes('..')) : url.pathname === '/';
  const reachable = allowPublicObserver
    ? (url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL.has(url.hostname)))
    : (secure ? url.protocol === 'https:' : url.protocol === 'http:' && LOCAL.has(url.hostname));
  requireRule(reachable && !url.username &&
    !url.password && !url.search && !url.hash && pathOk, 'PEER_ENDPOINT');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

function peerUrl(peer, route) {
  return new URL(String(route).replace(/^\/+/, ''), peer);
}

function requestPeer(url, { agent, signal, body }) {
  const method = body ? 'POST' : 'GET';
  const headers = body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {};
  if (!agent) return fetch(url, { method, headers, body, redirect: 'error', signal }).then(response => {
    requireRule(response.ok && response.body, 'PEER_RESPONSE');
    return response.body;
  });
  return new Promise((resolve, reject) => {
    const request = secureRequest(url, { method, headers, signal, agent }, response => {
      if (response.statusCode >= 200 && response.statusCode < 300) resolve(response);
      else { response.resume(); reject(new RuleError('PEER_RESPONSE')); }
    });
    request.once('error', reject);
    request.end(body);
  });
}

async function getPeer(peer, route, signal, agent) {
  const response = await requestPeer(peerUrl(peer, route), { agent, signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]) });
  return JSON.parse((await boundedBody(response, MAX_FETCH, 'PEER_RESPONSE_SIZE')).toString('utf8'));
}

async function follow(store, peer, signal, agent, announcement) {
  const local = store.status();
  const remote = announcement ?? await getPeer(peer, '/v1/status', signal, agent);
  requireRule(remote.network === local.network && remote.mode === local.mode, 'PEER_NETWORK');
  const height = uint(remote.height, UINT64);
  let current = BigInt(local.height);
  requireRule(height >= current, 'PEER_LAG');
  if (height === current) {
    requireRule(remote.hash === local.hash && remote.root === local.root, 'PEER_DIVERGED');
    return;
  }

  for (let page = 0; page < 32 && current < height && !signal.aborted; page++) {
    const batch = await getPeer(peer, '/v1/blocks?after=' + current.toString() + '&limit=' + MAX_SYNC_BLOCKS, signal, agent);
    requireRule(Array.isArray(batch) && batch.length > 0 && batch.length <= MAX_SYNC_BLOCKS, 'PEER_BLOCKS');
    requireRule(batch[0]?.block?.header?.height === String(current + 1n), 'PEER_BLOCKS');
    const announced = batch.find(record => record?.block?.header?.height === remote.height);
    if (announced) {
      const { header } = announced.block;
      requireRule('0x' + blockId(header) === remote.hash && header.root === remote.root, 'PEER_DIVERGED');
    }
    store.ingest(batch);
    current = BigInt(batch[batch.length - 1].block.header.height);
    if (batch.length < MAX_SYNC_BLOCKS) break;
  }
}

async function followAny(store, upstreams, signal, agent) {
  if (upstreams.length === 1) return follow(store, upstreams[0], signal, agent);
  const local = store.status();
  const replies = await Promise.allSettled(upstreams.map(async peer => {
    const status = await getPeer(peer, '/v1/status', signal, agent);
    requireRule(status.network === local.network && status.mode === local.mode, 'PEER_NETWORK');
    return { peer, status, height: uint(status.height, UINT64) };
  }));
  const candidates = replies.filter(reply => reply.status === 'fulfilled').map(reply => reply.value)
    .sort((a, b) => a.height === b.height ? 0 : a.height > b.height ? -1 : 1);
  let lastError;
  for (const { peer, status } of candidates) {
    try { await follow(store, peer, signal, agent, status); return; }
    catch (error) { lastError = error; }
  }
  throw lastError ?? new RuleError('PEERS_UNREACHABLE');
}

async function startNode({ database, journal, policy, operator, peer, validator, peers = [], roundTimeout = 1500, editionSeed, release, tls, listenBind, port = 0, period = 4000,
  empty = false, report = () => {} }) {
  requireRule(Number.isSafeInteger(port) && port >= 0 && port <= 65535, 'PORT');
  requireRule(Number.isSafeInteger(period) && period >= 100 && period <= 60_000, 'PERIOD');
  requireRule(Number.isSafeInteger(roundTimeout) && roundTimeout >= 150 && roundTimeout <= 60_000, 'BFT_TIMEOUT');
  const observerPeers = Array.isArray(peer) ? peer : peer ? [peer] : [];
  requireRule(!(operator && (observerPeers.length || validator)) && !(validator && observerPeers.length) &&
    (validator ? peers.length === 3 && new Set(peers).size === 3 : peers.length === 0), 'NODE_MODE');
  requireRule(!tls || (tls.key && tls.cert && tls.ca && isIP(tls.bind || '127.0.0.1')), 'TLS_CONFIGURATION');
  const role = validator ? 'validator' : operator ? 'producer' : 'observer';
  requireRule(!listenBind || (role === 'observer' && isIP(listenBind)), 'TLS_CONFIGURATION');
  const upstreams = observerPeers.map(value => operatorPeer(value, !!tls, role === 'observer' && !tls));
  const neighbors = peers.map(value => operatorPeer(value, !!tls));
  const address = tls?.bind || listenBind || '127.0.0.1';
  const credentials = tls && { key: tls.key, cert: tls.cert, ca: tls.ca };
  const store = new NodeStore(database, journal, policy, editionSeed, release);
  if (operator && (store.chain.policy.mode !== 'single-operator' ||
      !store.chain.policy.identities.has(operator.address))) {
    store.close();
    throw new RuleError('OPERATOR_POLICY');
  }
  let consensus;
  try { if (validator) consensus = new Consensus(store, validator, roundTimeout, period); }
  catch (error) { store.close(); throw error; }

  const lifecycle = new AbortController();
  let syncError = null;
  let pulse;
  const networkPulses = new Map();
  let halt = false;
  let lastGossip = 0;
  let lastSync = 0;
  function diskAvailable() {
    if (database === ':memory:') return true;
    const { bavail, bsize } = statfsSync(dirname(database));
    return bavail * bsize >= DISK_RESERVE;
  }
  const handle = async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      const path = url.pathname;
      if (request.method === 'GET') {
        if (path === '/v1/satya/records') {
          return reply(response, 200, { records: store.satyaRecords() });
        }
        if (path === '/v1/rta') {
          return reply(response, 200, { rta: store.rtaStatus() });
        }
        if (path === '/v1/nfts') {
          return reply(response, 200, { nfts: store.satyaNfts() });
        }
        if (path === '/v1/legacy-pending') {
          return reply(response, 200, { legacyPending: store.legacyPending() });
        }
        if (path === '/v1/market') {
          return reply(response, 200, store.satyaMarket());
        }
        if (path === '/v1/dex') {
          return reply(response, 200, store.dexState());
        }
        const edition = /^\/v1\/editions\/([a-f0-9]{64})(?:\/(text|chunks\/([0-9]{1,5})))?$/.exec(path);
        if (edition) {
          const [, id, resource, chunk] = edition;
          if (resource === 'text') {
            const result = store.editionText(id);
            if (!result) return reply(response, 404, { error: 'EDITION_NOT_SEALED' });
            response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': result.bytes,
              'X-Content-Type-Options': 'nosniff' });
            await pipeline(Readable.from(result.chunks), response);
          } else if (resource) {
            const data = store.editionChunk(id, chunk);
            if (!data) return reply(response, 404, { error: 'NOT_FOUND' });
            response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': data.length,
              'X-Content-Type-Options': 'nosniff' });
            response.end(data);
          } else {
            const result = store.edition(id);
            reply(response, result ? 200 : 404, result ?? { error: 'NOT_FOUND' });
          }
          return;
        }
        if (path === '/v1/status') {
          reply(response, 200, { name: 'Mantra', role, syncError, round: consensus?.state.round, ...store.status() });
          return;
        }
        if (path === '/v1/blocks') {
          requireRule(url.searchParams.has('after'), 'BLOCK_RANGE');
          const after = uint(url.searchParams.get('after'), UINT64);
          const limit = Number(uint(url.searchParams.get('limit') ?? String(MAX_SYNC_BLOCKS), BigInt(MAX_SYNC_BLOCKS)));
          reply(response, 200, store.blockRange(after, limit));
          return;
        }
        if (path === '/v1/account') {
          reply(response, 200, store.account(url.searchParams.get('address')));
          return;
        }
        if (path.startsWith('/v1/receipts/')) {
          const result = store.receipt(path.slice('/v1/receipts/'.length));
          reply(response, result ? 200 : 404, result || { error: 'NOT_FOUND' });
          return;
        }
      }
      if (request.method === 'POST' && path === '/v1/bft' && consensus) {
        requireRule(!halt && request.headers['content-type'] === 'application/json', 'CONSENSUS_POLICY');
        const bytes = await boundedBody(request, MAX_VOTE, 'PEER_RESPONSE_SIZE');
        consensus.receive(JSON.parse(bytes.toString('utf8')));
        reply(response, 200, { received: true });
        return;
      }
      if (request.method === 'POST' && path === '/v1/transactions') {
        if ((role !== 'producer' && role !== 'validator') || halt) {
          reply(response, 405, { error: 'READ_ONLY_NODE' });
          return;
        }
        if (!diskAvailable()) return reply(response, 503, { error: 'DISK_LOW' });
        requireRule(request.headers['content-type'] === 'application/octet-stream', 'CONTENT_TYPE');
        const length = request.headers['content-length'];
        requireRule(length === undefined || (/^\d+$/.test(length) && Number(length) <= MAX_ENVELOPE_BYTES), 'ENVELOPE_SIZE');
        const bytes = await boundedBody(request, MAX_ENVELOPE_BYTES, 'ENVELOPE_SIZE');
        const result = store.enqueue(bytes);
        reply(response, result.status === 'finalized' ? 200 : 202, result);
        return;
      }
      reply(response, 404, { error: 'NOT_FOUND' });
    } catch (error) {
      if (response.headersSent) { response.destroy(); return; }
      if (error instanceof RuleError) {
        reply(response, error.code === 'QUEUE_FULL' ? 429 : 400, { error: error.code });
      } else {
        report('request failure', error);
        reply(response, 500, { error: 'NODE_FAILURE' });
      }
    }
  };
  let server, agent;
  try {
    server = tls ? createSecureServer({ ...TLS, ...credentials, requestCert: true }, handle) : createServer(handle);
    if (tls) agent = new Agent({ ...TLS, ...credentials, keepAlive: true, maxSockets: 12 });
    server.requestTimeout = 5000;
    server.headersTimeout = 5000;
    server.maxConnections = 32;
    server.listen(port, address);
    await once(server, 'listening');
  } catch (error) {
    agent?.destroy();
    store.close();
    throw error;
  }

  const tick = () => {
    if (pulse || halt || lifecycle.signal.aborted) return;
    pulse = Promise.resolve().then(async () => {
      if (!diskAvailable()) {
        if (syncError !== 'DISK_LOW') report('node tick paused', new RuleError('DISK_LOW'));
        syncError = 'DISK_LOW';
        return;
      }
      if (upstreams.length) await followAny(store, upstreams, lifecycle.signal, agent);
      if (operator) {
        const result = store.produce(operator, empty);
        if (result) report('committed', { height: result.height, hash: result.hash });
      }
      if (consensus) {
        consensus.tick();
        const now = performance.now();
        if (now - lastGossip >= 180) {
          lastGossip = now;
          const items = consensus.state.outbox.filter(message => Number(message.round) >= consensus.state.round - 1);
          for (const neighbor of neighbors) {
            if (networkPulses.has(neighbor.href)) continue;
            const tasks = [];
            for (const payload of items) {
              tasks.push(requestPeer(new URL('/v1/bft', neighbor), { agent, body: JSON.stringify(payload),
                signal: AbortSignal.any([lifecycle.signal, AbortSignal.timeout(900)]) })
                .then(response => boundedBody(response, 1024, 'PEER_RESPONSE_SIZE')));
            }
            if (now - lastSync >= 400) tasks.push(follow(store, neighbor, lifecycle.signal, agent));
            const gossip = Promise.allSettled(tasks).finally(() => networkPulses.delete(neighbor.href));
            networkPulses.set(neighbor.href, gossip);
          }
          if (now - lastSync >= 400) lastSync = now;
        }
      }
      syncError = null;
    }).catch(error => {
      if (lifecycle.signal.aborted) return;
      if (consensus) halt = true;
      const reason = error.code || error.name;
      if (syncError !== reason) report('node tick failed', error);
      syncError = reason;
    }).finally(() => { pulse = null; });
  };
  const timer = upstreams.length || operator || consensus ? setInterval(tick, consensus ? Math.min(period, 100) : period) : null;
  if (upstreams.length || consensus) tick();
  let closing;

  return {
    url: (tls ? 'https://' : 'http://') + (isIP(address) === 6 ? '[' + address + ']' : address) + ':' + server.address().port,
    close() {
      if (!closing) {
        closing = (async () => {
          clearInterval(timer);
          lifecycle.abort();
          agent?.destroy();
          const stopped = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
          await Promise.all([pulse, ...networkPulses.values(), stopped]);
          store.close();
        })();
      }
      return closing;
    },
  };
}

module.exports = { startNode };
