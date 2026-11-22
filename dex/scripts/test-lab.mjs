import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Contract, ContractFactory, JsonRpcProvider, NonceManager, Wallet, parseEther } from 'ethers';
import solc from 'solc';
import { Amm, less, localDeadline, native, prepare, rpc } from '../src/amm.js';

const require = createRequire(import.meta.url);
const config = { ...JSON.parse(readFileSync(process.argv[2])), standardFeeWei: '1000' };
const accounts = JSON.parse(readFileSync(process.argv[3]));
const url = 'http://127.0.0.1:19845';
const provider = new JsonRpcProvider(url, undefined, { batchMaxCount: 1 });
const fetchRpc = globalThis.fetch;
globalThis.fetch = (path, options) => fetchRpc(path === '/rpc' ? url : path, options);
const amm = new Amm(config);
const wallet = new NonceManager(new Wallet(accounts[0].key, provider));
const account = await wallet.getAddress();
const unit = parseEther;
const output = JSON.parse(solc.compile(JSON.stringify({
  language: 'Solidity',
  sources: { 'LabOnly.sol': { content: `pragma solidity ^0.8.28;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
contract LabOnly is ERC20 {
  constructor(string memory label) ERC20(label,label) {_mint(msg.sender, 1000000 ether);}
}` } },
  settings: { evmVersion: 'paris', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } }
}), { import: path => ({ contents: readFileSync(require.resolve(path), 'utf8') }) }));
const artifact = output.contracts['LabOnly.sol'].LabOnly;
const deployer = new ContractFactory(artifact.abi, '0x' + artifact.evm.bytecode.object, wallet);
const pay = { type: 0, gasPrice: 1000n };
const deadline = () => localDeadline(10);
const confirm = async tx => {
  const ready = await prepare(account, tx, config);
  const { to, data, value, gas, gasPrice } = ready.transaction;
  const response = await wallet.sendTransaction({ to, data, value, gasLimit: gas, gasPrice, type: 0 });
  const receipt = await response.wait(1, 50000);
  assert.equal(receipt.status, 1);
  assert.equal(receipt.gasPrice, 1000n);
};
try {
  await amm.verify();
  const fixture = await deployer.deploy('LabAssetA', pay);
  const secondFixture = await deployer.deploy('LabAssetB', pay);
  await Promise.all([fixture.waitForDeployment(), secondFixture.waitForDeployment()]);
  const token = await amm.token(await fixture.getAddress());
  const second = await amm.token(await secondFixture.getAddress());
  assert.equal(await amm.quote(native, token, unit('1')), null);
  const balBefore = await amm.balance(amm.wrapped, account);
  const wrappedBefore = BigInt(await rpc('eth_getBalance', [amm.wrapped.address, 'latest']));
  const pairsBefore = await amm.pairCount();
  await confirm(amm.wrap(unit('3'), false));
  assert.equal(await amm.balance(amm.wrapped, account), balBefore + unit('3'));
  const wrappedNative = BigInt(await rpc('eth_getBalance', [amm.wrapped.address, 'latest']));
  assert.equal(wrappedNative, wrappedBefore + unit('3'));
  await confirm(amm.wrap(unit('3'), true));
  assert.equal(await amm.balance(amm.wrapped, account), balBefore);
  for (const asset of [token, second]) {
    await confirm(amm.approve(asset, unit('2000')));
    await confirm(amm.deposit(native, asset, unit('10'), unit('2000'), unit('10'), unit('2000'), account, deadline()));
  }
  const pool = await amm.pool(native, token, account);
  assert.equal(pool.reserveA, unit('10'));
  assert.equal(pool.reserveB, unit('2000'));
  assert.ok(pool.lpBalance > 0n);
  assert.equal(await amm.pairCount(), pairsBefore + 2n);
  const quote = await amm.quote(native, token, unit('1'));
  const before = await amm.balance(token, account);
  await assert.rejects(prepare(account, amm.swap(native, token, unit('1'), quote.output + 1n, quote.path, account, deadline()), config), /simulation failed/);
  await assert.rejects(prepare(account, amm.swap(native, token, unit('1'), less(quote.output, 50), quote.path, account, 1), config), /simulation failed/);
  await confirm(amm.swap(native, token, unit('1'), less(quote.output, 50), quote.path, account, deadline()));
  assert.equal(await amm.balance(token, account), before + quote.output);
  const tokenIn = unit('100');
  await confirm(amm.approve(token, tokenIn * 2n));
  const multi = await amm.quote(token, second, tokenIn);
  assert.equal(multi.path.length, 3);
  const secondBefore = await amm.balance(second, account);
  await confirm(amm.swap(token, second, tokenIn, less(multi.output, 50), multi.path, account, deadline()));
  assert.equal(await amm.balance(second, account), secondBefore + multi.output);
  const reverse = await amm.quote(token, native, tokenIn);
  const soldBefore = await amm.balance(token, account);
  await confirm(amm.swap(token, native, tokenIn, less(reverse.output, 50), reverse.path, account, deadline()));
  assert.equal(await amm.balance(token, account), soldBefore - tokenIn);
  const current = await amm.pool(native, token, account);
  const lp = { address: current.address };
  await confirm(amm.approve(lp, current.lpBalance));
  const outA = current.lpBalance * current.reserveA / current.totalSupply;
  const outB = current.lpBalance * current.reserveB / current.totalSupply;
  await confirm(amm.remove(native, token, current.lpBalance, less(outA, 50), less(outB, 50), account, deadline()));
  assert.equal(await amm.balance(lp, account), 0n);
  const wrapped = new Contract(amm.wrapped.address, ['function totalSupply() view returns (uint256)'], provider);
  assert.equal(await wrapped.totalSupply(), BigInt(await rpc('eth_getBalance', [amm.wrapped.address, 'latest'])));
  console.log('PASS: verified contracts, wrap/unwrap and backing, real pools, two-way native swaps, two-hop routing, expiry/slippage rejection and LP redemption.');
} finally {
  provider.destroy();
}
