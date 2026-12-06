'use strict';

const { writeFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { getAddress } = require('ethers');
const { LIVE_GENESIS, VALIDATORS, YEAR_BLOCKS, MIN_LEAD, json, stringify, protectedProviderFor, identity, requireMainnet, requireUnactivatedMainnet,
  contract, checkDeployment, sameValidators, transitionGenesis } = require('./chain.cjs');

async function main() {
  const { values } = parseArgs({ options: {
    rpc: { type: 'string', default: 'https://rpc.yugala.org' },
    'validator-rpc': { type: 'string' },
    manifest: { type: 'string' },
    out: { type: 'string' },
  } });
  if (!values.manifest || !values.out || !values['validator-rpc']) {
    throw new Error('usage: npm run upgrade:prepare -- --manifest out/deployment.json --validator-rpc URL --out out/genesis.json');
  }
  const manifest = json(values.manifest);
  const rpc = protectedProviderFor(values.rpc);
  const node = protectedProviderFor(values['validator-rpc']);
  const [publicInfo, operatorInfo] = await Promise.all([identity(rpc), identity(node)]);
  requireMainnet(publicInfo);
  requireMainnet(operatorInfo);
  requireUnactivatedMainnet(publicInfo);
  requireUnactivatedMainnet(operatorInfo);
  const fork = manifest.forkBlock;
  if (!Number.isSafeInteger(fork) || fork < Math.max(publicInfo.height, operatorInfo.height) + MIN_LEAD) {
    throw new Error('fork must be at least ' + MIN_LEAD + ' blocks ahead');
  }
  const live = await node.send('qbft_getValidatorsByBlockNumber', ['latest']);
  if (!sameValidators(live)) throw new Error('validator roster differs from the required live roster');
  const [engine, validators, registry] = [
    ['NilaRtaMiningEngine', manifest.engine],
    ['KasturiValidatorContract', manifest.validators],
    ['AksharaCorpusRegistry', manifest.registry],
  ].map(([name, address]) => contract(name, address, rpc));
  const [engineCodeHash] = await Promise.all([
    checkDeployment('NilaRtaMiningEngine', engine, node, manifest.engineDeployment, [manifest.registry, fork, YEAR_BLOCKS], fork),
    checkDeployment('KasturiValidatorContract', validators, node, manifest.validatorsDeployment, [VALIDATORS, fork], fork),
    checkDeployment('AksharaCorpusRegistry', registry, node, manifest.registryDeployment, [manifest.deployer, fork], fork),
  ]);
  const [engineFork, validatorFork, corpusFork, annual, engineRegistry, currentRoster, seeded, corpus, owner] = await Promise.all([
    engine.forkBlock(), validators.forkBlock(), registry.forkBlock(), engine.yearBlocks(), engine.registry(),
    validators.getValidators(), validators.readyForFork(), registry.corpusAt(0), registry.owner(),
  ]);
  if ([engineFork, validatorFork, corpusFork].some(height => height !== BigInt(fork)) || annual !== BigInt(YEAR_BLOCKS) ||
      getAddress(engineRegistry) !== getAddress(manifest.registry) || !sameValidators(currentRoster, VALIDATORS) ||
      !seeded || corpus.root !== manifest.corpus.root || corpus.chunks !== BigInt(manifest.corpus.chunks) ||
      corpus.manifestHash !== manifest.corpus.manifestHash || getAddress(owner) !== getAddress(manifest.governor)) {
    throw new Error('deployed parameters, corpus or bonded validator roster failed verification');
  }
  const upgraded = transitionGenesis(json(LIVE_GENESIS), fork, manifest.engine, manifest.validators, engineCodeHash);
  writeFileSync(values.out, stringify(upgraded), { flag: 'wx' });
  console.log('Wrote ' + values.out + ' with ' + upgraded.config.transitions.qbft.length + ' QBFT transitions');
  rpc.destroy();
  node.destroy();
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
