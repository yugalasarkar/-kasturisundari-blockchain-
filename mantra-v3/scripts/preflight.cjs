'use strict';

const { parseArgs } = require('node:util');
const { toQuantity } = require('ethers');
const { GENESIS_HASH, LIVE_GENESIS, LIVE_RTA, VALIDATORS, MIN_LEAD, json, stringify, protectedProviderFor, identity, requireMainnet,
  sameValidators, contract, checkMiningEngine } = require('./chain.cjs');

async function main() {
  const { values } = parseArgs({ options: {
    rpc: { type: 'string', default: 'https://rpc.yugala.org' },
    validator: { type: 'string', multiple: true, default: [] },
    fork: { type: 'string' },
  } });
  const fork = values.fork === undefined ? null : Number(values.fork);
  if (fork !== null && (!Number.isSafeInteger(fork) || fork <= 0)) throw new Error('invalid fork height');
  const rpc = protectedProviderFor(values.rpc);
  const info = await identity(rpc);
  requireMainnet(info);
  const original = json(LIVE_GENESIS);
  if (info.genesis.extraData.toLowerCase() !== original.extraData.toLowerCase()) throw new Error('genesis extraData mismatch');
  const checks = [];
  for (const url of values.validator) {
    const endpoint = protectedProviderFor(url);
    const node = await identity(endpoint);
    requireMainnet(node);
    const roster = await endpoint.send('qbft_getValidatorsByBlockNumber', ['latest']);
    if (!sameValidators(roster)) throw new Error('unexpected live validator set');
    checks.push({ index: checks.length + 1, height: node.height, roster });
    endpoint.destroy();
  }
  const lead = fork === null ? null : fork - Math.max(info.height, ...checks.map(node => node.height));
  let activeMining;
  if (info.height >= LIVE_RTA.forkBlock) {
    const engine = contract('NilaRtaMiningEngine', LIVE_RTA.engine, rpc);
    const engineHash = await checkMiningEngine(engine, rpc, info);
    const snapshot = { blockTag: toQuantity(info.height) };
    const [activation, requested, fulfilled, paid, successfulEpochs] = await Promise.all([
      engine.forkBlock(snapshot), engine.mintRequested(snapshot), engine.mintFulfilled(snapshot),
      engine.minedPaid(snapshot), engine.successfulEpochs(snapshot),
    ]);
    if (activation !== BigInt(LIVE_RTA.forkBlock) || requested !== fulfilled || paid > fulfilled) {
      throw new Error('active engine accounting or activation height did not match');
    }
    activeMining = { activation, engine: LIVE_RTA.engine, engineHash, requested, fulfilled, paid, successfulEpochs };
  }
  const originalWei = Object.values(original.alloc).reduce((sum, entry) => sum + BigInt(entry.balance), 0n);
  console.log(stringify({
    height: info.height, client: info.client, genesisHash: GENESIS_HASH, genesisStateRoot: info.genesis.stateRoot,
    originalWei, expectedValidators: VALIDATORS, verifiedValidatorEndpoints: checks, activeMining,
    ...(lead === null ? {} : { proposedFork: fork, leadBlocks: lead, sufficientLead: lead >= MIN_LEAD }),
  }));
  rpc.destroy();
  if (lead !== null && lead < MIN_LEAD) process.exitCode = 1;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
