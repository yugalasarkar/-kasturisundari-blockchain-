import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { keccak256 } from 'ethers';
import solc from 'solc';

const require = createRequire(import.meta.url);
const namespace = '@uniswap';
const factory = require(namespace + '/v2-core/build/UniswapV2Factory.json');
const pair = require(namespace + '/v2-core/build/UniswapV2Pair.json');
const router = require(namespace + '/v2-periphery/build/UniswapV2Router02.json');
const library = readFileSync('node_modules/@uniswap/v2-periphery/contracts/libraries/UniswapV2Library.sol', 'utf8');
const pairHash = keccak256('0x' + pair.bytecode);
assert.ok(library.includes(pairHash.slice(2)));
const output = JSON.parse(solc.compile(JSON.stringify({
  language: 'Solidity',
  sources: { 'WrappedNILA.sol': { content: readFileSync('contracts/WrappedNILA.sol', 'utf8') } },
  settings: { evmVersion: 'paris', optimizer: { enabled: true, runs: 200 }, outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } }
}), { import: (path) => ({ contents: readFileSync(require.resolve(path), 'utf8') }) }));
assert.deepEqual((output.errors ?? []).filter(({ severity }) => severity === 'error'), []);
const wrapped = output.contracts['WrappedNILA.sol'].WrappedNILA;
mkdirSync('build', { recursive: true });
for (const [name, artifact] of Object.entries({ wrapped: { abi: wrapped.abi, bytecode: wrapped.evm.bytecode.object }, factory, router, pair })) {
  writeFileSync('build/' + name + '.json', JSON.stringify({ abi: artifact.abi, bytecode: '0x' + artifact.bytecode }));
}
console.log('Compiled Wrapped NILA and verified the AMM pair init code hash.');
