import assert from 'node:assert/strict';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {ContractFactory, getCreateAddress, JsonRpcProvider, keccak256, Wallet} from 'ethers';
import artifact from '../src/registry-artifact.json' with {type:'json'};
import {client, inspectNetwork, readRegistry, same, verifiedTransaction} from '../src/chain.js';

const [keyFile, manifestFile] = process.argv.slice(2);
if (!keyFile || !manifestFile) throw new Error('Supply the temporary deployer key file and a new manifest path.');
const owner = '0xe01262D7D8E37c6BF36d6B52B2acf469B165a417';
const config = {
  name:'KasturiChain',
  symbol:'NILA',
  chainId:108108,
  rpcUrl:'http://127.0.0.1:19649',
  observer:'https://rpc.yugala.org',
  explorer:'https://satya.yugala.org',
  consensus:'QBFT',
  issuedAtGenesis:'1000000',
  publisher:owner,
};
const rpc = client(config);
const peer = client({...config, rpcUrl:'http://127.0.0.1:19646'});
const genesis = await rpc('eth_getBlockByNumber', ['0x0',false]);
config.genesisHash = genesis.hash;
const identities = await Promise.all([inspectNetwork(config, rpc), inspectNetwork(config, peer)]);
assert.ok(BigInt(identities[0].head.number) > 0n);
assert.ok(BigInt(await rpc('net_peerCount')) >= 3n);
const validatorList = await peer('qbft_getValidatorsByBlockNumber', ['latest']);
assert.equal(validatorList.length, 4);
config.validators = validatorList;
const baseline = await peer('eth_getBlockByNumber',[identities[0].head.number,false]);
assert.ok(same(baseline.hash, identities[0].head.hash));
assert.equal(await rpc('eth_getTransactionByHash', ['0x'+'e'.repeat(64)]), null);
await rpc('eth_feeHistory', ['0x1','latest',[50]]);
const journal = manifestFile + '.journal';
const signed = existsSync(journal) ? JSON.parse(readFileSync(journal,'utf8')) : {};
function saveJournal() { writeFileSync(journal, JSON.stringify(signed), {mode:0o600}); }
async function waitFor(read) {
  for (let step=0; step<50; step++) {
    const result=await read();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 1800));
  }
  throw new Error('The transaction has yet to be included on this node.');
}

const provider = new JsonRpcProvider(config.rpcUrl, undefined, {batchMaxCount:1});
try {
  const deployer = new Wallet(readFileSync(keyFile,'utf8').trim(), provider);
  const factory = new ContractFactory(artifact.abi, artifact.bytecode, deployer);
  async function submit(name, makeTransaction) {
    if (!signed[name]) {
      const tx = await deployer.populateTransaction(await makeTransaction());
      signed[name] = await deployer.signTransaction(tx);
      saveJournal();
    }
    const hash=keccak256(signed[name]);
    if (!await rpc('eth_getTransactionByHash',[hash])) await rpc('eth_sendRawTransaction',[signed[name]]);
    const receipt=await waitFor(() => provider.getTransactionReceipt(hash));
    assert.equal(receipt.status, 1);
    return {hash,receipt};
  }
  const {hash,receipt}= await submit('deploy', async () => {
    assert.equal(BigInt(await rpc('eth_getBalance', [owner,'latest'])), 999999n * 10n ** 18n);
    return {...await factory.getDeployTransaction(owner),nonce:0};
  });
  assert.equal(receipt.status, 1);
  config.registry = getCreateAddress({from:deployer.address,nonce:0});
  assert.ok(same(receipt.contractAddress,config.registry));
  config.registryBlock = receipt.blockNumber;
  config.registryTransaction = hash;
  config.registryCodeHash = keccak256(await rpc('eth_getCode', [config.registry, 'latest']));
  const result = await verifiedTransaction(rpc, hash);
  const replica = await waitFor(() => verifiedTransaction(peer, hash));
  assert.ok(same(result.block.hash, replica.block.hash));
  assert.equal(await readRegistry(config, rpc), owner);
  assert.equal(await readRegistry(config, peer), owner);
  for (const validator of config.validators) assert.equal(typeof validator, 'string');

  const change=await submit('return', async () => {
    const balance=BigInt(await rpc('eth_getBalance',[deployer.address,'latest']));
    const gasPrice=BigInt(await rpc('eth_gasPrice'));
    const gasLimit=21000n;
    assert.ok(balance > gasLimit * gasPrice);
    return {type:0,gasPrice,gasLimit,nonce:1,to:owner,value:balance-gasLimit*gasPrice};
  });
  assert.equal(BigInt(await rpc('eth_getBalance',[deployer.address,'latest'])), 0n);
  config.bootstrapReturnTransaction = change.hash;

  config.rpcUrl = config.observer;
  delete config.observer;
  writeFileSync(manifestFile, JSON.stringify(config,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({genesis:config.genesisHash, contract:config.registry, receiptBlock:receipt.blockNumber,
    receipt:hash, validatorCount:config.validators.length, bootstrapBalanceWei:'0'}));
} finally { provider.destroy(); }
