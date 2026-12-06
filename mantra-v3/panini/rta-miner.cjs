'use strict';

const { readFileSync } = require('node:fs');
const { Agent, request: httpsRequest } = require('node:https');
const { request: httpRequest } = require('node:http');
const { parseArgs } = require('node:util');
const { AbiCoder, keccak256 } = require('ethers');
const { loadWallet, passphrase, seal } = require('./wallet.cjs');
const { requireRule } = require('./format.cjs');
const { corpusAt } = require('./rta-native.cjs');
const { miningWindow, nativeChallenge, sampleIndices } = require('../migration/rta.cjs');
const { CorpusDisk, sequential } = require('../scripts/corpus-data.cjs');

const ABI = AbiCoder.defaultAbiCoder();

function reqJson(urlStr, { method = 'GET', headers = {}, body = null, agent = null } = {}) {
  const url = new URL(urlStr);
  const mod = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = mod(url, { method, headers, agent }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try { resolve({ status: res.statusCode, body: JSON.parse(text) }); }
        catch { resolve({ status: res.statusCode, body: text }); }
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function getJson(urlStr, agent) {
  const res = await reqJson(urlStr, { agent });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

/** Seal, broadcast to all peer validators, and await finality on primary node. */
async function broadcastOp(nodeUrls, agent, wallet, network, height, operation) {
  const primary = nodeUrls[0];
  const acc = await getJson(`${primary}/v1/account?address=${encodeURIComponent(wallet.address)}`, agent);
  const nonce = (BigInt(acc.nonce) + 1n).toString();
  const validThrough = (BigInt(height) + 120n).toString();
  const bytes = seal(wallet, {
    version: '1',
    network,
    sender: wallet.address,
    nonce,
    validThrough,
    operation,
  });
  const posts = await Promise.allSettled(nodeUrls.map(url =>
    reqJson(`${url}/v1/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length) },
      body: bytes,
      agent,
    })
  ));
  const okPost = posts.find(p => p.status === 'fulfilled' && p.value.status >= 200 && p.value.status < 300);
  if (!okPost) {
    throw new Error('Submit rejected by all nodes: ' + JSON.stringify(posts.map(p => p.reason?.message || p.value?.body)));
  }
  const txId = okPost.value.body.id;
  for (let i = 0; i < 40; i++) {
    const rec = await getJson(`${primary}/v1/receipts/${txId}`, agent).catch(() => null);
    if (rec?.status === 'finalized') return rec;
    await new Promise(r => setTimeout(r, 300));
  }
  return okPost.value.body;
}

/** Compute Akshara 4-chunk Merkle proofs and Proof-of-Work nonce. */
function solveChallenge(task, disk) {
  const indices = sampleIndices(task.seed, BigInt(task.chunks));
  const samples = indices.map(i => disk.sample(i));
  const result = sequential(task.seed, Number(task.rounds));
  const target = BigInt(task.target);
  for (let nonce = 0n; nonce < 5_000_000n; nonce++) {
    const h = BigInt(keccak256(ABI.encode(['bytes32', 'bytes32', 'uint64'], [task.seed, result, nonce])));
    if (h <= target) return { nonce: nonce.toString(), result, samples };
  }
  throw new Error('PoW target search exhausted');
}

async function runCycle(nodeUrls, agent, wallet, disk, state) {
  const primary = nodeUrls[0];
  const st = await getJson(`${primary}/v1/status`, agent);
  const height = BigInt(st.height);
  if (state.lastPolledHeight === height) return;
  const prevPolled = state.lastPolledHeight;
  state.lastPolledHeight = height;

  const { rta } = await getJson(`${primary}/v1/rta`, agent);
  if (!rta) return;

  const myBond = (rta.miners || []).find(([addr]) => addr === wallet.address)?.[1];
  if (myBond?.frozen) {
    console.warn(`[rta-miner] Bond frozen for ${wallet.address}`);
    return;
  }
  if (!myBond || BigInt(myBond.bond) < BigInt(rta.bondWei)) {
    if (state.autoBond && !state.bondAttempted) {
      state.bondAttempted = true;
      const acc = await getJson(`${primary}/v1/account?address=${encodeURIComponent(wallet.address)}`, agent);
      if (BigInt(acc.balance || 0) >= BigInt(rta.bondWei)) {
        const rec = await broadcastOp(nodeUrls, agent, wallet, st.network, height, { kind: 'rta-bond' });
        console.log(`[rta-miner] Posted 100 NILA PoR bond:`, JSON.stringify(rec));
      } else {
        console.warn(`[rta-miner] Balance too low to auto-bond 100 NILA for ${wallet.address}`);
      }
      return;
    }
    if (!state.warnedNoBond) {
      state.warnedNoBond = true;
      console.warn(`[rta-miner] ${wallet.address} needs an active 100 NILA Proof of Ṛta bond (use Dhana Wallet -> Ṛta tab or --auto-bond).`);
    }
    return;
  }

  // 1. Claim rewards for any finalized past epoch we participated in
  for (const [epKey, ep] of rta.epochs || []) {
    if (ep.participants.includes(wallet.address) &&
        !ep.claimed.includes(wallet.address) &&
        height >= BigInt(ep.activeEnd)) {
      const rec = await broadcastOp(nodeUrls, agent, wallet, st.network, height, { kind: 'rta-claim', epoch: epKey });
      console.log(`[rta-miner] Claimed epoch #${epKey}:`, JSON.stringify(rec));
    }
  }

  // 2. Submit proof for active epoch targeting next block (height + 1)
  const targetHeight = height + 1n;
  const win = miningWindow(rta, targetHeight);
  if (!win.activeNow || height + 2n >= win.activeEnd) return;

  const epKey = win.epoch.toString();
  const ep = (rta.epochs || []).find(([k]) => k === epKey)?.[1];
  if (ep?.participants.includes(wallet.address)) return;

  // For brand-new epochs, wait for an observed height transition so we submit at the start of the 4s slot
  if (!ep && prevPolled === null) return;

  const corpus = corpusAt(rta.corpora, win.epoch);
  requireRule(disk.info.root.toLowerCase() === corpus.root.toLowerCase(), 'CORPUS_ROOT_MISMATCH');

  const prevKey = (win.epoch > 0n ? win.epoch - 1n : 0n).toString();
  const prevParticipants = (rta.epochs || []).find(([k]) => k === prevKey)?.[1]?.participants.length ?? 0;
  const parentHash = ep ? ep.parentHash : st.hash;

  const task = nativeChallenge(st.network, wallet.address, parentHash, { ...win, activeNow: true }, corpus, prevParticipants);
  const work = solveChallenge(task, disk);
  const rec = await broadcastOp(nodeUrls, agent, wallet, st.network, height, {
    kind: 'rta-submit',
    epoch: epKey,
    work,
  });
  console.log(`[rta-miner] Epoch #${epKey} @ h=${st.height}:`, JSON.stringify(rec));
}

async function main() {
  const { values } = parseArgs({
    options: {
      node: { type: 'string', multiple: true, default: ['http://127.0.0.1:29050'] },
      key: { type: 'string' },
      'passphrase-file': { type: 'string' },
      corpus: { type: 'string' },
      'tls-cert': { type: 'string' },
      'tls-key': { type: 'string' },
      'tls-ca': { type: 'string' },
      interval: { type: 'string', default: '300' },
      'auto-bond': { type: 'boolean', default: false },
      once: { type: 'boolean', default: false },
    },
  });
  requireRule(values.key && values['passphrase-file'] && values.corpus, 'MISSING_ARGS');
  const agent = values['tls-cert']
    ? new Agent({
        cert: readFileSync(values['tls-cert']),
        key: readFileSync(values['tls-key']),
        ca: readFileSync(values['tls-ca']),
        minVersion: 'TLSv1.3',
        maxVersion: 'TLSv1.3',
        ecdhCurve: 'X25519MLKEM768',
        rejectUnauthorized: true,
      })
    : null;
  const nodeUrls = values.node.map(u => u.replace(/\/+$/, ''));
  const wallet = loadWallet(values.key, passphrase(values['passphrase-file']));
  const disk = new CorpusDisk(values.corpus);
  const intervalMs = Math.max(200, Number(values.interval) || 300);
  const state = { lastPolledHeight: null, autoBond: values['auto-bond'], bondAttempted: false, warnedNoBond: false };

  console.log(`[rta-miner] Started for ${wallet.address} on ${nodeUrls.join(', ')} (corpus ${disk.info.root})`);
  do {
    try {
      await runCycle(nodeUrls, agent, wallet, disk, state);
    } catch (err) {
      console.error('[rta-miner] Cycle error:', err.message);
    }
    if (!values.once) await new Promise(r => setTimeout(r, intervalMs));
  } while (!values.once);
  disk.close();
}

main().catch(err => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
