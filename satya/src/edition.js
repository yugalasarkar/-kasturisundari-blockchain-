import {
  AbiCoder, concat, getBytes, Interface, keccak256,
} from 'ethers';
import editionArtifact from './edition-artifact.json' with {type:'json'};
import marketArtifact from './market-artifact.json' with {type:'json'};
import collectiblesArtifact from './collectibles-artifact.json' with {type:'json'};
import {
  addOrSwitch, isAddress, isHash, same, sha256, toQuantity, Unverified, verifiedTransaction,
} from './chain.js';

export const editionAbi=new Interface(editionArtifact.abi);
export const marketAbi=new Interface(marketArtifact.abi);
export const collectiblesAbi=new Interface(collectiblesArtifact.abi);
export const collectiblesRuntimeHash=keccak256(collectiblesArtifact.runtime);
export const editionRuntimeHash=keccak256(editionArtifact.runtime);
export const marketRuntimeHash=keccak256(marketArtifact.runtime);
const eventTopic=editionAbi.getEvent('EditionPublished').topicHash;

export async function loadEditionManifest() {
  const response=await fetch('/editions/gita-release.json',{cache:'no-store',signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw new Unverified('The edition package is unavailable.');
  const manifest=await response.json();
  if (!isHash(manifest.sourceDigest)||!isHash(manifest.archiveDigest)||!isHash(manifest.coverDigest)
      || !/^ipfs:\/\/b[a-z2-7]+$/.test(manifest.metadataUri)) throw new Unverified('Invalid edition manifest.');
  return manifest;
}

export async function viewCall(rpc,abi,target,method,args=[]) {
  const result=await rpc('eth_call',[{to:target,data:abi.encodeFunctionData(method,args)},'latest']);
  return abi.decodeFunctionResult(method,result);
}

export async function walletAccount(config, required) {
  const wallet=window.ethereum;
  if (!wallet?.request) throw new Error('Open Satya in a browser with an EVM wallet.');
  await addOrSwitch(config,wallet);
  const [account]=await wallet.request({method:'eth_requestAccounts'});
  if (!isAddress(account)||(required&&!same(account,required))) throw new Error('Select the wallet required for this action.');
  const genesis=await wallet.request({method:'eth_getBlockByNumber',params:['0x0',false]});
  if (!same(genesis?.hash,config.genesisHash)) throw new Error('The wallet is connected to a different KasturiChain history.');
  return {wallet,account};
}

export async function zeroFeeNetwork(rpc) {
  const [price,head] = await Promise.all([
    rpc('eth_gasPrice'),rpc('eth_getBlockByNumber',['latest',false]),
  ]);
  if (head?.baseFeePerGas==null||BigInt(head.baseFeePerGas)!==0n) return false;
  if (BigInt(price)===0n) return true;
  return await rpc('satya_publicationFee').catch(()=>null)==='0x0';
}

export function constructorData(bytes,publisher,manifest,market) {
  const parts=[];
  for (let offset=0;offset<bytes.byteLength;offset+=24000) {
    parts.push(bytes.slice(offset,offset+24000));
  }
  const args=AbiCoder.defaultAbiCoder().encode(
    ['address','bytes32','bytes32','bytes32','string','address','bytes[]'],
    [publisher,manifest.sourceDigest,manifest.archiveDigest,manifest.coverDigest,manifest.metadataUri,market,parts],
  );
  const data=concat([editionArtifact.bytecode,args]);
  if (getBytes(data).length>49152) throw new Error('The edition payload exceeds the network’s deployment limit.');
  return data;
}

export async function prepareEditionTransaction(config,rpc,manifest) {
  if (!await zeroFeeNetwork(rpc)) throw new Error('Publishing is available only when the network fee is zero.');
  const response=await fetch(manifest.archiveUrl,{signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw new Error('The Sanskrit edition archive is unavailable.');
  const bytes=new Uint8Array(await response.arrayBuffer());
  if (!same(await sha256(bytes),manifest.archiveDigest)) throw new Error('The archive fingerprint does not match.');
  return {from:config.publisher,data:constructorData(bytes,config.publisher,manifest,config.market),chainId:toQuantity(config.chainId),gasPrice:'0x0'};
}

export async function sendWalletTransaction(config,rpc,connection,transaction) {
  const chain=await connection.wallet.request({method:'eth_chainId'});
  if (BigInt(chain)!==BigInt(config.chainId)) throw new Error('The wallet network changed.');
  const [active]=await connection.wallet.request({method:'eth_accounts'});
  if (!same(active,connection.account)) throw new Error('The active wallet account changed.');
  const priced={...transaction,gasPrice:transaction.gasPrice??(same(connection.account,config.publisher)?'0x0':await rpc('eth_gasPrice'))};
  const estimate=await rpc('eth_estimateGas',[priced]);
  const hash=await connection.wallet.request({method:'eth_sendTransaction',params:[{
    ...priced,gas:toQuantity(BigInt(estimate)*115n/100n),
  }]});
  if (!isHash(hash)) throw new Error('The wallet did not return a transaction hash.');
  return hash;
}

export async function verifyEditionTransaction(config,rpc,manifest,hash) {
  const verified=await verifiedTransaction(rpc,hash);
  if (!verified?.receipt||BigInt(verified.receipt.status)!==1n||verified.tx.to!==null
      ||!same(verified.tx.from,config.publisher)||BigInt(verified.receipt.effectiveGasPrice)!==0n
      ||!isAddress(verified.receipt.contractAddress)) return null;
  const address=verified.receipt.contractAddress;
  const log=verified.receipt.logs.find((log)=>same(log.address,address)&&same(log.topics[0],eventTopic)
     &&same(log.blockHash,verified.block.hash)&&same(log.transactionHash,hash));
  if (!log) return null;
  const decoded=editionAbi.parseLog(log).args;
  if (!same(decoded.publisher,config.publisher)||!same(decoded.editionDigest,manifest.sourceDigest)) return null;
  const [code,[publisher],[digest],[archiveHash],[cover],[uri],[market]] = await Promise.all([
    rpc('eth_getCode',[address,'latest']),viewCall(rpc,editionAbi,address,'publisher'),
    viewCall(rpc,editionAbi,address,'editionSha256'),viewCall(rpc,editionAbi,address,'archiveSha256'),
    viewCall(rpc,editionAbi,address,'coverSha256'),viewCall(rpc,editionAbi,address,'tokenURI',[1]),
    viewCall(rpc,editionAbi,address,'market'),
  ]);
  if (!same(keccak256(code),editionRuntimeHash)||!same(publisher,config.publisher)||!same(digest,manifest.sourceDigest)
      ||!same(archiveHash,manifest.archiveDigest)||!same(cover,manifest.coverDigest)
      ||uri!==manifest.metadataUri||!same(market,decoded.market)||!same(market,config.market)) return null;
  if (!same(keccak256(await rpc('eth_getCode',[market,'latest'])),marketRuntimeHash)) return null;
  return {address,market,verified,hash};
}

export async function discoverEdition(config,rpc,manifest,head) {
  if (isHash(config.editionTransaction)) {
    const edition=await verifyEditionTransaction(config,rpc,manifest,config.editionTransaction).catch(()=>null);
    if (edition) return edition;
  }
  const topicPublisher=AbiCoder.defaultAbiCoder().encode(['address'],[config.publisher]);
  const topics=[eventTopic,manifest.sourceDigest,topicPublisher];
  for (let from=BigInt(config.registryBlock);from<=BigInt(head.number);from+=1000n) {
    const to=from+999n>BigInt(head.number) ? BigInt(head.number) : from+999n;
    const logs=await rpc('eth_getLogs',[{fromBlock:toQuantity(from),toBlock:toQuantity(to),topics}]);
    for (const log of logs) {
      if (log.removed||!isHash(log.transactionHash)) continue;
      const edition=await verifyEditionTransaction(config,rpc,manifest,log.transactionHash).catch(()=>null);
      if (edition) return edition;
    }
  }
  return null;
}

export async function recoverEdition(rpc,manifest,edition) {
  const range=await viewCall(rpc,editionAbi,edition.address,'chunkCount');
  const count=Number(range[0]);
  if (count<1||count>3) throw new Unverified('Invalid number of on-chain edition chunks.');
  const resolved=await Promise.all(Array.from({length:count},async (_,i)=>{
    const [address]=await viewCall(rpc,editionAbi,edition.address,'chunks',[i]);
    const code=await rpc('eth_getCode',[address,'latest']);
    if (!code.startsWith('0x00')) throw new Unverified('The chunk is missing its data prefix.');
    return '0x'+code.slice(4);
  }));
  const bytes=getBytes(concat(resolved));
  if (!same(await sha256(bytes),manifest.archiveDigest)) throw new Unverified('The stored archive digest does not match.');
  const brotli=await (await import('brotli-wasm')).default;
  const original=brotli.decompress(bytes);
  if (!same(await sha256(original),manifest.sourceDigest)) throw new Unverified('The reconstructed Sanskrit text digest does not match.');
  const text=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(original));
  if (!Array.isArray(text.verses)||text.verses.length!==manifest.verses) throw new Unverified('Incomplete Sanskrit edition.');
  return {text,bytes:original};
}
