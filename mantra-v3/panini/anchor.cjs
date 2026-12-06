'use strict';

const { Interface, decodeRlp, getAddress, getBytes, keccak256, recoverAddress, toQuantity } = require('ethers');
const LEDGER_ABI = [
  'event Locked(bytes32 indexed recipient, address indexed legacyOwner, uint256 amount)',
  'event Submitted(bytes envelope)',
  'event Closed()',
  'function totalLocked() view returns (uint256)',
  'function closed() view returns (bool)',
];
const { MAX_LOCKED, canonical, digest, exactKeys, requireRule, uint } = require('./format.cjs');
const { Ledger } = require('./ledger.cjs');
const { commitEvidence } = require('../scripts/qbft-commit.cjs');

const ABI = new Interface(LEDGER_ABI);
const BLOCK_HASH = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const LAB_CHAINS = new Set(['31337', '271828']);
const PAGE_BLOCKS = 128n;
const MAX_REPLAY_BLOCKS = 25_000n;
const UINT64 = (1n << 64n) - 1n;

function q(value) {
  requireRule(typeof value === 'string' && QUANTITY.test(value), 'RPC_QUANTITY');
  return BigInt(value);
}

function blockHash(value) {
  requireRule(typeof value === 'string' && BLOCK_HASH.test(value), 'RPC_BLOCK');
  return value;
}

function normalizedAddress(value) {
  return getAddress(value).toLowerCase();
}

function configShape(config) {
  exactKeys(config, ['version', 'chainId', 'genesisHash', 'baselineHeight', 'baselineHash', 'inbox', 'inboxCodeHash']);
  requireRule(config.version === '1' && LAB_CHAINS.has(config.chainId), 'LAB_CHAIN_ONLY');
  blockHash(config.genesisHash);
  blockHash(config.baselineHash);
  blockHash(config.inboxCodeHash);
  uint(config.baselineHeight, UINT64);
  requireRule(config.inbox === normalizedAddress(config.inbox), 'INBOX_ADDRESS');
  return config;
}

function networkId(config) {
  return digest('KasturiChain/सूत्र/anchor/v1', configShape(config));
}

async function rpcBlock(provider, tag) {
  const block = await provider.send('eth_getBlockByNumber', [tag, false]);
  requireRule(block, 'MISSING_BLOCK', 'RPC must provide the requested finalized block');
  const height = q(block.number);
  if (QUANTITY.test(tag)) requireRule(height === q(tag), 'BLOCK_HEIGHT');
  return { height, hash: blockHash(block.hash), raw: block };
}

async function labIdentity(provider) {
  const chainId = q(await provider.send('eth_chainId', [])).toString();
  requireRule(LAB_CHAINS.has(chainId), 'LAB_CHAIN_ONLY');
  return { chainId, genesis: await rpcBlock(provider, '0x0') };
}

function verifyQbftBlock(block, roster) {
  const proof = commitEvidence(block.raw, { headerSelection: true });
  requireRule(proof.blockHash === block.hash, 'QBFT_HEADER_HASH');
  const announced = proof.validators.map(normalizedAddress).sort();
  requireRule(announced.length === roster.length && announced.every((member, i) => member === roster[i]), 'QBFT_ROSTER');
  const digest = keccak256(proof.header);
  const signers = new Set();
  for (const seal of proof.seals) {
    const signer = normalizedAddress(recoverAddress(digest, seal));
    requireRule(roster.includes(signer) && !signers.has(signer), 'QBFT_SEAL');
    signers.add(signer);
  }
  requireRule(signers.size >= Math.ceil(2 * roster.length / 3), 'QBFT_QUORUM');
}

async function finality(provider, identity) {
  if (identity.chainId === '31337') return { head: await rpcBlock(provider, 'finalized') };
  const [vanity, validators] = decodeRlp(identity.genesis.raw.extraData);
  requireRule(getBytes(vanity).length === 32 && Array.isArray(validators) && validators.length === 4, 'QBFT_GENESIS');
  const roster = validators.map(normalizedAddress).sort();
  requireRule(new Set(roster).size === roster.length, 'QBFT_ROSTER');
  const head = await rpcBlock(provider, 'latest');
  if (head.height > 0n) verifyQbftBlock(head, roster);
  return { head, roster };
}

async function finalizedHeight(provider) {
  const { head } = await finality(provider, await labIdentity(provider));
  return head.height;
}

async function createConfig(provider, baseline, inboxAddress, expectedCodeHash) {
  const { chainId, genesis } = await labIdentity(provider);
  const inbox = normalizedAddress(inboxAddress);
  const code = await provider.send('eth_getCode', [inbox, 'latest']);
  requireRule(code !== '0x' && keccak256(code) === expectedCodeHash, 'INBOX_CODE');
  const checkpoint = await rpcBlock(provider, toQuantity(baseline));
  return configShape({ version: '1', chainId, genesisHash: genesis.hash, baselineHeight: checkpoint.height.toString(),
    baselineHash: checkpoint.hash, inbox, inboxCodeHash: expectedCodeHash });
}

function sortLogs(logs) {
  return logs.sort((a, b) => {
    const block = q(a.blockNumber) - q(b.blockNumber);
    const diff = block || (q(a.logIndex) - q(b.logIndex));
    return diff < 0n ? -1 : diff > 0n ? 1 : 0;
  });
}

async function replay(provider, input, { through } = {}) {
  const config = configShape(input);
  const network = networkId(config);
  const identity = await labIdentity(provider);
  requireRule(identity.chainId === config.chainId && identity.genesis.hash === config.genesisHash, 'ANCHOR_IDENTITY');
  const baseline = await rpcBlock(provider, toQuantity(BigInt(config.baselineHeight)));
  requireRule(baseline.hash === config.baselineHash, 'ANCHOR_HISTORY');
  const { head: finalized, roster } = await finality(provider, identity);
  const head = through === undefined ? finalized : await rpcBlock(provider, toQuantity(through));
  requireRule(head.height <= finalized.height, 'ANCHOR_FINALITY');
  if (roster && head.height !== finalized.height) verifyQbftBlock(head, roster);
  requireRule(head.height >= baseline.height, 'ANCHOR_FINALITY');
  requireRule(head.height - baseline.height <= MAX_REPLAY_BLOCKS, 'ANCHOR_REPLAY_LIMIT');
  const headTag = toQuantity(head.height);
  const code = await provider.send('eth_getCode', [config.inbox, headTag]);
  requireRule(code !== '0x' && keccak256(code) === config.inboxCodeHash, 'INBOX_CODE');

  const ledger = new Ledger(network);
  const receipts = [];
  let previous;
  let currentHeader;
  let closedAt;
  for (let first = baseline.height + 1n; first <= head.height; first += PAGE_BLOCKS) {
    const pageEnd = first + PAGE_BLOCKS - 1n;
    const last = pageEnd > head.height ? head.height : pageEnd;
    const logs = await provider.send('eth_getLogs', [{ address: config.inbox,
      fromBlock: toQuantity(first), toBlock: toQuantity(last) }]);
    requireRule(Array.isArray(logs), 'ANCHOR_LOGS');
    for (const log of sortLogs(logs)) {
      const height = q(log.blockNumber);
      const index = q(log.logIndex);
      requireRule(log.removed !== true && normalizedAddress(log.address) === config.inbox &&
        height >= first && height <= last, 'ANCHOR_LOGS');
      if (previous && height === previous.height) requireRule(index > previous.index, 'DUPLICATE_LOG');
      previous = { height, index };
      if (!currentHeader || currentHeader.height !== height) {
        currentHeader = await rpcBlock(provider, toQuantity(height));
        if (roster) verifyQbftBlock(currentHeader, roster);
      }
      requireRule(currentHeader.hash === blockHash(log.blockHash), 'ANCHOR_DIVERGENCE');
      const event = ABI.parseLog(log);
      requireRule(event && closedAt === undefined, 'ANCHOR_EVENT');
      if (event.name === 'Locked') {
        ledger.lock('निल१' + event.args.recipient.slice(2), event.args.amount.toString());
      } else if (event.name === 'Submitted') {
        const result = ledger.submit(Buffer.from(getBytes(event.args.envelope)), height);
        receipts.push({ height: height.toString(), index: index.toString(), ...result });
      } else {
        closedAt = height;
      }
    }
  }

  const calls = await Promise.all([
    provider.send('eth_call', [{ to: config.inbox, data: ABI.encodeFunctionData('totalLocked') }, headTag]),
    provider.send('eth_getBalance', [config.inbox, headTag]),
    rpcBlock(provider, headTag),
    provider.send('eth_call', [{ to: config.inbox, data: ABI.encodeFunctionData('closed') }, headTag]),
  ]);
  const [locked] = ABI.decodeFunctionResult('totalLocked', calls[0]);
  requireRule(locked === ledger.locked && locked <= MAX_LOCKED && q(calls[1]) >= locked, 'LEGACY_CUSTODY');
  requireRule(calls[2].hash === head.hash, 'ANCHOR_DIVERGENCE');
  const [closed] = ABI.decodeFunctionResult('closed', calls[3]);
  requireRule(closed === (closedAt !== undefined), 'ANCHOR_CLOSE');
  const { state, root } = ledger.commitment();
  const checkpoint = { config, height: head.height.toString(), hash: head.hash, root, closed,
    closedAt: closedAt === undefined ? null : closedAt.toString() };
  return {
    checkpoint,
    checkpointId: digest('KasturiChain/सूत्र/checkpoint/v1', checkpoint),
    state,
    receipts,
  };
}

module.exports = { labIdentity, finalizedHeight, createConfig, configShape, networkId, replay, canonical };
