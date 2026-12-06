'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { ethers, network } = require('hardhat');
const { solveNonce } = require('./miner.cjs');
const { CorpusDisk, sequential } = require('./corpus-data.cjs');

async function mineTo(height) {
  const current = await ethers.provider.getBlockNumber();
  if (height > current) await network.provider.send('hardhat_mine', [ethers.toQuantity(height - current)]);
}

async function submit(engine, disk, miner, epoch) {
  const work = await engine.challenge(epoch, miner.address);
  const samples = Array.from(work.indices, index => disk.sample(Number(index)));
  const result = sequential(work.seed, Number(work.rounds));
  const args = [epoch, result, solveNonce(work.seed, result, work.target), samples];
  const pending = await engine.connect(miner).submit(...args);
  const receipt = await pending.wait();
  assert.equal(receipt.status, 1);
  assert(await engine.weights(epoch, miner.address));
  const bytes = ethers.getBytes(pending.data);
  const calldataGas = Array.from(bytes).reduce((sum, value) => sum + (value === 0 ? 4 : 16), 0);
  return {
    rounds: Number(work.rounds), merkleDepth: Number(work.depth), calldataBytes: bytes.length,
    gasUsed: Number(receipt.gasUsed), gasLessStandardIntrinsic: Number(receipt.gasUsed) - calldataGas - 21_000,
  };
}

async function main() {
  assert.equal(network.name, 'hardhat', 'gas benchmarks run on the in-process network');
  const directory = process.env.RTA_GAS_CORPUS;
  if (!directory) throw new Error('set RTA_GAS_CORPUS to a prepared corpus directory');
  const disk = new CorpusDisk(resolve(directory));
  try {
    const [deployer] = await ethers.getSigners();
    const fork = 150;
    const corpus = disk.metadata();
    const registry = await ethers.deployContract('AksharaCorpusRegistry', [deployer.address, fork]);
    await (await registry.schedule(0, corpus.root, corpus.chunks, corpus.manifestHash)).wait();
    const reference = process.env.RTA_GAS_REFERENCE_BUILD;
    let engineFactory;
    if (reference) {
      const { output } = JSON.parse(readFileSync(reference));
      const previous = output.contracts['contracts/NilaRtaMiningEngine.sol'].NilaRtaMiningEngine;
      engineFactory = new ethers.ContractFactory(previous.abi, '0x' + previous.evm.bytecode.object, deployer);
    } else {
      engineFactory = await ethers.getContractFactory('NilaRtaMiningEngine');
    }
    const engine = await engineFactory.deploy(await registry.getAddress(), fork, 7_884_000);
    const miners = [];
    for (let i = 0; i < 49; ++i) {
      const miner = new ethers.Wallet(ethers.id('ephemeral-rta-gas-benchmark-' + i), ethers.provider);
      await network.provider.send('hardhat_setBalance', [miner.address, ethers.toQuantity(ethers.parseEther('101'))]);
      await (await engine.connect(miner).bond({ value: ethers.parseEther('100') })).wait();
      miners.push(miner);
    }

    await mineTo(fork);
    const rows = [await submit(engine, disk, miners[0], 0)];
    for (let i = 1; i < 48; ++i) await submit(engine, disk, miners[i], 0);
    await mineTo(fork + 108);
    rows.push(await submit(engine, disk, miners[48], 1));
    assert.deepEqual(rows.map(row => row.rounds), [2048, 8192]);
    console.log(JSON.stringify({ corpusRoot: corpus.root, samplesPerProof: 4, rows }, null, 2));
  } finally {
    disk.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
