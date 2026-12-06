'use strict';

const { writeFileSync, existsSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { getAddress, NonceManager } = require('ethers');
const { VALIDATORS, YEAR_BLOCKS, MIN_LEAD, protectedProviderFor, identity, requireMainnet, requireUnactivatedMainnet, connectSigner, deploy,
  checkRuntime, stringify } = require('./chain.cjs');
const { readTrust, verifySignedBytes } = require('./hybrid-signatures.cjs');
const { CorpusDisk } = require('./corpus-data.cjs');

async function main() {
  const { values } = parseArgs({ options: {
    rpc: { type: 'string' }, fork: { type: 'string' }, governor: { type: 'string' },
    corpus: { type: 'string' }, out: { type: 'string' }, trust: { type: 'string' }, broadcast: { type: 'boolean', default: false },
  } });
  if (!values.broadcast || ['rpc', 'fork', 'governor', 'corpus', 'out'].some(key => !values[key])) {
    throw new Error('usage: npm run upgrade:deploy -- --broadcast --rpc URL --fork HEIGHT --governor ADDRESS --corpus DIR --out FILE');
  }
  if (existsSync(values.out)) throw new Error('output already exists');
  const fork = Number(values.fork);
  const rpc = protectedProviderFor(values.rpc);
  const info = await identity(rpc);
  requireMainnet(info);
  requireUnactivatedMainnet(info);
  if (!Number.isSafeInteger(fork) || fork < info.height + MIN_LEAD) throw new Error('insufficient lead time');
  const trust = readTrust(values.trust || process.env.RTA_HYBRID_TRUST);
  const context = { scope: 'corpus', chainId: info.chainId, genesisHash: info.genesis.hash };
  const disk = new CorpusDisk(values.corpus, (file, bytes) => verifySignedBytes(file, bytes, trust, context));
  const corpus = disk.metadata();
  disk.close();
  const governor = getAddress(values.governor);
  const key = await connectSigner(rpc);
  const signer = new NonceManager(key);
  const overrides = { type: 0, gasPrice: 0 };
  const records = {};
  for (const [property, name, args] of [
    ['registry', 'AksharaCorpusRegistry', [key.address, fork]],
    ['validators', 'KasturiValidatorContract', [VALIDATORS, fork]],
    ['engine', 'NilaRtaMiningEngine', () => [records.registry.address, fork, YEAR_BLOCKS]],
  ]) {
    const { instance, receipt } = await deploy(name, signer, typeof args === 'function' ? args() : args, overrides);
    records[property] = { instance, address: await instance.getAddress(), tx: receipt.hash, block: receipt.blockNumber };
    console.log(property, records[property].address, receipt.hash);
    await checkRuntime(name, instance, rpc);
  }
  const registry = records.registry.instance;
  await (await registry.schedule(0, corpus.root, corpus.chunks, corpus.manifestHash, overrides)).wait();
  if (governor !== key.address) await (await registry.transferOwnership(governor, overrides)).wait();
  const manifest = { chainId: info.chainId, genesisHash: info.genesis.hash, forkBlock: fork, deployer: key.address, governor, corpus };
  for (const [key, item] of Object.entries(records)) {
    manifest[key] = item.address;
    manifest[key + 'Deployment'] = { transaction: item.tx, block: item.block };
  }
  writeFileSync(values.out, stringify(manifest), { flag: 'wx' });
  console.log('Validator operators must post bonds. A different governor must call acceptOwnership().');
  rpc.destroy();
}

main().catch(error => { console.error(error.shortMessage || error.message); process.exitCode = 1; });
