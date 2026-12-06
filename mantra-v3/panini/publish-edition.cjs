'use strict';

const { readFileSync } = require('node:fs');
const { Agent, request: httpsRequest } = require('node:https');
const { request: httpRequest } = require('node:http');
const { parseArgs } = require('node:util');
const { loadWallet, passphrase, seal } = require('./wallet.cjs');
const { prepareEdition } = require('./editions.cjs');
const { requireRule } = require('./format.cjs');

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

async function waitReceipt(baseUrl, id, agent, timeoutMs = 30000) {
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
      'metadata-sha256', 'source-uri', 'metadata-uri', 'mint-nft',
      'tls-cert', 'tls-key', 'tls-ca',
    ].map(k => [k, { type: 'string' }])),
  });
  for (const k of ['node', 'key', 'passphrase-file', 'file', 'title', 'metadata-sha256', 'source-uri', 'metadata-uri']) {
    requireRule(values[k], 'MISSING_' + k.toUpperCase());
  }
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
  const validThrough = (BigInt(height) + 1000n).toString();

  const fileBytes = readFileSync(values.file);
  const coverSha256 = values['cover-sha256'] ? values['cover-sha256'].replace(/^0x/, '') : null;
  const prepared = prepareEdition(fileBytes, {
    title: values.title,
    author: values.author ?? '',
    coverSha256,
    legacyId: null,
  });

  const submitAndWait = async op => {
    const tx = seal(wallet, { version: '1', network, sender: wallet.address, nonce: (nonce++).toString(), validThrough, operation: op });
    const post = await reqJson(`${values.node}/v1/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(tx.length) },
      body: tx,
      agent,
    });
    requireRule(post.status === 200 || post.status === 202, 'TX_REJECTED: ' + JSON.stringify(post.body));
    const receipt = await waitReceipt(values.node, post.body.id, agent);
    requireRule(receipt.ok === true, 'TX_EXEC_FAILED: ' + JSON.stringify(receipt));
    return receipt;
  };

  const openReceipt = await submitAndWait({ kind: 'edition-open', manifest: prepared.manifest });
  const editionId = openReceipt.edition;

  for (let i = 0; i < prepared.chunks.length; i++) {
    await submitAndWait({
      kind: 'edition-chunk',
      edition: editionId,
      index: String(i),
      data: prepared.chunks[i].toString('base64'),
    });
  }

  const sealReceipt = await submitAndWait({ kind: 'edition-seal', edition: editionId });
  const pubReceipt = await submitAndWait({
    kind: 'satya-publish',
    edition: editionId,
    metadataSha256: values['metadata-sha256'],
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
    openHeight: openReceipt.height,
    sealHeight: sealReceipt.height,
    publishHeight: pubReceipt.height,
    publishBlock: pubReceipt.block,
    satyaRecordId: pubReceipt.satyaRecord,
    tokenId: pubReceipt.tokenId ?? null,
  }, null, 2));
}

main().catch(err => { console.error(err.stack || err.message); process.exitCode = 1; });
