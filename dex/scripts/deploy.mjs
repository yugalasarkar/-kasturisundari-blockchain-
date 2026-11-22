import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Contract, ContractFactory, JsonRpcProvider, getCreateAddress, keccak256, Wallet, ZeroAddress } from 'ethers';

const [mode, output, signers] = process.argv.slice(2);
assert.ok(mode === 'lab' || mode === 'production');
const production = mode === 'production';
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const source = read('../satya-kasturi/public/network.json');
const provider = new JsonRpcProvider('http://127.0.0.1:' + (production ? 19749 : 19845), undefined, { batchMaxCount: 1 });
const rpc = (method, params = []) => provider.send(method, params);
const chainId = Number(await rpc('eth_chainId'));
assert.equal(chainId, production ? source.chainId : 9208108);
const genesisHash = (await rpc('eth_getBlockByNumber', ['0x0', false])).hash;
if (production) assert.equal(genesisHash, source.genesisHash);
const journal = output.startsWith('public/') ? 'ops/' + output.slice(7) + '.signed' : output + '.signed';
const artifacts = Object.fromEntries(['wrapped', 'factory', 'router'].map(name => [name, read('build/' + name + '.json')]));
const gasPrice = production ? 0n : 1000n;

try {
  let entries;
  if (existsSync(journal)) {
    entries = read(journal);
    assert.equal(entries.genesisHash, genesisHash);
  } else {
    const wallet = production ? Wallet.createRandom() : new Wallet(read(signers)[0].key);
    const nonce = Number(await rpc('eth_getTransactionCount', [wallet.address, 'pending']));
    const entriesForSigning = [];
    const predict = (offset) => getCreateAddress({ from: wallet.address, nonce: nonce + offset });
    const args = { wrapped: [], factory: [ZeroAddress], router: [predict(1), predict(0)] };
    for (const [offset, [name, artifact]] of Object.entries(artifacts).entries()) {
      const { data } = await new ContractFactory(artifact.abi, artifact.bytecode).getDeployTransaction(...args[name]);
      const estimated = await provider.estimateGas({ from: wallet.address, data, gasPrice, type: 0 });
      const raw = await wallet.signTransaction({ chainId, nonce: nonce + offset, type: 0, data, gasLimit: estimated * 115n / 100n, gasPrice });
      entriesForSigning.push({ name, address: predict(offset), raw });
    }
    entries = { genesisHash, transactions: entriesForSigning };
    writeFileSync(journal, JSON.stringify(entries), { flag: 'wx', mode: 0o600 });
  }
  const contracts = {};
  for (const { name, raw, address } of entries.transactions) {
    const transaction = keccak256(raw);
    if (!await rpc('eth_getTransactionByHash', [transaction])) assert.equal(await rpc('eth_sendRawTransaction', [raw]), transaction);
    let receipt;
    for (let i = 0; i < 65 && !receipt; i++) {
      receipt = await rpc('eth_getTransactionReceipt', [transaction]);
      if (!receipt) await new Promise(resolve => setTimeout(resolve, 1500));
    }
    assert.equal(receipt?.status, '0x1');
    assert.equal(BigInt(receipt.effectiveGasPrice), gasPrice);
    assert.equal(receipt.contractAddress.toLowerCase(), address.toLowerCase());
    const code = await rpc('eth_getCode', [address, 'latest']);
    assert.notEqual(code, '0x');
    contracts[name] = { address, transaction, block: Number(receipt.blockNumber), codeHash: keccak256(code) };
    console.log(name, address, transaction, 'block', Number(receipt.blockNumber));
  }
  const router = new Contract(contracts.router.address, artifacts.router.abi, provider);
  const factory = new Contract(contracts.factory.address, artifacts.factory.abi, provider);
  assert.equal(await router.factory(), contracts.factory.address);
  assert.equal(await router.WETH(), contracts.wrapped.address);
  assert.equal(await factory.feeTo(), ZeroAddress);
  assert.equal(await factory.feeToSetter(), ZeroAddress);
  const config = { chainId, genesisHash, rpcUrl: source.rpcUrl, explorer: source.explorer, name: source.name, symbol: source.symbol, standardFeeWei: source.standardFeeWei, contracts };
  writeFileSync(output, JSON.stringify(config, null, 2) + '\n');
} finally {
  provider.destroy();
}
