'use strict';

const { readFileSync, writeFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { Interface, ZeroAddress, getAddress, keccak256 } = require('ethers');
const { accountProof } = require('./trie.cjs');
const { check, checkpoint, rpcAt } = require('./legacy.cjs');
const { stringify } = require('../scripts/chain.cjs');

const DEX = {
  wrapped: '0x4d1a1fa4d1671884c660a0f126ab67bf78120a06', factory: '0x624913bd5556a93640ef0db40dfca7b4d474b2fa',
  router: '0x6e766ddae499952539a1965598b64543e8eaefc1',
};
const EARLIER_RTA = ['0x3d2107cf89da0d7da2af5e9bbc47c78fd6f2345f', '0x561a85267fb7be9b2765e93e2a8f4e08eedc7185'];
const SANDESH_MESH = '0xaf1b32e1e878615638e7cf2e46ad7fa3ca1e9381';
const EMPTY_STORAGE_ROOT = '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421';

async function read(rpc, peer, tag, address, types) {
  const abi = new Interface(Object.entries(types).map(([name, type]) => `function ${name}() view returns (${type})`));
  const queries = Object.keys(types).map(name => ['eth_call', [{ to: address, data: abi.encodeFunctionData(name) }, tag]]);
  const [primary, other] = await Promise.all([rpc(queries), peer(queries)]);
  return Object.fromEntries(Object.keys(types).map((name, index) => {
    check(primary[index] === other[index], 'Nodes disagree on ' + name + ' at ' + address);
    return [name, abi.decodeFunctionResult(name, primary[index])[0]];
  }));
}

async function main() {
  const { values } = parseArgs({ options: Object.fromEntries(['inventory','rpc','peer','out'].map(key => [key,{ type:'string' }])) });
  for (const key of ['inventory','rpc','peer','out']) check(values[key], 'Missing --' + key);
  const inventory = JSON.parse(readFileSync(values.inventory, 'utf8'));
  const rpc = rpcAt(values.rpc);
  const peer = rpcAt(values.peer);
  const pin = await checkpoint(rpc, peer, inventory.checkpoint.height);
  check(pin.block.hash === inventory.checkpoint.block.hash, 'Inventory and RPC checkpoint differ');
  const runtime = new Map(inventory.runtime.map(row => [row.address, row]));
  for (const contract of [...Object.values(DEX), ...EARLIER_RTA]) {
    const account = inventory.accounts.find(row => row.address === contract);
    check(runtime.has(contract) && account && accountProof(pin.block.stateRoot, account.proof) &&
      keccak256(runtime.get(contract).bytecode) === account.proof.codeHash, 'Deployment runtime lacks a valid checkpoint proof');
  }
  const at = (addr, types) => read(rpc, peer, pin.block.number, addr, types);
  const [wrapped, factory, router, ...old] = await Promise.all([
    at(DEX.wrapped, { name:'string', symbol:'string', totalSupply:'uint256' }),
    at(DEX.factory, { allPairsLength:'uint256', feeTo:'address', feeToSetter:'address' }),
    at(DEX.router, { factory:'address', WETH:'address' }),
    ...EARLIER_RTA.map(addr => at(addr, { mintRequested:'uint256', mintFulfilled:'uint256', postedBonds:'uint256', minedPaid:'uint256', forkBlock:'uint256' })),
  ]);
  check(getAddress(router.factory) === getAddress(DEX.factory) && getAddress(router.WETH) === getAddress(DEX.wrapped) &&
    wrapped.symbol === 'WNILA', 'DEX routes do not match the reviewed deployments');
  const meshAccount = inventory.accounts.find(row => row.address === SANDESH_MESH);
  check(meshAccount && accountProof(pin.block.stateRoot, meshAccount.proof) &&
    BigInt(meshAccount.balanceWei) === 0n && meshAccount.storageRoot === EMPTY_STORAGE_ROOT,
  'SandeshMesh deployment does not match verified empty storage proof');
  const assessed = new Set([...Object.values(DEX), ...EARLIER_RTA, SANDESH_MESH]);
  const report = { height: pin.height, hash: pin.block.hash,
    dex: { addresses: DEX, wrapped, factory, router,
      emptyLiquidity: factory.allPairsLength === 0n && wrapped.totalSupply === 0n, feeAuthorityAbsent: factory.feeToSetter === ZeroAddress },
    earlierMiningDeployments: old.map((row, index) => ({ address: EARLIER_RTA[index], ...row })),
    sandeshMesh: { address: SANDESH_MESH, contract: 'KasturiSandeshMesh', balanceWei: '0', storageRoot: EMPTY_STORAGE_ROOT,
      emptyStorage: true, disposition: 'retire-empty-contract' },
    unresolved: inventory.otherContracts.filter(row => !assessed.has(row.address)) };
  process.umask(0o077);
  writeFileSync(values.out, stringify(report), { flag: 'wx', mode: 0o600 });
  console.log(stringify(report));
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
