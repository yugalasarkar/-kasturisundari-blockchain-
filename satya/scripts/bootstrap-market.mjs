import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {ContractFactory,JsonRpcProvider,keccak256,Wallet} from 'ethers';
import {client,same,verifiedTransaction} from '../src/chain.js';
import {collectiblesRuntimeHash,constructorData,marketRuntimeHash,zeroFeeNetwork} from '../src/edition.js';
import market from '../src/market-artifact.json' with {type:'json'};
import collectibles from '../src/collectibles-artifact.json' with {type:'json'};

const [source,out]=process.argv.slice(2);
const config=JSON.parse(readFileSync(source));
const url='http://127.0.0.1:19749';
const rpc=client({...config,rpcUrl:url});
const peer=client({...config,rpcUrl:'http://127.0.0.1:19746'});
const provider=new JsonRpcProvider(url,undefined,{batchMaxCount:1});
assert.equal(await zeroFeeNetwork(rpc),true);
const journal=out+'.signed';
let signed=[];
if (existsSync(journal)) signed=JSON.parse(readFileSync(journal,'utf8'));
else {
  const operator=Wallet.createRandom().connect(provider);
  for (const [nonce,artifact] of [market,collectibles].entries()) {
    const tx=await new ContractFactory(artifact.abi,artifact.bytecode,operator).getDeployTransaction();
    const estimate=await rpc('eth_estimateGas',[{...tx,from:operator.address,gasPrice:'0x0'}]);
    signed.push(await operator.signTransaction({...tx,chainId:108108,nonce,type:0,gasPrice:0n,gasLimit:BigInt(estimate)*115n/100n}));
  }
  writeFileSync(journal,JSON.stringify(signed),{flag:'wx',mode:0o600});
}
try{
  for (const [index,name] of ['market','collectibles'].entries()) {
    const raw=signed[index];
    const hash=keccak256(raw);
    if (!await rpc('eth_getTransactionByHash',[hash])) await rpc('eth_sendRawTransaction',[raw]);
    let receipt;
    for(let i=0;i<45;i++){
      receipt=await rpc('eth_getTransactionReceipt',[hash]);
      if(receipt)break;
      await new Promise(r=>setTimeout(r,1800));
    }
    assert.equal(receipt.status,'0x1');
    assert.equal(receipt.effectiveGasPrice,'0x0');
    config[name]=receipt.contractAddress;
    config[name+'Transaction']=hash;
    const code=await rpc('eth_getCode',[config[name],'latest']);
    assert.equal(keccak256(code),[marketRuntimeHash,collectiblesRuntimeHash][index]);
    const confirmed=await verifiedTransaction(rpc,hash);
    let replica;
    for(let i=0;i<30;i++){
      replica=await verifiedTransaction(peer,hash).catch(()=>null);
      if(replica)break;
      await new Promise(r=>setTimeout(r,1000));
    }
    assert.ok(same(replica.block.hash,confirmed.block.hash));
  }
  const release=JSON.parse(readFileSync(new URL('../public/editions/gita-release.json',import.meta.url)));
  const archive=new Uint8Array(readFileSync(new URL('../public'+release.archiveUrl,import.meta.url)));
  const init=constructorData(archive,config.publisher,release,config.market);
  config.publicationInitHash=keccak256(init);
  config.marketSite='https://nft.yugala.org';
  const gas=await rpc('eth_estimateGas',[{from:config.publisher,data:init,gasPrice:'0x0'}]);
  writeFileSync(out,JSON.stringify(config,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({market:config.market,collectibles:config.collectibles,editionGasEstimate:Number(gas)}));
} finally {provider.destroy();}
