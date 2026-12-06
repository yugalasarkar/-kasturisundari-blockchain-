'use strict';

const { getAddress, keccak256, recoverAddress, toQuantity } = require('ethers');
const { CHAIN_ID, GENESIS_HASH, VALIDATORS } = require('../scripts/chain.cjs');
const { commitEvidence } = require('../scripts/qbft-commit.cjs');

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function rpcAt(endpoint) {
  const url = new URL(endpoint);
  check(url.protocol === 'http:' && url.hostname === '127.0.0.1' && !url.username && !url.password &&
    url.pathname === '/' && !url.search && !url.hash, 'Use a loopback RPC or an SSH tunnel');
  return async calls => {
    check(calls.length > 0 && calls.length <= 200, 'RPC batch size out of range');
    const json = calls.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params }));
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(json), redirect: 'error', signal: AbortSignal.timeout(30_000) });
    check(response.ok, 'HTTP ' + response.status);
    const rows = await response.json();
    check(Array.isArray(rows) && rows.length === calls.length, rows?.error?.message ?? 'RPC batch response count mismatch');
    const byId = new Map(rows.map(row => [row.id, row]));
    return json.map(({ id, method }) => {
      const row = byId.get(id);
      check(row && !row.error && 'result' in row, method + ': ' + (row?.error?.message ?? 'RPC result missing'));
      return row.result;
    });
  };
}

function authenticateBlock(block, validators = VALIDATORS) {
  const evidence = commitEvidence(block, { headerSelection: true });
  check(evidence.blockHash === block.hash, 'Checkpoint header hash does not match');
  const allowed = new Set(validators.map(getAddress));
  check(allowed.size === 4, 'Unexpected legacy validator roster size');
  const hash = keccak256(evidence.header);
  const signers = evidence.seals.map(signature => recoverAddress(hash, signature));
  check(new Set(signers).size === signers.length && signers.length >= 3 &&
    signers.every(signer => allowed.has(signer)), 'Checkpoint lacks the expected QBFT supermajority');
  return { block, validators: [...allowed], signers, signedHeader: evidence.header };
}

async function checkpoint(rpc, peer, knownHeight) {
  const identity = [['eth_chainId', []], ['eth_getBlockByNumber', ['0x0', false]], ['eth_blockNumber', []]];
  const [[chain, genesis, head], [peerChain, peerGenesis, peerHead]] = await Promise.all([rpc(identity), peer(identity)]);
  check(BigInt(chain) === CHAIN_ID && peerChain === chain && genesis?.hash === GENESIS_HASH &&
    peerGenesis?.hash === GENESIS_HASH, 'RPC sources do not match the original KasturiChain');
  const common = Math.min(Number(BigInt(head)), Number(BigInt(peerHead)));
  const height = knownHeight ?? common;
  check(Number.isSafeInteger(height) && height > 160000 && height <= common, 'Checkpoint is beyond the common head');
  const tag = toQuantity(height);
  const get = ['eth_getBlockByNumber', [tag, false]];
  const [[block], [replica, validators]] = await Promise.all([rpc([get]), peer([
    get, ['qbft_getValidatorsByBlockNumber', [toQuantity(height - 1)]],
  ])]);
  check(block?.number === tag && replica?.hash === block.hash && replica?.stateRoot === block.stateRoot &&
    replica?.receiptsRoot === block.receiptsRoot, 'RPC sources disagree on the checkpoint');
  const expected = new Set(VALIDATORS);
  check(validators.length === expected.size && new Set(validators.map(getAddress)).size === expected.size &&
    validators.every(validator => expected.has(getAddress(validator))), 'Roster changed from the trusted legacy validator set');
  const evidence = authenticateBlock(block);
  return { chainId: CHAIN_ID.toString(), genesisHash: GENESIS_HASH, height, ...evidence };
}

module.exports = { check, rpcAt, checkpoint, authenticateBlock };
