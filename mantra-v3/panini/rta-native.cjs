'use strict';

const { isHexString } = require('ethers');
const { ACCOUNT, HASH, MAX_LOCKED, MAX_VALUE, checked, exactKeys, requireRule, uint } = require('./format.cjs');
const { EPOCH_BLOCKS, emissionSchedule, miningWindow, nativeChallenge, verifyWork } = require('../migration/rta.cjs');
const { YEAR_BLOCKS } = require('../scripts/chain.cjs');
const { ayanaFromSaura } = require('./vr-time.cjs');

function rtaSeasonFromAnchor(ledger) {
  if (ledger.version !== '5') return null;
  const anchor = ledger.latestVrAnchor?.();
  if (!anchor?.seal) return null;
  const s = anchor.seal;
  return {
    vrYear: s.vrYear,
    solarMasa: s.solarMasa,
    ritu: s.ritu,
    ayana: ayanaFromSaura(s.solarMasa),
    tithi: s.tithi,
    nakshatra: s.nakshatra,
    sealSha256: s.sealSha256,
  };
}

const UINT64 = (1n << 64n) - 1n;
const MAX_CORPORA = 64;
const MAX_EPOCHS = 4096;
const RTA_KEYS = [
  'forkBlock', 'yearBlocks', 'endBlock', 'maxMined', 'bondWei',
  'mintRequested', 'mintFulfilled', 'minedPaid', 'postedBonds', 'successfulEpochs',
  'governor', 'anchor', 'corpora', 'miners', 'epochs',
];

function hex32(value, code) {
  requireRule(typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value), code);
  return value;
}

function validateCorpus(corpus) {
  exactKeys(corpus, ['startEpoch', 'root', 'chunks', 'depth', 'manifestHash']);
  const startEpoch = uint(corpus.startEpoch, UINT64);
  const chunks = uint(corpus.chunks, 1n << 24n);
  const depth = Number(uint(corpus.depth, 24n));
  requireRule(chunks >= 8n && (chunks & (chunks - 1n)) === 0n && chunks === (1n << BigInt(depth)), 'RTA_CORPUS');
  hex32(corpus.root, 'RTA_CORPUS');
  hex32(corpus.manifestHash, 'RTA_CORPUS');
  return { startEpoch: startEpoch.toString(), root: corpus.root, chunks: chunks.toString(), depth: String(depth), manifestHash: corpus.manifestHash };
}

function corpusAt(corpora, epoch) {
  requireRule(Array.isArray(corpora) && corpora.length > 0, 'RTA_NO_CORPUS');
  let selected = null;
  for (const item of corpora) {
    if (BigInt(item.startEpoch) <= BigInt(epoch)) selected = item;
  }
  requireRule(selected !== null, 'RTA_NO_CORPUS');
  return selected;
}

function validateRtaOperation(op) {
  if (op.kind === 'rta-bond' || op.kind === 'rta-unbond') {
    exactKeys(op, ['kind']);
    return;
  }
  if (op.kind === 'rta-claim') {
    exactKeys(op, ['kind', 'epoch']);
    uint(op.epoch, UINT64);
    return;
  }
  if (op.kind === 'rta-corpus') {
    exactKeys(op, ['kind', 'startEpoch', 'root', 'chunks', 'depth', 'manifestHash']);
    validateCorpus({
      startEpoch: op.startEpoch, root: op.root, chunks: op.chunks, depth: op.depth, manifestHash: op.manifestHash,
    });
    return;
  }
  if (op.kind === 'rta-submit') {
    exactKeys(op, ['kind', 'epoch', 'work']);
    uint(op.epoch, UINT64);
    requireRule(op.work && typeof op.work === 'object' && !Array.isArray(op.work), 'RTA_WORK');
    exactKeys(op.work, ['nonce', 'result', 'samples']);
    uint(op.work.nonce, UINT64);
    requireRule(isHexString(op.work.result, 32), 'RTA_WORK');
    requireRule(Array.isArray(op.work.samples) && op.work.samples.length === 4, 'RTA_WORK');
    for (const sample of op.work.samples) {
      exactKeys(sample, ['chunk', 'siblings']);
      requireRule(isHexString(sample.chunk, 1024) && Array.isArray(sample.siblings) && sample.siblings.length <= 24 &&
        sample.siblings.every(s => isHexString(s, 32)), 'RTA_WORK');
    }
    return;
  }
  requireRule(false, 'OPERATION');
}

function restoreRtaState(raw) {
  if (raw === null) return null;
  exactKeys(raw, RTA_KEYS);
  uint(raw.forkBlock, UINT64);
  uint(raw.yearBlocks, BigInt(YEAR_BLOCKS));
  uint(raw.endBlock, UINT64);
  const maxMined = uint(raw.maxMined, MAX_LOCKED);
  uint(raw.bondWei, MAX_LOCKED);
  const mintRequested = uint(raw.mintRequested, maxMined);
  const mintFulfilled = uint(raw.mintFulfilled, mintRequested);
  const minedPaid = uint(raw.minedPaid, mintFulfilled);
  const postedBonds = uint(raw.postedBonds, MAX_LOCKED);
  uint(raw.successfulEpochs, UINT64);
  requireRule(raw.governor === null || (typeof raw.governor === 'string' && ACCOUNT.test(raw.governor)), 'RTA_GOVERNOR');
  exactKeys(raw.anchor, ['epoch', 'start', 'nextStart', 'target']);
  uint(raw.anchor.epoch, UINT64);
  uint(raw.anchor.start, UINT64);
  uint(raw.anchor.nextStart, UINT64);
  uint(raw.anchor.target, MAX_VALUE);
  requireRule(Array.isArray(raw.corpora) && raw.corpora.length > 0 && raw.corpora.length <= MAX_CORPORA, 'RTA_CORPUS');
  const corpora = raw.corpora.map(validateCorpus);

  const miners = new Map();
  let bondSum = 0n;
  requireRule(Array.isArray(raw.miners), 'RTA_MINERS');
  for (const entry of raw.miners) {
    requireRule(Array.isArray(entry) && entry.length === 2 && ACCOUNT.test(entry[0]) && !miners.has(entry[0]), 'RTA_MINERS');
    exactKeys(entry[1], ['bond', 'lockUntil', 'frozen']);
    const bond = uint(entry[1].bond, MAX_LOCKED);
    uint(entry[1].lockUntil, UINT64);
    requireRule(typeof entry[1].frozen === 'boolean', 'RTA_MINERS');
    bondSum += bond;
    miners.set(entry[0], { bond: bond.toString(), lockUntil: entry[1].lockUntil, frozen: entry[1].frozen });
  }
  requireRule(bondSum === postedBonds, 'RTA_BOND_SUM');

  const epochs = new Map();
  requireRule(Array.isArray(raw.epochs) && raw.epochs.length <= MAX_EPOCHS, 'RTA_EPOCHS');
  for (const entry of raw.epochs) {
    requireRule(Array.isArray(entry) && entry.length === 2 && !epochs.has(entry[0]), 'RTA_EPOCHS');
    uint(entry[0], UINT64);
    const ep = entry[1];
    exactKeys(ep, ['start', 'activeEnd', 'nextStart', 'target', 'parentHash', 'participants', 'claimed', 'settled', 'rewardEach']);
    uint(ep.start, UINT64);
    uint(ep.activeEnd, UINT64);
    uint(ep.nextStart, UINT64);
    uint(ep.target, MAX_VALUE);
    hex32(ep.parentHash, 'RTA_EPOCHS');
    requireRule(Array.isArray(ep.participants) && ep.participants.every(a => ACCOUNT.test(a)), 'RTA_EPOCHS');
    requireRule(Array.isArray(ep.claimed) && ep.claimed.every(a => ACCOUNT.test(a)), 'RTA_EPOCHS');
    requireRule(typeof ep.settled === 'boolean', 'RTA_EPOCHS');
    uint(ep.rewardEach, MAX_LOCKED);
    epochs.set(entry[0], {
      start: ep.start, activeEnd: ep.activeEnd, nextStart: ep.nextStart, target: ep.target,
      parentHash: ep.parentHash, participants: [...ep.participants], claimed: [...ep.claimed],
      settled: ep.settled, rewardEach: ep.rewardEach,
    });
  }

  return {
    forkBlock: raw.forkBlock, yearBlocks: raw.yearBlocks, endBlock: raw.endBlock,
    maxMined: raw.maxMined, bondWei: raw.bondWei,
    mintRequested: raw.mintRequested, mintFulfilled: raw.mintFulfilled, minedPaid: raw.minedPaid,
    postedBonds: raw.postedBonds, successfulEpochs: raw.successfulEpochs,
    governor: raw.governor,
    anchor: { ...raw.anchor },
    corpora,
    miners,
    epochs,
  };
}

function serializeRtaState(rta) {
  if (!rta) return null;
  const sortKey = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    forkBlock: rta.forkBlock,
    yearBlocks: rta.yearBlocks,
    endBlock: rta.endBlock,
    maxMined: rta.maxMined,
    bondWei: rta.bondWei,
    mintRequested: rta.mintRequested,
    mintFulfilled: rta.mintFulfilled,
    minedPaid: rta.minedPaid,
    postedBonds: rta.postedBonds,
    successfulEpochs: rta.successfulEpochs,
    governor: rta.governor,
    anchor: { ...rta.anchor },
    corpora: rta.corpora.map(c => ({ ...c })),
    miners: Array.from(rta.miners.entries()).sort(sortKey).map(([k, v]) => [k, { ...v }]),
    epochs: Array.from(rta.epochs.entries()).sort(([a], [b]) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0))
      .map(([k, v]) => [k, { ...v, participants: [...v.participants], claimed: [...v.claimed] }]),
  };
}

function applyRtaOperation(ledger, sender, op, height, parentHash) {
  const rta = ledger.rta;
  requireRule(rta !== null, 'RTA_NOT_ACTIVE');
  const h = BigInt(height);

  if (op.kind === 'rta-bond') {
    const bondWei = BigInt(rta.bondWei);
    const current = rta.miners.get(sender);
    requireRule(!current || BigInt(current.bond) === 0n, 'RTA_ALREADY_BONDED');
    requireRule(ledger.balance(sender) >= bondWei, 'FUNDS');
    const nextBal = ledger.balance(sender) - bondWei;
    if (nextBal === 0n) ledger.balances.delete(sender);
    else ledger.balances.set(sender, nextBal);
    rta.miners.set(sender, { bond: bondWei.toString(), lockUntil: '0', frozen: false });
    rta.postedBonds = (BigInt(rta.postedBonds) + bondWei).toString();
    return { rtaBond: bondWei.toString() };
  }

  if (op.kind === 'rta-unbond') {
    const current = rta.miners.get(sender);
    requireRule(current && BigInt(current.bond) > 0n && !current.frozen, 'RTA_NO_BOND');
    requireRule(h >= BigInt(current.lockUntil), 'RTA_BOND_LOCKED');
    const bondWei = BigInt(current.bond);
    rta.miners.delete(sender);
    rta.postedBonds = (BigInt(rta.postedBonds) - bondWei).toString();
    ledger.balances.set(sender, checked(ledger.balance(sender) + bondWei, MAX_LOCKED));
    return { rtaUnbond: bondWei.toString() };
  }

  if (op.kind === 'rta-corpus') {
    requireRule(rta.governor && sender === rta.governor, 'RTA_GOVERNOR_ONLY');
    const next = validateCorpus({
      startEpoch: op.startEpoch, root: op.root, chunks: op.chunks, depth: op.depth, manifestHash: op.manifestHash,
    });
    const last = rta.corpora[rta.corpora.length - 1];
    requireRule(BigInt(next.startEpoch) > BigInt(last.startEpoch), 'RTA_CORPUS_ORDER');
    requireRule(rta.corpora.length < MAX_CORPORA, 'RTA_CORPUS_LIMIT');
    rta.corpora.push(next);
    return { rtaCorpus: next.root, startEpoch: next.startEpoch };
  }

  if (op.kind === 'rta-submit') {
    const miner = rta.miners.get(sender);
    requireRule(miner && BigInt(miner.bond) >= BigInt(rta.bondWei) && !miner.frozen, 'RTA_UNBONDED');
    const win = miningWindow(rta, h);
    requireRule(win.activeNow && win.epoch.toString() === op.epoch, 'RTA_WINDOW_CLOSED');
    const epKey = win.epoch.toString();
    let ep = rta.epochs.get(epKey);
    if (!ep) {
      requireRule(isHexString(parentHash, 32), 'RTA_PARENT_HASH');
      ep = {
        start: win.start.toString(),
        activeEnd: win.activeEnd.toString(),
        nextStart: win.nextStart.toString(),
        target: win.target.toString(),
        parentHash: parentHash.toLowerCase(),
        participants: [],
        claimed: [],
        settled: false,
        rewardEach: '0',
      };
    }
    requireRule(!ep.participants.includes(sender), 'RTA_DUPLICATE_PROOF');
    const prevKey = (win.epoch > 0n ? win.epoch - 1n : 0n).toString();
    const prevParticipants = rta.epochs.get(prevKey)?.participants.length ?? 0;
    const corpus = corpusAt(rta.corpora, win.epoch);
    const task = nativeChallenge(ledger.network, sender, ep.parentHash, {
      epoch: win.epoch, activeNow: true, target: BigInt(ep.target),
    }, corpus, prevParticipants);
    const valid = verifyWork(task, op.work);
    requireRule(valid, 'RTA_INVALID_PROOF');
    ep.participants.push(sender);
    rta.epochs.set(epKey, ep);
    const nextLock = BigInt(ep.activeEnd) > BigInt(miner.lockUntil) ? ep.activeEnd : miner.lockUntil;
    rta.miners.set(sender, { ...miner, lockUntil: nextLock });
    const season = rtaSeasonFromAnchor(ledger);
    return season
      ? { rtaEpoch: epKey, participants: String(ep.participants.length), vrSeason: season }
      : { rtaEpoch: epKey, participants: String(ep.participants.length) };
  }

  if (op.kind === 'rta-claim') {
    const ep = rta.epochs.get(op.epoch);
    requireRule(ep && ep.participants.includes(sender), 'RTA_NO_CLAIM');
    requireRule(!ep.claimed.includes(sender), 'RTA_ALREADY_CLAIMED');
    requireRule(h >= BigInt(ep.activeEnd), 'RTA_EPOCH_OPEN');

    if (!ep.settled) {
      const schedule = emissionSchedule(rta.forkBlock, rta.yearBlocks);
      const gross = schedule(BigInt(ep.activeEnd)) - schedule(BigInt(ep.start));
      const remaining = BigInt(rta.maxMined) - BigInt(rta.mintRequested);
      const capped = gross > remaining ? remaining : gross;
      const count = BigInt(ep.participants.length);
      const each = count > 0n ? capped / count : 0n;
      const totalIssued = each * count;

      ep.rewardEach = each.toString();
      ep.settled = true;
      if (totalIssued > 0n) {
        rta.mintRequested = (BigInt(rta.mintRequested) + totalIssued).toString();
        rta.mintFulfilled = (BigInt(rta.mintFulfilled) + totalIssued).toString();
        rta.successfulEpochs = (BigInt(rta.successfulEpochs) + 1n).toString();
        const nextAnchorWin = miningWindow(rta, BigInt(ep.nextStart));
        rta.anchor = {
          epoch: nextAnchorWin.epoch.toString(),
          start: nextAnchorWin.start.toString(),
          nextStart: nextAnchorWin.nextStart.toString(),
          target: nextAnchorWin.target.toString(),
        };
      }
      rta.epochs.set(op.epoch, ep);
    }

    const payout = BigInt(ep.rewardEach);
    ep.claimed.push(sender);
    rta.epochs.set(op.epoch, ep);
    if (payout > 0n) {
      ledger.locked = checked(ledger.locked + payout, MAX_LOCKED);
      rta.minedPaid = (BigInt(rta.minedPaid) + payout).toString();
      ledger.balances.set(sender, checked(ledger.balance(sender) + payout, MAX_LOCKED));
    }
    const season = rtaSeasonFromAnchor(ledger);
    return season
      ? { rtaClaimed: payout.toString(), rtaEpoch: op.epoch, vrSeason: season }
      : { rtaClaimed: payout.toString(), rtaEpoch: op.epoch };
  }

  requireRule(false, 'OPERATION');
}

module.exports = {
  validateRtaOperation,
  restoreRtaState,
  serializeRtaState,
  applyRtaOperation,
  rtaSeasonFromAnchor,
  corpusAt,
  EPOCH_BLOCKS,
};
