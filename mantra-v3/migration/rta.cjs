'use strict';

const { AbiCoder, getBytes, isHexString, keccak256, toUtf8Bytes } = require('ethers');
const { ACCOUNT, HASH, MAX_VALUE, uint } = require('../panini/format.cjs');
const { CAP, YEAR_BLOCKS, rates } = require('../scripts/chain.cjs');
const { CHUNK_BYTES, hex, leaf, parent, sequential } = require('../scripts/corpus-data.cjs');
const { check } = require('./legacy.cjs');

const EPOCH_BLOCKS = 108n;
const MIN_TARGET = MAX_VALUE >> 42n;
const UINT64 = (1n << 64n) - 1n;
const ABI = AbiCoder.defaultAbiCoder();
const min = (a, b) => a < b ? a : b;

function targetForTier(tier) {
  let result = MAX_VALUE >> 12n;
  for (let i = 0n; i < min(tier, 256n) && result > MIN_TARGET; i++) result = result * 9n / 10n;
  return result < MIN_TARGET ? MIN_TARGET : result;
}

function miningWindow(state, at) {
  const height = uint(String(at), UINT64);
  const start = uint(state.anchor.start, UINT64);
  const next = uint(state.anchor.nextStart, UINT64);
  const anchorEpoch = uint(state.anchor.epoch, UINT64);
  const endHeight = uint(state.endBlock, UINT64);
  check(height >= start && next > start && amountFrom(state, 'forkBlock') <= start, 'Mining clock precedes the anchor');
  const tier = amountFrom(state, 'successfulEpochs') / 50n;
  const step = min(EPOCH_BLOCKS + tier * 75n, 151_200n);
  const offset = height >= next ? (height - next) / step : null;
  const epoch = offset === null ? anchorEpoch : anchorEpoch + 1n + offset;
  const windowStart = offset === null ? start : next + offset * step;
  const activeEnd = min(windowStart + EPOCH_BLOCKS, endHeight);
  return { epoch, start: windowStart, activeEnd, nextStart: offset === null ? next : windowStart + step,
    tier, target: offset === null ? uint(state.anchor.target) : targetForTier(tier), activeNow: height < activeEnd };
}

const amountFrom = (state, key) => uint(state[key]);

function emissionSchedule(fork, year) {
  const from = Number(uint(String(fork), UINT64));
  const yearBlocks = Number(uint(String(year), BigInt(YEAR_BLOCKS)));
  const schedule = rates(from, yearBlocks);
  let cumulative = 0n;
  const points = schedule.map((item, i) => {
    if (i) cumulative += BigInt(item.block - schedule[i - 1].block) * schedule[i - 1].wei;
    return { height: BigInt(item.block), rate: item.wei, cumulative };
  });
  check(cumulative === CAP, 'Emission schedule does not reconcile to the cap');
  return height => {
    if (height < points[0].height) return 0n;
    let low = 0, high = points.length;
    while (high - low > 1) {
      const middle = (low + high) >>> 1;
      if (points[middle].height <= height) low = middle;
      else high = middle;
    }
    const point = points[low];
    return point.cumulative + (height - point.height) * point.rate;
  };
}

function sampleIndices(seed, count) {
  const chunks = uint(String(count), 1n << 24n);
  check(chunks >= 8n && (chunks & (chunks - 1n)) === 0n, 'Invalid corpus size');
  const mask = chunks - 1n;
  const start = BigInt(keccak256(ABI.encode(['bytes32','uint256'], [seed, 0]))) & mask;
  const stride = (BigInt(keccak256(ABI.encode(['bytes32','uint256'], [seed, 1]))) & mask) | 1n;
  return Array.from({ length: 4 }, (_, i) => Number((start + BigInt(i) * stride) & mask));
}

function nativeChallenge(network, miner, parentHash, window, corpus, previousParticipants) {
  check(HASH.test(network) && ACCOUNT.test(miner) && isHexString(parentHash, 32) && window.activeNow, 'Invalid native mining context');
  const rounds = min(8_192n, 2_048n + 128n * uint(String(previousParticipants), UINT64));
  const root = corpus.root;
  const seed = keccak256(ABI.encode(['bytes32','bytes32','string','uint256','bytes32','bytes32','uint256','uint256'], [
    keccak256(toUtf8Bytes('KasturiChain Mantra Proof of Rta v1')), '0x' + network, miner, window.epoch, parentHash, root, rounds, window.target,
  ]));
  return { seed, rounds, root, target: window.target, chunks: corpus.chunks, depth: corpus.depth };
}

function verifyWork(task, work) {
  const nonce = uint(String(work.nonce), UINT64);
  const rounds = Number(uint(String(task.rounds), 8_192n));
  const depth = Number(uint(String(task.depth), 24n));
  const count = uint(String(task.chunks), 1n << 24n);
  check(rounds >= 2_048 && rounds % 128 === 0 && count === 1n << BigInt(depth) && isHexString(task.seed, 32) &&
    isHexString(task.root, 32), 'Invalid mining challenge');
  if (!Array.isArray(work.samples) || work.samples.length !== 4 || !isHexString(work.result, 32)) return false;
  const result = work.result.toLowerCase();
  const indices = sampleIndices(task.seed, count);
  const proofOk = work.samples.every(({ chunk, siblings }, i) => {
    if (!isHexString(chunk, CHUNK_BYTES) || !Array.isArray(siblings) || siblings.length !== depth ||
      siblings.some(sibling => !isHexString(sibling, 32))) return false;
    let index = indices[i];
    let hash = leaf(index, getBytes(chunk));
    for (const sibling of siblings) {
      const bytes = Buffer.from(getBytes(sibling));
      hash = index & 1 ? parent(bytes, hash) : parent(hash, bytes);
      index >>>= 1;
    }
    return hex(hash) === task.root.toLowerCase();
  });
  return proofOk && BigInt(keccak256(ABI.encode(['bytes32','bytes32','uint64'], [task.seed, result, nonce]))) <= uint(String(task.target)) &&
    sequential(task.seed, rounds) === result;
}

module.exports = { EPOCH_BLOCKS, emissionSchedule, miningWindow, nativeChallenge, sampleIndices, verifyWork };
