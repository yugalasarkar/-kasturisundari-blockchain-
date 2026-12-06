'use strict';

const { parseArgs } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { AbiCoder, formatEther, getAddress, keccak256, parseEther, toQuantity } = require('ethers');
const { CHAIN_ID, protectedProviderFor, connectSigner, identity, requireMainnet, contract, checkRuntime, checkMiningEngine } = require('./chain.cjs');
const { readTrust, verifySignedBytes } = require('./hybrid-signatures.cjs');
const { CorpusDisk, sequential } = require('./corpus-data.cjs');

const CODER = AbiCoder.defaultAbiCoder();

function solveNonce(seed, result, target) {
  let nonce = 0n;
  while (true) {
    const digest = BigInt(keccak256(CODER.encode(['bytes32', 'bytes32', 'uint64'], [seed, result, nonce])));
    if (digest <= target) return nonce;
    nonce += 1n;
  }
}

class Miner {
  constructor(engine, registry, signer, provider, options) {
    this.engine = engine;
    this.registry = registry;
    this.signer = signer;
    this.provider = provider;
    this.options = options;
    this.recipient = getAddress(options.recipient || signer.address);
    this.proofs = new Set();
    this.corpus = new Map();
    this.overrides = { type: 0, gasPrice: options.gasPrice ?? 0n };
  }

  async send(method, args, expectedEvent) {
    const tx = await method(...args, this.overrides);
    console.log('submitted', tx.hash);
    // Block further signing if the provider cannot determine this transaction's status.
    let receipt;
    while (!receipt) {
      try { receipt = await this.provider.getTransactionReceipt(tx.hash); }
      catch (error) { console.error('receipt lookup:', error.shortMessage || error.message); }
      if (!receipt) await delay(3000, undefined, { signal: this.options.signal });
    }
    if (receipt.status !== 1) throw new Error('transaction reverted: ' + tx.hash);
    if (expectedEvent && !receipt.logs.some(log => log.address.toLowerCase() === tx.to.toLowerCase() &&
        log.topics[0] === this.engine.interface.getEvent(expectedEvent).topicHash)) {
      throw new Error('expected event missing: ' + expectedEvent + ' in ' + tx.hash);
    }
    console.log('confirmed', receipt.blockNumber, tx.hash, 'gas=' + receipt.gasUsed, 'feeNILA=' + formatEther(receipt.fee));
  }

  diskFor(corpus) {
    if (!this.corpus.has(corpus.manifestHash)) for (const directory of this.options.corpus) {
      const disk = new CorpusDisk(directory, this.options.authenticate);
      const key = disk.metadata().manifestHash;
      if (this.corpus.has(key)) disk.close();
      else this.corpus.set(key, disk);
      if (key === corpus.manifestHash) break;
    }
    const disk = this.corpus.get(corpus.manifestHash);
    if (!disk || disk.info.root !== corpus.root || BigInt(disk.info.chunks) !== corpus.chunks) {
      throw new Error('no local copy of active corpus ' + corpus.manifestHash);
    }
    return disk;
  }

  async mine(height, epoch, limit) {
    const position = await this.engine.bonds(this.signer.address);
    if (position.amount === 0n || position.unlockBlock !== 0n || epoch < position.eligibleEpoch) return;
    if (limit - height < 4n || await this.engine.weights(epoch, this.signer.address) !== 0n) return;
    const [work, corpus] = await Promise.all([this.engine.challenge(epoch, this.signer.address), this.registry.corpusAt(epoch)]);
    const disk = this.diskFor(corpus);
    const samples = Array.from(work.indices, index => disk.sample(Number(index)));
    const result = sequential(work.seed, Number(work.rounds));
    const nonce = solveNonce(work.seed, result, work.target);
    const args = [epoch, result, nonce, samples];
    if (!(await this.engine.verify(epoch, this.signer.address, result, nonce, samples)) ||
        !(await this.engine.submit.staticCall(...args, this.overrides))) throw new Error('refusing to sign an invalid proof');
    const current = BigInt(await this.provider.send('eth_blockNumber', []));
    if (limit - current < 3n) return;
    await this.send(this.engine.submit, args, 'ProofAccepted');
    this.proofs.add(epoch);
  }

  async tick() {
    const height = BigInt(await this.provider.send('eth_blockNumber', []));
    const [fork, end] = await Promise.all([this.engine.forkBlock(), this.engine.endBlock()]);
    if (height < fork) return;
    const win = await this.engine.currentWindow();
    const rewardEpoch = win.epoch;
    const snapshot = { blockTag: toQuantity(height) };
    const [requested, fulfilled] = await Promise.all([
      this.engine.mintRequested(snapshot), this.engine.mintFulfilled(snapshot),
    ]);
    if (requested !== fulfilled) throw new Error('consensus has not fulfilled all recorded NILA claims');
    // Index the full claim horizon from chain state, including proofs submitted before a daemon restart.
    const earliest = rewardEpoch > 9n ? rewardEpoch - 9n : 0n;
    if (!this.initializedClaims) {
      for (let epoch = earliest; epoch <= rewardEpoch; ++epoch) {
        if (await this.engine.weights(epoch, this.signer.address) > 0n) this.proofs.add(epoch);
      }
      this.initializedClaims = true;
    }
    for (const epoch of this.proofs) {
      if (await this.engine.claimDeadline(epoch) <= height) {
        this.proofs.delete(epoch);
        continue;
      }
      if (height >= await this.engine.epochEnd(epoch) && await this.engine.weights(epoch, this.signer.address) > 0n) {
        await this.send(this.engine.claim, [epoch], 'RewardRequested');
        this.proofs.delete(epoch);
      }
    }
    const credit = await this.engine.rewardCredits(this.signer.address);
    if (credit.amount > 0n && await this.engine.mintFulfilled() >= credit.checkpoint) {
      await this.send(this.engine.withdrawRewards, [this.recipient], 'RewardWithdrawn');
    }
    const refreshed = BigInt(await this.provider.send('eth_blockNumber', []));
    if (refreshed < end) {
      const freshWin = await this.engine.currentWindow();
      if (freshWin.activeNow) await this.mine(refreshed, freshWin.epoch, freshWin.activeEnd);
    }
  }

  close() {
    for (const disk of this.corpus.values()) disk.close();
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    rpc: { type: 'string' }, engine: { type: 'string' }, corpus: { type: 'string', multiple: true, default: [] },
    recipient: { type: 'string' }, trust: { type: 'string' }, bond: { type: 'string' },
    once: { type: 'boolean' }, 'lab-genesis': { type: 'string' }, 'gas-price-wei': { type: 'string' },
  } });
  if (!values.rpc || !values.engine || (values.corpus.length === 0 && !values.bond)) {
    throw new Error('usage: npm run miner -- --rpc URL --engine ADDRESS --corpus DIR [--bond NILA | --once]');
  }
  const provider = protectedProviderFor(values.rpc);
  let miner;
  const exit = new AbortController();
  const stop = () => exit.abort();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try {
    const info = await identity(provider);
    if (!values['lab-genesis']) requireMainnet(info);
    else if (info.chainId === CHAIN_ID || info.genesis.hash !== values['lab-genesis'] || !/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(values.rpc)) {
      throw new Error('lab signer requires a matching non-production genesis on loopback');
    }
    const engine = contract('NilaRtaMiningEngine', values.engine, provider);
    await checkMiningEngine(engine, provider, info);
    const registry = contract('AksharaCorpusRegistry', await engine.registry(), provider);
    await checkRuntime('AksharaCorpusRegistry', registry, provider);
    const signer = await connectSigner(provider);
    const price = values['gas-price-wei'];
    if (price !== undefined && !/^\d+$/.test(price)) throw new Error('gas price must be an unsigned decimal wei amount');
    const gasPrice = BigInt(price ?? await provider.send('eth_gasPrice', []));
    const context = { scope: 'corpus', chainId: info.chainId, genesisHash: info.genesis.hash };
    const trust = values.bond ? null : readTrust(values.trust || process.env.RTA_HYBRID_TRUST);
    const authenticate = trust && ((file, bytes) => verifySignedBytes(file, bytes, trust, context));
    miner = new Miner(engine.connect(signer), registry, signer, provider,
      { ...values, gasPrice, authenticate, signal: exit.signal });
    if (values.bond) {
      const value = parseEther(values.bond);
      await miner.send(overrides => miner.engine.bond({ ...overrides, value }), [], 'Bonded');
      return;
    }
    for (let wait = 0; !exit.signal.aborted;) {
      try {
        await miner.tick();
        wait = 4000;
      } catch (error) {
        if (exit.signal.aborted) break;
        if (values.once) throw error;
        console.error(error.shortMessage || error.message);
        wait = Math.min(Math.max(wait, 4000) * 2, 60000);
      }
      if (values.once) break;
      await delay(wait, undefined, { signal: exit.signal }).catch(error => {
        if (error.name !== 'AbortError') throw error;
      });
    }
  } finally {
    miner?.close();
    provider.destroy();
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
  }
}

if (require.main === module) main().catch(error => { console.error(error.shortMessage || error.message); process.exitCode = 1; });
module.exports = { Miner, solveNonce };
