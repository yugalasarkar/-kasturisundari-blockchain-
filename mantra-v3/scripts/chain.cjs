'use strict';

const { readFileSync, readdirSync } = require('node:fs');
const { resolve } = require('node:path');
const { Agent } = require('node:https');
const { Contract, ContractFactory, FetchRequest, JsonRpcProvider, Wallet, getAddress, keccak256, isHexString, ZeroHash, ZeroAddress } = require('ethers');

const ROOT = resolve(__dirname, '..');
const BESU_IMAGE = 'hyperledger/besu@sha256:4fd2ba40f0d65917bcb3abd9af60673946f66dee2ecb1b87f7cdfa6a30fe458d';
const PATCHED_IMAGE = 'kasturi-besu:26.11.1-rta-claim1';
const GENESIS_HASH = '0x1a6c9aeaf0ed49a61609d6fb0f5cc9f1128f254d7415c4848a82c6e77e746985';
const CHAIN_ID = 108108n;
const LIVE_GENESIS = resolve(ROOT, 'config/mainnet.genesis.original.json');
const LIVE_RTA = Object.freeze(require('../config/mainnet.rta-v3.json'));
const VALIDATORS = [
  '0x359c10a0fbf18960e2e7ee18c535462ff9d79788',
  '0x46554230937ca469d8f768e56c01ab49a3877c37',
  '0x5ee0a4e7fe9f3b75cda53cef8e69516fa5cd3a2f',
  '0xa4569a4dcd06dcae1afcd347c09b9846002a4b1d',
].map(getAddress);
const YEAR_BLOCKS = 7_884_000;
const EPOCH_BLOCKS = 108;
const YEARS = 500n;
const CAP = 20_000_000n * 10n ** 18n;
const DEAD_ADDRESS = '0x000000000000000000000000000000000000dEaD';
const MIN_LEAD = 1800;

function json(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function providerFor(url, pollingInterval = 1000) {
  return new JsonRpcProvider(url, undefined, { cacheTimeout: -1, pollingInterval });
}

// Operators using the public edge negotiate only the hybrid TLS 1.3 group.
function protectedProviderFor(url, pollingInterval = 1000) {
  const parsed = new URL(url);
  if (parsed.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(parsed.hostname)) {
    return providerFor(parsed.href, pollingInterval);
  }
  if (parsed.protocol !== 'https:') throw new Error('use hybrid HTTPS or a trusted loopback tunnel');
  const request = new FetchRequest(parsed.href);
  request.timeout = 20_000;
  const agent = new Agent({
    keepAlive: true, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3',
    ecdhCurve: 'X25519MLKEM768', rejectUnauthorized: true,
  });
  request.getUrlFunc = FetchRequest.createGetUrlFunc({ agent });
  return providerFor(request, pollingInterval);
}

function artifact(name) {
  return json(resolve(ROOT, 'artifacts/contracts', name + '.sol', name + '.json'));
}

function contract(name, address, runner) {
  return new Contract(getAddress(address), artifact(name).abi, runner);
}

async function deploy(name, signer, args, overrides = {}) {
  const output = artifact(name);
  const factory = new ContractFactory(output.abi, output.bytecode, signer);
  const instance = await factory.deploy(...args, overrides);
  const receipt = await instance.deploymentTransaction().wait();
  if (receipt.status !== 1) throw new Error('deployment failed: ' + name);
  return { instance, receipt };
}

async function checkRuntime(name, instance, provider) {
  const output = artifact(name);
  const files = readdirSync(resolve(ROOT, 'artifacts/build-info'));
  const compiled = files.map(file => json(resolve(ROOT, 'artifacts/build-info', file)))
    .map(info => info.output.contracts[output.sourceName]?.[name]?.evm.deployedBytecode)
    .find(bytecode => bytecode && '0x' + bytecode.object === output.deployedBytecode);
  if (!compiled) throw new Error('missing build information for ' + name);
  const address = await instance.getAddress();
  const runtime = await provider.getCode(address);
  const actual = Buffer.from(runtime.slice(2), 'hex');
  const expected = Buffer.from(output.deployedBytecode.slice(2), 'hex');
  if (actual.length !== expected.length) throw new Error('runtime length mismatch for ' + name);
  for (const locations of Object.values(compiled.immutableReferences ?? {})) {
    for (const { start, length } of locations) actual.fill(0, start, start + length);
  }
  if (!actual.equals(expected)) throw new Error('runtime bytecode mismatch for ' + name);
  return keccak256(runtime);
}

async function checkMiningEngine(instance, provider, info) {
  const address = await instance.getAddress();
  if (info.chainId === CHAIN_ID && address.toLowerCase() === LIVE_RTA.engine) {
    const hash = keccak256(await provider.getCode(address));
    if (hash !== LIVE_RTA.engineCodeHash) throw new Error('active mainnet mining engine hash mismatch');
    return hash;
  }
  return checkRuntime('NilaRtaMiningEngine', instance, provider);
}

function requireUnactivatedMainnet(info) {
  if (info.height >= LIVE_RTA.forkBlock) {
    throw new Error('Proof of Ṛta is already active. A history-preserving engine migration is required for further upgrades.');
  }
}

async function checkDeployment(name, instance, provider, record, args, fork) {
  const [transaction, receipt] = await Promise.all([
    provider.getTransaction(record.transaction), provider.getTransactionReceipt(record.transaction),
  ]);
  if (!transaction || !receipt || receipt.status !== 1 || receipt.blockNumber !== record.block ||
      receipt.blockNumber >= fork || transaction.to !== null || !receipt.contractAddress ||
      getAddress(receipt.contractAddress) !== await instance.getAddress()) {
    throw new Error('invalid deployment receipt for ' + name);
  }
  const output = artifact(name);
  const factory = new ContractFactory(output.abi, output.bytecode);
  const expected = await factory.getDeployTransaction(...args);
  if (transaction.data !== expected.data || transaction.value !== 0n) throw new Error('constructor mismatch for ' + name);
  return checkRuntime(name, instance, provider);
}

async function connectSigner(provider, overrides = {}) {
  const file = overrides.file || process.env.RTA_KEYSTORE;
  const passwordFile = overrides.passwordFile || process.env.RTA_KEYSTORE_PASSWORD_FILE;
  if (!file || !passwordFile) throw new Error('set RTA_KEYSTORE and RTA_KEYSTORE_PASSWORD_FILE');
  if (file === passwordFile) throw new Error('keystore and password file must be different');
  const wallet = await Wallet.fromEncryptedJson(readFileSync(file, 'utf8'), readFileSync(passwordFile, 'utf8').replace(/\r?\n$/, ''));
  return wallet.connect(provider);
}

async function identity(provider) {
  const [chainId, genesis, height, client] = await Promise.all([
    provider.send('eth_chainId', []),
    provider.send('eth_getBlockByNumber', ['0x0', false]),
    provider.send('eth_blockNumber', []),
    provider.send('web3_clientVersion', []),
  ]);
  return { chainId: BigInt(chainId), genesis, height: Number(BigInt(height)), client };
}

function requireMainnet(info) {
  if (info.chainId !== CHAIN_ID || info.genesis?.hash?.toLowerCase() !== GENESIS_HASH ||
      !info.client.startsWith('besu/v26.11.1/')) throw new Error('RPC does not match KasturiChain Besu 26.11.1');
}

function sameValidators(actual, expected = VALIDATORS) {
  const sort = list => [...list].map(getAddress).sort();
  return JSON.stringify(sort(actual)) === JSON.stringify(sort(expected));
}

function rates(forkBlock, yearBlocks) {
  if (!Number.isSafeInteger(forkBlock) || forkBlock <= 0 || !Number.isSafeInteger(yearBlocks) ||
      yearBlocks < EPOCH_BLOCKS || yearBlocks % EPOCH_BLOCKS !== 0 || yearBlocks > YEAR_BLOCKS) {
    throw new Error('invalid schedule parameters');
  }
  const year = BigInt(yearBlocks);
  const denominator = year * YEARS * (YEARS + 1n) / 2n;
  const step = CAP / denominator;
  const remainder = CAP % denominator;
  const list = [];
  for (let i = 0n; i < YEARS - 1n; i += 1n) {
    list.push({ block: forkBlock + Number(i * year), wei: (YEARS - i) * step });
  }
  const last = forkBlock + Number((YEARS - 1n) * year);
  const base = step + remainder / year;
  const extra = Number(remainder % year);
  if (extra !== 0) list.push({ block: last, wei: base + 1n });
  list.push({ block: last + extra, wei: base });
  list.push({ block: forkBlock + Number(YEARS * year), wei: 0n });
  if (!list.every(x => Number.isSafeInteger(x.block))) throw new Error('schedule exceeds safe block height');
  return list;
}

function transitionGenesis(original, forkBlock, engine, validators, engineCodeHash) {
  const upgraded = structuredClone(original);
  if (original.config.transitions || original.config.qbft.validatorselectionmode ||
      original.config.qbft.validatorcontractaddress || original.config.qbft.miningbeneficiary ||
      BigInt(original.config.qbft.blockreward ?? '0') !== 0n) {
    throw new Error('unexpected original QBFT configuration');
  }
  if (!Number.isSafeInteger(forkBlock) || forkBlock <= 0 || !isHexString(engineCodeHash, 32) || engineCodeHash === ZeroHash ||
      getAddress(engine) === ZeroAddress || getAddress(validators) === ZeroAddress) {
    throw new Error('invalid claim issuance transition');
  }
  upgraded.config.transitions = {
    qbft: [{
      block: forkBlock,
      blockreward: '0x0',
      validatorselectionmode: 'contract',
      validatorcontractaddress: getAddress(validators).toLowerCase(),
      rtaissuanceengine: getAddress(engine).toLowerCase(),
      rtaissuancecodehash: engineCodeHash.toLowerCase(),
    }],
  };
  return upgraded;
}

function stringify(value) {
  return JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item.toString() : item, 2) + '\n';
}

module.exports = {
  ROOT, BESU_IMAGE, PATCHED_IMAGE, DEAD_ADDRESS, CAP, GENESIS_HASH, CHAIN_ID, LIVE_GENESIS, LIVE_RTA, VALIDATORS, YEAR_BLOCKS, EPOCH_BLOCKS, YEARS, MIN_LEAD,
  json, stringify, providerFor, protectedProviderFor, artifact, contract, deploy, checkRuntime, checkMiningEngine, checkDeployment, connectSigner, identity, requireMainnet, requireUnactivatedMainnet,
  sameValidators, rates, transitionGenesis,
};
