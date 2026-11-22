import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {ContractFactory, JsonRpcProvider, keccak256, Wallet} from 'ethers';
import {client,inspectNetwork,readRegistry,registryInterface,same,verifiedTransaction} from '../src/chain.js';
import {constructorData,zeroFeeNetwork} from '../src/edition.js';
import artifact from '../src/registry-artifact.json' with {type:'json'};

const out=process.argv[2];
const balance=BigInt(readFileSync(process.argv[3],'utf8').trim());
const cfg=JSON.parse(readFileSync(new URL('../public/network.json',import.meta.url)));
const primary=client({...cfg,rpcUrl:'http://127.0.0.1:19749'});
const peer=client({...cfg,rpcUrl:'http://127.0.0.1:19746'});
const genesis=await primary('eth_getBlockByNumber',['0x0',false]);
const previous=cfg.genesisHash;
cfg.genesisHash=genesis.hash;
assert.notEqual(previous,cfg.genesisHash);
await Promise.all([inspectNetwork(cfg,primary),inspectNetwork(cfg,peer)]);
assert.equal(BigInt(await primary('eth_getBalance',[cfg.publisher,'latest'])),balance);
assert.equal(await zeroFeeNetwork(primary),true);
cfg.validators=await peer('qbft_getValidatorsByBlockNumber',['latest']);
assert.equal(cfg.validators.length,4);
const journal=out+'.signed';
const provider=new JsonRpcProvider('http://127.0.0.1:19749',undefined,{batchMaxCount:1});
try {
  let raw;
  if (existsSync(journal)) raw=readFileSync(journal,'utf8');
  else {
    const signer=Wallet.createRandom().connect(provider);
    const factory=new ContractFactory(artifact.abi,artifact.bytecode,signer);
    const unsigned=await factory.getDeployTransaction(cfg.publisher);
    const estimate=await primary('eth_estimateGas',[{...unsigned,from:signer.address,gasPrice:'0x0'}]);
    raw=await signer.signTransaction({...unsigned,type:0,gasPrice:0n,gasLimit:BigInt(estimate)*115n/100n,nonce:0,chainId:108108});
    writeFileSync(journal,raw,{mode:0o600,flag:'wx'});
  }
  const hash=keccak256(raw);
  if (!await primary('eth_getTransactionByHash',[hash])) await primary('eth_sendRawTransaction',[raw]);
  let receipt;
  for (let i=0;i<50;i++) {
    receipt=await primary('eth_getTransactionReceipt',[hash]);
    if (receipt) break;
    await new Promise(r=>setTimeout(r,2000));
  }
  assert.equal(receipt.status,'0x1');
  assert.equal(BigInt(receipt.effectiveGasPrice),0n);
  const a=await verifiedTransaction(primary,hash);
  let b;
  for(let i=0;i<20;i++) {
    b=await verifiedTransaction(peer,hash).catch(()=>null);
    if (b) break;
    await new Promise(r=>setTimeout(r,1000));
  }
  assert.ok(same(a.block.hash,b.block.hash));
  cfg.registry=receipt.contractAddress;
  cfg.registryTransaction=hash;
  cfg.registryBlock=Number(receipt.blockNumber);
  cfg.registryCodeHash=keccak256(await primary('eth_getCode',[cfg.registry,'latest']));
  delete cfg.bootstrapReturnTransaction;
  cfg.previousGenesisHash=previous;
  cfg.publisherMigratedBalanceWei=String(balance);
  const release=JSON.parse(readFileSync(new URL('../public/editions/gita-release.json',import.meta.url)));
  const archive=new Uint8Array(readFileSync(new URL('../public/'+release.archiveUrl,import.meta.url)));
  const init=constructorData(archive,cfg.publisher,release);
  cfg.publicationInitHash=keccak256(init);
  cfg.registryPublishSelector=registryInterface.getFunction('publish').selector;
  cfg.publicationFeeWei='0';
  cfg.standardFeeWei='1000';
  assert.equal(await readRegistry(cfg,primary),cfg.publisher);
  const estimate=await primary('eth_estimateGas',[{from:cfg.publisher,data:init,gasPrice:'0x0'}]);
  assert.ok(BigInt(estimate)<30000000n);
  writeFileSync(out,JSON.stringify(cfg,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({genesis:cfg.genesisHash,registry:cfg.registry,receipt:hash,editionGasEstimate:Number(estimate)}));
} finally {provider.destroy();}
