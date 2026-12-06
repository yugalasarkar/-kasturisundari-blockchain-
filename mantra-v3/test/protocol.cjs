'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const fc = require('fast-check');
const { ethers, network } = require('hardhat');
const { DEAD_ADDRESS, CAP, YEAR_BLOCKS, EPOCH_BLOCKS, rates, transitionGenesis, LIVE_GENESIS, json } = require('../scripts/chain.cjs');
const { buildCorpus, CorpusDisk, sequential } = require('../scripts/corpus-data.cjs');
const ether = ethers.parseEther;

let corpus;
let disk;
let directory;

async function mineTo(target) {
  const latest = await ethers.provider.getBlockNumber();
  if (latest < target) await network.provider.send('hardhat_mine', [ethers.toQuantity(target - latest)]);
}

async function putBalance(address, value) {
  await network.provider.send('hardhat_setBalance', [address, ethers.toQuantity(value)]);
}

async function expectError(promise, name) {
  await assert.rejects(promise, error => error.message.includes(name));
}

async function fixture() {
  await network.provider.send('hardhat_reset');
  const [deployer, alice, bob, carol, dan, eve, payout] = await ethers.getSigners();
  const fork = 20;
  const registry = await ethers.deployContract('AksharaCorpusRegistry', [deployer.address, fork]);
  await registry.schedule(0, corpus.root, corpus.chunks, corpus.manifestHash);
  const engine = await ethers.deployContract('NilaRtaMiningEngine', [await registry.getAddress(), fork, YEAR_BLOCKS]);
  const address = await engine.getAddress();
  return { deployer, alice, bob, carol, dan, eve, payout, fork, registry, engine, address };
}

const CODER = ethers.AbiCoder.defaultAbiCoder();

function solveNonce(seed, result, target) {
  let nonce = 0n;
  while (true) {
    const digest = BigInt(ethers.keccak256(CODER.encode(['bytes32', 'bytes32', 'uint64'], [seed, result, nonce])));
    if (digest <= target) return nonce;
    nonce += 1n;
  }
}

async function proof(engine, signer, epoch) {
  const work = await engine.challenge(epoch, signer.address);
  assert.equal(new Set(work.indices).size, 4);
  const result = sequential(work.seed, Number(work.rounds));
  const nonce = solveNonce(work.seed, result, work.target);
  return [epoch, result, nonce, Array.from(work.indices, index => disk.sample(Number(index)))];
}

// Only the isolated unit test emulates the post-block credit. lab/run.cjs exercises the Besu hook.
async function fulfillInUnitTest(engine, address) {
  const total = await engine.mintRequested();
  const credit = total - await engine.mintFulfilled();
  await putBalance(address, await ethers.provider.getBalance(address) + credit);
  await network.provider.send('hardhat_setStorageAt', [address, await engine.MINT_FULFILLED_SLOT(), ethers.toBeHex(total, 32)]);
}

before(function () {
  directory = mkdtempSync(join(tmpdir(), 'rta-test-'));
  const source = join(directory, 'corpus.txt');
  writeFileSync(source, Array.from({ length: 450 }, (_, i) => 'KasturiChain proof test document, line ' + i + '\n').join(''));
  const corpusDir = join(directory, 'disk');
  corpus = buildCorpus(source, corpusDir);
  disk = new CorpusDisk(corpusDir);
});

after(function () {
  disk?.close();
  rmSync(directory, { recursive: true, force: true });
});

describe('NILA native emission and Proof of Ṛta', function () {
  it('lets an idle epoch close with zero issuance and the original balances', async function () {
    const { engine, address, alice, fork } = await fixture();
    await engine.connect(alice).bond({ value: ether('100') });
    const initialDead = await ethers.provider.getBalance(DEAD_ADDRESS);
    await mineTo(fork + 108);
    await expectError(engine.connect(alice).claim(0), 'ClaimUnavailable');
    assert.equal(await ethers.provider.getBalance(DEAD_ADDRESS), initialDead);
    assert.equal(await ethers.provider.getBalance(address), ether('100'));
    assert.equal(await engine.mintRequested(), 0n);
    assert.equal(await engine.mintFulfilled(), 0n);
    assert.equal(await engine.minedPaid(), 0n);
  });

  it('rejects forged proofs and replay, and freezes the malicious bond without destroying it', async function () {
    const { engine, address, alice, bob, payout, fork } = await fixture();
    await engine.connect(alice).bond({ value: ether('100') });
    await engine.connect(bob).bond({ value: ether('100') });
    await mineTo(fork);
    const original = await proof(engine, alice, 0);
    const [epoch, result, nonce, samples] = original;
    const forged = samples.map((sample, i) => i === 0 ? { ...sample, chunk: '0x' + 'ab'.repeat(1024) } : sample);
    assert(await engine.verify(epoch, alice.address, result, nonce, samples));
    assert.equal(await engine.verify(epoch, alice.address, result, nonce, forged), false);
    assert.equal(await engine.verify(epoch, alice.address, ethers.ZeroHash, nonce, samples), false);
    const dead = await ethers.provider.getBalance(DEAD_ADDRESS);
    assert.equal(await engine.connect(alice).submit.staticCall(epoch, result, nonce, forged), false);
    await engine.connect(alice).submit(epoch, result, nonce, forged);
    const { amount, unlockBlock } = await engine.bonds(alice.address);
    assert.equal(amount, ether('100'));
    assert(unlockBlock > BigInt(fork + 108));
    assert.equal(await ethers.provider.getBalance(DEAD_ADDRESS), dead);
    assert.equal(await engine.postedBonds(), ether('200'));
    assert.equal(await ethers.provider.getBalance(address), ether('200'));
    await expectError(engine.connect(alice).withdrawBond(payout.address), 'BondUnavailable');
    await expectError(engine.connect(alice).submit(...original), 'BondUnavailable');
    await engine.connect(bob).submit(...await proof(engine, bob, 0));
    await expectError(engine.connect(bob).submit(...await proof(engine, bob, 0)), 'AlreadySubmitted');
    await mineTo(fork + 108);
    await expectError(engine.connect(bob).verify(0, bob.address, result, nonce, samples), 'WrongEpoch');
    await expectError(engine.connect(alice).submit(...original), 'WrongEpoch');
    assert.equal(await engine.difficulty(1), 2176n);
    await mineTo(Number(unlockBlock));
    const before = await ethers.provider.getBalance(payout.address);
    await engine.connect(alice).withdrawBond(payout.address);
    assert.equal(await ethers.provider.getBalance(payout.address) - before, ether('100'));
  });

  it('requests only the proved capped share and leaves unclaimed issuance and rounding dust unminted', async function () {
    const { engine, address, alice, bob, payout, fork } = await fixture();
    await putBalance(bob.address, ether('50001'));
    await engine.connect(alice).bond({ value: ether('100') });
    await engine.connect(bob).bond({ value: ether('40000') });
    await mineTo(fork);
    await engine.connect(alice).submit(...await proof(engine, alice, 0));
    await engine.connect(bob).submit(...await proof(engine, bob, 0));
    await expectError(engine.connect(alice).claim(0), 'ClaimUnavailable');
    await mineTo(fork + 108);
    const dead = await ethers.provider.getBalance(DEAD_ADDRESS);
    await engine.connect(alice).claim(0);
    const paid = await engine.budget(0) / 11n;
    assert.equal(await engine.mintRequested(), paid);
    assert.equal(await engine.mintFulfilled(), 0n);
    assert.equal(await engine.minedPaid(), 0n);
    await expectError(engine.connect(alice).withdrawRewards(payout.address), 'RewardNotFunded');
    await fulfillInUnitTest(engine, address);
    const before = await ethers.provider.getBalance(payout.address);
    await engine.connect(alice).withdrawRewards(payout.address);
    assert.equal(await ethers.provider.getBalance(payout.address) - before, paid);
    assert.equal(await engine.minedPaid(), paid);
    await expectError(engine.connect(alice).claim(0), 'ClaimUnavailable');
    await expectError(engine.connect(alice).withdrawRewards(payout.address), 'RewardNotFunded');
    await mineTo(Number(await engine.claimDeadline(0)));
    await expectError(engine.connect(bob).claim(0), 'ClaimUnavailable');
    assert.equal(await ethers.provider.getBalance(DEAD_ADDRESS), dead);
    assert.equal(await engine.mintRequested(), paid);
    assert.equal(await engine.mintFulfilled(), paid);
    assert.equal(await ethers.provider.getBalance(address), await engine.postedBonds());
  });

  it('prevents a withdrawal before the claim checkpoint even if spare balance exists', async function () {
    const { engine, address, alice, payout, fork } = await fixture();
    const bond = ether('100');
    await engine.connect(alice).bond({ value: bond });
    await mineTo(fork);
    await engine.connect(alice).submit(...await proof(engine, alice, 0));
    await mineTo(fork + 108);
    await engine.connect(alice).claim(0);
    await putBalance(address, bond + await engine.mintRequested());
    await expectError(engine.connect(alice).withdrawRewards(payout.address), 'RewardNotFunded');
    await engine.connect(alice).requestExit();
    const { unlockBlock } = await engine.bonds(alice.address);
    await expectError(engine.connect(alice).withdrawBond(payout.address), 'BondUnavailable');
    await mineTo(Number(unlockBlock));
    const before = await ethers.provider.getBalance(payout.address);
    await engine.connect(alice).withdrawBond(payout.address);
    assert.equal(await ethers.provider.getBalance(payout.address) - before, bond);
  });

  it('keeps an older confirmed credit withdrawable while another claim awaits issuance', async function () {
    const { engine, address, alice, bob, payout, fork } = await fixture();
    await engine.connect(alice).bond({ value: ether('100') });
    await engine.connect(bob).bond({ value: ether('100') });
    await mineTo(fork);
    await engine.connect(alice).submit(...await proof(engine, alice, 0));
    await engine.connect(bob).submit(...await proof(engine, bob, 0));
    await mineTo(fork + 108);
    const portion = await engine.budget(0) / 2n;
    await engine.connect(alice).claim(0);
    await fulfillInUnitTest(engine, address);
    await engine.connect(bob).claim(0);
    assert.equal(await engine.mintRequested(), 2n * portion);
    assert.equal(await engine.mintFulfilled(), portion);
    const previous = await ethers.provider.getBalance(payout.address);
    await engine.connect(alice).withdrawRewards(payout.address);
    await expectError(engine.connect(bob).withdrawRewards(payout.address), 'RewardNotFunded');
    await fulfillInUnitTest(engine, address);
    await engine.connect(bob).withdrawRewards(payout.address);
    assert.equal(await ethers.provider.getBalance(payout.address) - previous, 2n * portion);
    assert.equal(await engine.minedPaid(), 2n * portion);
    assert.equal(await ethers.provider.getBalance(address), ether('200'));
  });

  it('sums the exact 20M wei schedule and preserves every genesis field', async function () {
    const { engine, fork, address, alice } = await fixture();
    const schedule = rates(fork, YEAR_BLOCKS);
    let sum = 0n;
    for (const [i, row] of schedule.entries()) {
      if (i + 1 === schedule.length) break;
      const next = schedule[i + 1];
      assert(next.wei < row.wei);
      sum += BigInt(next.block - row.block) * row.wei;
      assert.equal(await engine.emissionBefore(next.block), sum);
    }
    assert.equal(sum, CAP);
    assert(schedule[0].wei * BigInt(YEAR_BLOCKS) <= ether('108000'));
    assert.equal(await engine.emissionBefore(schedule.at(-1).block + 1_000_000), CAP);
    const genesis = json(LIVE_GENESIS);
    const allocation = Object.values(genesis.alloc).reduce((sum, account) => sum + BigInt(account.balance), 0n);
    assert(allocation + sum <= ether('21000000'));
    const updated = transitionGenesis(genesis, fork, address, alice.address, ethers.keccak256(await ethers.provider.getCode(address)));
    assert.equal(updated.config.transitions.qbft[0].validatorselectionmode, 'contract');
    assert.equal(updated.config.transitions.qbft.length, 1);
    assert.equal(updated.config.transitions.qbft[0].blockreward, '0x0');
    assert.equal(updated.config.transitions.qbft[0].rtaissuanceengine, address.toLowerCase());
    assert.equal(updated.config.transitions.qbft[0].miningbeneficiary, undefined);
    delete updated.config.transitions;
    assert.deepEqual(updated, genesis);
  });

  it('fuzzes Solidity weights and prefix issuance against an independent piecewise reference', async function () {
    const { engine, fork } = await fixture();
    const schedule = rates(fork, YEAR_BLOCKS);
    const integrate = height => schedule.slice(0, -1).reduce((sum, row, i) =>
      sum + BigInt(Math.max(0, Math.min(height, schedule[i + 1].block) - row.block)) * row.wei, 0n);
    await fc.assert(fc.asyncProperty(
      fc.bigInt({ min: 0n, max: ether('1000000') }),
      fc.integer({ min: fork, max: schedule.at(-1).block + 100_000 }),
      async (stake, height) => {
        const weight = await engine.weightFor(stake);
        const capped = stake < ether('10000') ? stake : ether('10000');
        assert(weight * weight <= capped && (weight + 1n) ** 2n > capped);
        assert.equal(await engine.emissionBefore(height), integrate(height));
        const epoch = Math.floor((height - fork) / EPOCH_BLOCKS);
        const start = fork + epoch * EPOCH_BLOCKS;
        const wei = await engine.budget(epoch);
        assert.equal(wei, integrate(start + EPOCH_BLOCKS) - integrate(start));
      }), { numRuns: 100, seed: 108108 });
  });

  it('queues immutable corpus checkpoints, and only the owner may schedule them', async function () {
    const { registry, alice } = await fixture();
    const newRoot = ethers.keccak256(ethers.toUtf8Bytes('root 2'));
    await expectError(registry.connect(alice).schedule(4, newRoot, 16, corpus.manifestHash), 'OwnableUnauthorizedAccount');
    await expectError(registry.schedule(1, newRoot, 16, corpus.manifestHash), 'BadActivation');
    await expectError(registry.schedule(4, newRoot, 15, corpus.manifestHash), 'BadCorpus');
    await registry.schedule(4, newRoot, 16, corpus.manifestHash);
    assert.equal((await registry.corpusAt(3)).root, corpus.root);
    assert.equal((await registry.corpusAt(4)).root, newRoot);
    await expectError(registry.schedule(4, corpus.root, 16, corpus.manifestHash), 'BadActivation');
  });

  it('escalates wait duration by +75 blocks (+5 min) and tightens PoW target every 50 successful mining epochs over 500 years', async function () {
    await network.provider.send('hardhat_reset');
    const [deployer, alice, bad] = await ethers.getSigners();
    const fork = 30;
    const registry = await ethers.deployContract('AksharaCorpusRegistry', [deployer.address, fork]);
    await registry.schedule(0, corpus.root, corpus.chunks, corpus.manifestHash);
    const engine = await ethers.deployContract('NilaRtaMiningEngine', [await registry.getAddress(), fork, YEAR_BLOCKS]);
    assert.equal(await engine.stepBlocksForTier(0), 108n);
    assert.equal(await engine.stepBlocksForTier(1), 183n);
    assert.equal(await engine.stepBlocksForTier(4), 408n);
    assert((await engine.targetForTier(1)) < (await engine.targetForTier(0)));

    await engine.connect(alice).bond({ value: ether('100') });
    await engine.connect(bad).bond({ value: ether('100') });
    await mineTo(fork);

    // Reject a bad nonce when powHash > target.
    const [bEp, bRes, bNonce, bSamples] = await proof(engine, bad, 0);
    let badNonce = bNonce + 1n;
    const wBad = await engine.challenge(0, bad.address);
    while (BigInt(ethers.keccak256(CODER.encode(['bytes32', 'bytes32', 'uint64'], [wBad.seed, bRes, badNonce]))) <= wBad.target) {
      badNonce += 1n;
    }
    assert.equal(await engine.verify(bEp, bad.address, bRes, badNonce, bSamples), false);

    // Run 49 successful mining epochs (epochs 0..48): tier stays 0 and step remains 108 blocks.
    for (let ep = 0; ep < 49; ++ep) {
      await mineTo(fork + ep * 108);
      await engine.connect(alice).submit(...await proof(engine, alice, ep));
    }
    let win = await engine.currentWindow();
    assert.equal(await engine.successfulEpochs(), 49n);
    assert.equal(win.tier, 0n);

    // Epoch 49 (the 50th successful epoch) triggers GoldenEscalation: step jumps +75 blocks (183 total) & target tightens.
    await mineTo(fork + 49 * 108);
    await engine.connect(alice).submit(...await proof(engine, alice, 49));
    assert.equal(await engine.successfulEpochs(), 50n);
    win = await engine.currentWindow();
    assert.equal(win.tier, 1n);
    const epoch49Start = fork + 49 * 108;
    assert.equal(win.nextStart, BigInt(epoch49Start + 183));
    assert.equal(await engine.budget(49), await engine.emissionBefore(epoch49Start + 183) - await engine.emissionBefore(epoch49Start));

    // During cooldown [epoch49Start + 108, epoch49Start + 182], mining window is inactive.
    await mineTo(epoch49Start + 150);
    win = await engine.currentWindow();
    assert.equal(win.activeNow, false);
    await expectError(engine.challenge(win.epoch, alice.address), 'WrongEpoch');

    // At epoch49Start + 183, epoch 50 opens with tighter PoW target and valid blockhash seed.
    await mineTo(epoch49Start + 183);
    win = await engine.currentWindow();
    assert.equal(win.epoch, 50n);
    assert.equal(win.activeNow, true);
    assert.equal(win.target, await engine.targetForTier(1));
    await engine.connect(alice).submit(...await proof(engine, alice, 50));
    assert.equal(await engine.successfulEpochs(), 51n);
  });
});

describe('QBFT validator and founder vault', function () {
  const fields = { RotationVote: [
    { name: 'version', type: 'uint64' }, { name: 'ballot', type: 'uint64' },
    { name: 'outgoing', type: 'address' }, { name: 'incoming', type: 'address' },
  ] };

  it('admits a bonded candidate through continuous readiness and signed supermajority; suspends voting for provable double votes', async function () {
    const { alice, bob, carol, dan, eve, payout, fork } = await fixture();
    const keys = [alice, bob, carol, dan].sort((a, b) => a.address.toLowerCase().localeCompare(b.address.toLowerCase()));
    const roster = keys.map(key => key.address);
    const validators = await ethers.deployContract('KasturiValidatorContract', [roster, fork]);
    assert.deepEqual([...await validators.getValidators()], roster);
    assert.equal(await validators.readyForFork(), false);
    for (const key of [...keys, eve]) await validators.connect(key).bond({ value: ether('1000') });
    assert(await validators.readyForFork());
    assert.equal(await validators.eligible(eve.address), false);
    await mineTo(107);
    await validators.connect(eve).heartbeat();
    await mineTo(215);
    await validators.connect(eve).heartbeat();
    assert(await validators.eligible(eve.address));
    const domain = {
      name: 'KasturiValidatorContract', version: '1',
      chainId: (await ethers.provider.getNetwork()).chainId, verifyingContract: await validators.getAddress(),
    };
    const vote = { version: 1, ballot: await validators.currentBallot(), outgoing: keys[3].address, incoming: eve.address };
    const signatures = await Promise.all(keys.slice(0, 3).map(key => key.signTypedData(domain, fields, vote)));
    assert.equal(await validators.voteDigest(vote), ethers.TypedDataEncoder.hash(domain, fields, vote));
    await expectError(validators.queueRotation(vote, [signatures[0], signatures[0], signatures[2]]), 'InvalidSignatures');
    await validators.queueRotation(vote, signatures);
    await expectError(validators.activateRotation(), 'TooEarly');
    const alternative = { ...vote, incoming: payout.address };
    const conflicting = await keys[3].signTypedData(domain, fields, alternative);
    const original = await keys[3].signTypedData(domain, fields, vote);
    const dead = await ethers.provider.getBalance(DEAD_ADDRESS);
    await validators.penalizeEquivocation(vote, original, alternative, conflicting);
    await expectError(validators.penalizeEquivocation(vote, original, alternative, conflicting), 'InvalidEvidence');
    assert.equal(await ethers.provider.getBalance(DEAD_ADDRESS), dead);
    assert.equal((await validators.positions(keys[3].address)).bond, ether('1000'));
    assert(await validators.votingSuspendedUntil(keys[3].address) > BigInt(await ethers.provider.getBlockNumber()));
    assert.equal(await validators.active(keys[3].address), true);
    await mineTo(323);
    await validators.connect(eve).heartbeat();
    await mineTo(431);
    await validators.connect(eve).heartbeat();
    await mineTo(Number((await validators.rotation()).executeAfter));
    await validators.activateRotation();
    assert.deepEqual([...await validators.getValidators()], [...roster.slice(0, 3), eve.address]);
    assert.equal(await validators.rosterVersion(), 2n);
  });

  it('suspends a validator without consuming its bond for two native QBFT seals on the same recent chain height and round', async function () {
    const { alice, bob, carol, dan, fork } = await fixture();
    const testKey = ethers.Wallet.createRandom();
    const roster = [testKey.address, bob.address, carol.address, dan.address];
    const contract = await ethers.deployContract('KasturiValidatorContract', [roster, fork]);
    await alice.sendTransaction({ to: testKey.address, value: ether('1001') });
    await contract.connect(testKey.connect(ethers.provider)).bond({ value: ether('1000') });
    await mineTo(fork + 1);
    const height = fork + 1;
    const parent = (await ethers.provider.getBlock(height - 1)).hash;
    function header(parentHash, round, state) {
      const data = ethers.encodeRlp(['0x' + '00'.repeat(32), [], [], round, []]);
      const zero = ethers.ZeroHash;
      return ethers.encodeRlp([
        parentHash, zero, ethers.ZeroAddress, state, zero, zero, '0x' + '00'.repeat(256), '0x01',
        ethers.toBeHex(height), '0x1c9c3800', '0x', '0x01', data, zero, '0x' + '00'.repeat(8), '0x',
      ]);
    }
    function seal(preimage) {
      const signature = testKey.signingKey.sign(ethers.keccak256(preimage));
      return ethers.concat([signature.r, signature.s, ethers.toBeHex(signature.yParity)]);
    }
    const first = header(parent, '0x', ethers.ZeroHash);
    const second = header(parent, '0x', ethers.keccak256('0x0102'));
    const otherRound = header(parent, '0x01', ethers.keccak256('0x0102'));
    const otherChain = header(ethers.ZeroHash, '0x', ethers.keccak256('0x0102'));
    await expectError(contract.penalizeNativeCommit(1, first, seal(first), otherRound, seal(otherRound)), 'InvalidEvidence');
    await expectError(contract.penalizeNativeCommit(1, first, seal(first), otherChain, seal(otherChain)), 'InvalidEvidence');
    const dead = await ethers.provider.getBalance(DEAD_ADDRESS);
    await contract.penalizeNativeCommit(1, first, seal(first), second, seal(second));
    assert.equal(await ethers.provider.getBalance(DEAD_ADDRESS), dead);
    assert.equal((await contract.positions(testKey.address)).bond, ether('1000'));
    assert(await contract.votingSuspendedUntil(testKey.address) > BigInt(await ethers.provider.getBlockNumber()));
    assert(await contract.active(testKey.address));
    await expectError(contract.penalizeNativeCommit(1, first, seal(first), second, seal(second)), 'InvalidEvidence');
  });

  it('releases only vested founder funds after the cliff, including the last wei', async function () {
    await network.provider.send('hardhat_reset');
    const [founder, beneficiary] = await ethers.getSigners();
    const start = (await ethers.provider.getBlock('latest')).timestamp + 60;
    const cliff = start + 25;
    const end = start + 100;
    const allocation = ether('1') + 1n;
    const vault = await ethers.deployContract('FounderTimelockVault', [beneficiary.address, start, cliff, end], { value: allocation });
    const before = await ethers.provider.getBalance(beneficiary.address);
    await expectError(vault.release(), 'NothingReleasable');
    await network.provider.send('evm_setNextBlockTimestamp', [cliff]);
    await vault.release();
    assert.equal(await ethers.provider.getBalance(beneficiary.address) - before, allocation / 4n);
    await network.provider.send('evm_setNextBlockTimestamp', [end]);
    await vault.release();
    assert.equal(await ethers.provider.getBalance(beneficiary.address) - before, allocation);
    assert.equal(await vault.released(), allocation);
  });
});
