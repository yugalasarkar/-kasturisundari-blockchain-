'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { parseArgs } = require('node:util');
const { ROOT, GENESIS_HASH, CHAIN_ID, LIVE_GENESIS, PATCHED_IMAGE, json, transitionGenesis, stringify } = require('./chain.cjs');
const { getAddress } = require('ethers');
const { readTrust, verifySignedBytes } = require('./hybrid-signatures.cjs');

function docker(args, optional = false) {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0 && !optional) throw new Error(result.stderr?.trim() || result.error?.message || 'Docker failed');
  return result.stdout?.trim();
}

async function isolatedGenesis(file, image) {
  const name = 'rta-check-' + randomBytes(6).toString('hex');
  docker(['image', 'inspect', image]);
  try {
    docker(['run', '-d', '--rm', '--pull', 'never', '--name', name, '-e', 'JAVA_OPTS=-Xmx320m -XX:ActiveProcessorCount=2',
      '-p', '127.0.0.1::8545', '-v', realpathSync(file) + ':/genesis.json:ro', image,
      '--data-path=/tmp/test-data', '--genesis-file=/genesis.json', '--p2p-enabled=false', '--rpc-http-enabled',
      '--rpc-http-host=0.0.0.0', '--rpc-http-api=ETH,WEB3', '--host-allowlist=localhost,127.0.0.1']);
    const url = 'http://' + docker(['port', name, '8545']);
    const body = JSON.stringify([
      { jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: ['0x0', false] },
      { jsonrpc: '2.0', id: 2, method: 'eth_chainId', params: [] },
    ]);
    const timeoutAt = Date.now() + 90_000;
    while (Date.now() < timeoutAt) {
      try {
        const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
          body, signal: AbortSignal.timeout(2000) });
        const list = await response.json();
        const header = list.find(item => item.id === 1)?.result;
        const chain = list.find(item => item.id === 2)?.result;
        if (header && chain) return { header, chain: BigInt(chain) };
      } catch (error) {
        if (!(error instanceof TypeError || error instanceof SyntaxError || error.name === 'TimeoutError')) throw error;
      }
      await delay(500);
    }
    throw new Error('isolated Besu did not return block 0');
  } finally {
    docker(['rm', '-f', name], true);
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    genesis: { type: 'string' }, trust: { type: 'string' }, image: { type: 'string', default: PATCHED_IMAGE },
  } });
  if (!values.genesis) throw new Error('usage: npm run upgrade:verify -- --genesis out/genesis.json [--image LOCAL_IMAGE_ID]');
  const checksum = createHash('sha256');
  for (const name of ['qbft-height-transitions.patch', 'qbft-claim-issuance.patch', 'java/RtaClaimRewardProcessor.java']) {
    checksum.update(readFileSync(resolve(ROOT, 'besu', name)));
  }
  const label = docker(['image', 'inspect', '--format', '{{index .Config.Labels "org.kasturi.qbft-rta.sha256"}}', values.image]);
  assert.equal(label, checksum.digest('hex'), 'the selected Besu image must contain the claim-only issuance patch');
  const original = json(LIVE_GENESIS);
  const candidateBytes = readFileSync(values.genesis);
  const trust = readTrust(values.trust || process.env.RTA_HYBRID_TRUST);
  verifySignedBytes(values.genesis, candidateBytes, trust, { scope: 'upgrade', chainId: CHAIN_ID, genesisHash: GENESIS_HASH });
  const candidate = JSON.parse(candidateBytes);
  const first = candidate.config.transitions.qbft[0];
  assert.deepEqual(candidate, transitionGenesis(original, first.block, getAddress(first.rtaissuanceengine),
    getAddress(first.validatorcontractaddress), first.rtaissuancecodehash));
  const scratch = mkdtempSync(join(tmpdir(), 'rta-verified-genesis-'));
  try {
    const snapshot = join(scratch, 'genesis.json');
    writeFileSync(snapshot, candidateBytes, { flag: 'wx' });
    const [before, after] = await Promise.all([isolatedGenesis(LIVE_GENESIS, values.image), isolatedGenesis(snapshot, values.image)]);
    assert.equal(before.chain, CHAIN_ID);
    assert.equal(after.chain, CHAIN_ID);
    assert.equal(after.header.hash, GENESIS_HASH);
    assert.deepEqual(after.header, before.header);
    console.log(stringify({ hash: after.header.hash, stateRoot: after.header.stateRoot,
      fileSha256: createHash('sha256').update(candidateBytes).digest('hex'), blockZeroIdentical: true,
      hybridSignaturesVerified: true, fork: first.block, verifiedTransitions: candidate.config.transitions.qbft.length }));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { isolatedGenesis };
