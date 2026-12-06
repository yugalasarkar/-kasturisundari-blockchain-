'use strict';

const { readFileSync, writeFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { getAddress, TypedDataEncoder, verifyTypedData } = require('ethers');
const { canonical, digest, exactKeys, HASH } = require('../panini/format.cjs');
const { address, approve, loadWallet, passphrase, publicKeys, verifyApproval } = require('../panini/wallet.cjs');
const { check } = require('./legacy.cjs');
const { validatePlan } = require('./plan.cjs');
const { EMPTY_CODE } = require('./trie.cjs');

const TYPES = Object.freeze({ BindLegacyWallet: Object.freeze([
  { name: 'legacyOwner', type: 'address' }, { name: 'checkpointHeight', type: 'uint256' },
  { name: 'checkpointHash', type: 'bytes32' }, { name: 'allocationRoot', type: 'bytes32' },
  { name: 'nativeNetwork', type: 'bytes32' }, { name: 'nativeAccount', type: 'string' },
]) });

function bindingMessage(plan, network, legacy, keys) {
  validatePlan(plan);
  check(HASH.test(network), 'Invalid target Mantra network ID');
  publicKeys(keys);
  const owner = getAddress(legacy);
  const property = plan.commitment.entitlements.find(row => row.legacyAddress === owner.toLowerCase());
  check(property?.codeHash === EMPTY_CODE, 'Legacy owner requires a separate verified contract-account migration or has no recorded rights');
  const { anchor } = plan.commitment;
  const domain = { name: 'KasturiChain Mantra Wallet Migration', version: '1', chainId: anchor.chainId, salt: anchor.legacyGenesis };
  const message = { legacyOwner: owner, checkpointHeight: anchor.height, checkpointHash: anchor.blockHash,
    allocationRoot: '0x' + plan.allocationRoot, nativeNetwork: '0x' + network, nativeAccount: address(keys) };
  const hash = TypedDataEncoder.hash(domain, TYPES, message);
  const subject = digest('Mantra/legacy/wallet-binding/v1', { typedHash: hash });
  return { domain, types: TYPES, primaryType: 'BindLegacyWallet', message, subject };
}

function verifyBinding(plan, network, entry) {
  exactKeys(entry, ['legacyAddress', 'nativeKeys', 'legacySignature', 'nativeApproval']);
  const typed = bindingMessage(plan, network, entry.legacyAddress, entry.nativeKeys);
  check(verifyTypedData(typed.domain, typed.types, typed.message, entry.legacySignature) === typed.message.legacyOwner,
    'Invalid signature from the legacy wallet');
  verifyApproval(entry.nativeApproval, entry.nativeKeys, 'BIND_WALLET', typed.subject);
  return { legacyAddress: typed.message.legacyOwner.toLowerCase(), nativeAddress: typed.message.nativeAccount,
    nativeKeys: entry.nativeKeys, subject: typed.subject };
}

function verifyBindings(plan, network, entries) {
  validatePlan(plan);
  check(HASH.test(network) && Array.isArray(entries) && entries.length <= plan.commitment.entitlements.length, 'Invalid wallet bindings');
  const byOwner = new Map();
  for (const entry of entries) {
    const accepted = verifyBinding(plan, network, entry);
    check(!byOwner.has(accepted.legacyAddress), 'A legacy wallet appears more than once');
    byOwner.set(accepted.legacyAddress, accepted);
  }
  const accepted = [...byOwner.values()].sort((a, b) => a.legacyAddress < b.legacyAddress ? -1 : a.legacyAddress > b.legacyAddress ? 1 : 0);
  const unresolved = plan.commitment.entitlements.filter(row => !byOwner.has(row.legacyAddress)).map(row => row.legacyAddress);
  const root = digest('Mantra/legacy/wallet-bindings/v1', { allocationRoot: plan.allocationRoot, network, accepted });
  return { allocationRoot: plan.allocationRoot, network, accepted, unresolved, root };
}

function main() {
  const [action, ...args] = process.argv.slice(2);
  const { values } = parseArgs({ args, options: Object.fromEntries(['plan','network','legacy','public','key','passphrase-file','bundle','out']
    .map(key => [key, { type: 'string' }])) });
  const need = (...keys) => keys.forEach(key => check(values[key], 'Missing --' + key));
  const json = file => JSON.parse(readFileSync(file, 'utf8'));
  need('plan', 'network');
  const plan = json(values.plan);
  const network = values.network;
  let result;
  switch (action) {
    case 'message': {
      need('legacy', 'public');
      result = bindingMessage(plan, network, values.legacy, json(values.public).keys);
      break;
    }
    case 'approve': {
      need('legacy', 'key', 'passphrase-file');
      const wallet = loadWallet(values.key, passphrase(values['passphrase-file']));
      const typed = bindingMessage(plan, network, values.legacy, wallet.keys);
      result = approve(wallet, 'BIND_WALLET', typed.subject);
      break;
    }
    case 'verify': {
      need('bundle');
      result = verifyBindings(plan, network, json(values.bundle));
      break;
    }
    default: throw new Error('Use message, approve or verify');
  }
  if (values.out) writeFileSync(values.out, canonical(result) + '\n', { flag: 'wx', mode: 0o600 });
  else console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { bindingMessage, verifyBinding, verifyBindings };
