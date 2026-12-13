'use strict';

const { readFileSync } = require('node:fs');
const { Agent, request: httpsRequest } = require('node:https');
const { request: httpRequest } = require('node:http');
const { parseArgs } = require('node:util');
const { loadWallet, passphrase, seal } = require('./wallet.cjs');
const { prepareEdition } = require('./editions.cjs');
const { requireRule } = require('./format.cjs');
const { buildVrSkySeal, ttFromUnixMs } = require('./vr-time.cjs');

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

async function waitReceipt(baseUrl, id, agent, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await reqJson(`${baseUrl}/v1/receipts/${id}`, { agent });
    if (res.status === 200 && res.body?.status === 'finalized') return res.body;
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Timed out waiting for finalized receipt ' + id);
}

async function main() {
  const { values } = parseArgs({
    options: Object.fromEntries([
      'node', 'key', 'passphrase-file', 'file', 'title', 'author', 'cover-sha256',
      'metadata-sha256', 'source-uri', 'metadata-uri', 'mint-nft', 'vr-seal', 'site',
      'tls-cert', 'tls-key', 'tls-ca', 'batch', 'edition', 'start-chunk', 'skip-seal', 'open-height', 'seal-height',
    ].map(k => [k, { type: 'string' }])),
  });
  for (const k of ['node', 'key', 'passphrase-file', 'file', 'title', 'metadata-sha256', 'source-uri', 'metadata-uri']) {
    requireRule(values[k], 'MISSING_' + k.toUpperCase());
  }
  const batchSize = values.batch ? Number(values.batch) : 1;
  requireRule(Number.isInteger(batchSize) && batchSize >= 1 && batchSize <= 16, 'INVALID_BATCH');
  const startChunk = values['start-chunk'] ? Number(values['start-chunk']) : 0;
  requireRule(Number.isInteger(startChunk) && startChunk >= 0, 'INVALID_START_CHUNK');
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

  const wallet = loadWallet(values.key, passphrase(values['passphrase-file']));
  const stRes = await reqJson(`${values.node}/v1/status`, { agent });
  requireRule(stRes.status === 200, 'NODE_STATUS_FAILED');
  const { network, height } = stRes.body;
  const accRes = await reqJson(`${values.node}/v1/account?address=${encodeURIComponent(wallet.address)}`, { agent });
  requireRule(accRes.status === 200, 'ACCOUNT_QUERY_FAILED');
  let nonce = BigInt(accRes.body.nonce) + 1n;
  let currentHeight = BigInt(height);

  const fileBytes = readFileSync(values.file);
  const coverSha256 = values['cover-sha256'] ? values['cover-sha256'].replace(/^0x/, '') : null;
  const attachVrSeal = values['vr-seal'] === 'true' || (values['vr-seal'] !== 'false' && stRes.body.version === '5');
  const siteIdx = values.site !== undefined ? Number(values.site) : 1;
  const manifestDetails = {
    title: values.title,
    author: values.author ?? '',
    coverSha256,
    legacyId: null,
  };
  if (attachVrSeal) {
    const tt = ttFromUnixMs(Date.now());
    manifestDetails.vrSeal = buildVrSkySeal(tt.day, tt.ns, siteIdx);
  }
  const prepared = prepareEdition(fileBytes, manifestDetails);

  const postOp = async op => {
    const validThrough = (currentHeight + 2000n).toString();
    const tx = seal(wallet, { version: '1', network, sender: wallet.address, nonce: (nonce++).toString(), validThrough, operation: op });
    const post = await reqJson(`${values.node}/v1/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(tx.length) },
      body: tx,
      agent,
    });
    requireRule(post.status === 200 || post.status === 202, 'TX_REJECTED: ' + JSON.stringify(post.body));
    return post.body.id;
  };

  const submitAndWait = async op => {
    const id = await postOp(op);
    const receipt = await waitReceipt(values.node, id, agent);
    requireRule(receipt.ok === true, 'TX_EXEC_FAILED: ' + JSON.stringify(receipt));
    if (receipt.height) currentHeight = BigInt(receipt.height);
    return receipt;
  };

  let openHeight = values['open-height'] ?? null;
  let editionId = values.edition ?? null;
  if (!editionId) {
    const openReceipt = await submitAndWait({ kind: 'edition-open', manifest: prepared.manifest });
    editionId = openReceipt.edition;
    openHeight = openReceipt.height;
    console.error(`[open] edition=${editionId} height=${openHeight}`);
  }

  for (let i = startChunk; i < prepared.chunks.length; i += batchSize) {
    const end = Math.min(i + batchSize, prepared.chunks.length);
    const ids = [];
    for (let j = i; j < end; j++) {
      ids.push(await postOp({
        kind: 'edition-chunk',
        edition: editionId,
        index: String(j),
        data: prepared.chunks[j].toString('base64'),
      }));
    }
    const receipts = await Promise.all(ids.map(id => waitReceipt(values.node, id, agent)));
    for (const receipt of receipts) {
      requireRule(receipt.ok === true, 'TX_EXEC_FAILED: ' + JSON.stringify(receipt));
      if (receipt.height && BigInt(receipt.height) > currentHeight) currentHeight = BigInt(receipt.height);
    }
    console.error(`[chunks] ${end}/${prepared.chunks.length} height=${currentHeight}`);
  }

  const sealReceipt = values['skip-seal'] === 'true'
    ? { height: values['seal-height'] ?? null }
    : await submitAndWait({ kind: 'edition-seal', edition: editionId });
  const metadataSha256 = '0x' + values['metadata-sha256'].replace(/^0x/, '').toLowerCase();
  const pubReceipt = await submitAndWait({
    kind: 'satya-publish',
    edition: editionId,
    metadataSha256,
    sourceUri: values['source-uri'],
    metadataUri: values['metadata-uri'],
    mintNft: values['mint-nft'] !== 'false',
  });

  console.log(JSON.stringify({
    status: 'PUBLISHED_ON_MANTRA_V3',
    network,
    publisher: wallet.address,
    editionId,
    chunks: prepared.chunks.length,
    bytes: fileBytes.length,
    textRoot: prepared.manifest.textRoot,
    openHeight,
    sealHeight: sealReceipt.height,
    publishHeight: pubReceipt.height,
    publishBlock: pubReceipt.block,
    satyaRecordId: pubReceipt.satyaRecord,
    tokenId: pubReceipt.tokenId ?? null,
  }, null, 2));
}

main().catch(err => { console.error(err.stack || err.message); process.exitCode = 1; });
