import {formatEther, getAddress, id, Interface, keccak256, toQuantity, ZeroHash} from 'ethers';
import artifact from './registry-artifact.json' with {type: 'json'};

export const registryInterface = new Interface(artifact.abi);
export const kinds = ['Scripture', 'Sacred artifact', 'Image', 'History', 'Research'];
export const isHash = (value) => /^0x[0-9a-f]{64}$/i.test(value);
export const isAddress = (value) => /^0x[0-9a-f]{40}$/i.test(value);
export const same = (left, right) => typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();

export class Unverified extends Error {}

export function client(config, request = fetch) {
  let sequence = 0;
  return async (method, params = []) => {
    const id = ++sequence;
    const response = await request(config.rpcUrl, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({jsonrpc: '2.0', id, method, params}),
      signal: AbortSignal.timeout(8000),
      cache: 'no-store',
    });
    if (!response.ok) throw new Error('RPC HTTP ' + response.status);
    const body = await response.json();
    if (body.id !== id || body.jsonrpc !== '2.0') throw new Unverified('The RPC returned an invalid JSON-RPC response. Ledger data is unavailable.');
    if (body.error) {
      const error = new Error(body.error.message || 'RPC error');
      error.rpcData = body.error.data;
      throw error;
    }
    if (!Object.hasOwn(body, 'result')) throw new Error('Missing RPC result');
    return body.result;
  };
}

export async function inspectNetwork(config, rpc) {
  const [chainId, genesis, head] = await Promise.all([
    rpc('eth_chainId'), rpc('eth_getBlockByNumber', ['0x0', false]), rpc('eth_getBlockByNumber', ['latest', false]),
  ]);
  if (BigInt(chainId) !== BigInt(config.chainId) || genesis?.number !== '0x0'
      || !isHash(genesis.hash) || !isHash(head?.hash)) {
    throw new Unverified('The RPC returned inconsistent network identity.');
  }

  const [headerByHash, future, oldStyleHash] = await Promise.all([
    rpc('eth_getBlockByHash', [head.hash, false]),
    rpc('eth_getBlockByNumber', [toQuantity(BigInt(head.number) + 16n), false]),
    sha256(new TextEncoder().encode('kasturi_block_' + BigInt(head.number))),
  ]);
  if (same(head.hash, oldStyleHash) || future !== null || !same(headerByHash?.hash, head.hash)
      || headerByHash?.number !== head.number || !isHash(head.stateRoot)
      || !isHash(head.transactionsRoot) || !isHash(head.receiptsRoot)) {
    throw new Unverified('The current RPC failed block integrity checks. Ledger data is unavailable.');
  }
  if (!isHash(config.genesisHash) || !same(genesis.hash, config.genesisHash)) {
    throw new Unverified('A trusted genesis fingerprint has not been configured for this network.');
  }
  return {chainId: config.chainId, genesis: genesis.hash, head};
}

export async function readRegistry(config, rpc) {
  if (!isAddress(config.registry)) throw new Unverified('The publication registry is awaiting deployment.');
  const code = await rpc('eth_getCode', [config.registry, 'latest']);
  if (!/^0x(?:[a-f0-9]{2})+$/i.test(code)) throw new Unverified('Registry bytecode is unavailable.');
  if (!isHash(config.registryCodeHash) || !same(keccak256(code), config.registryCodeHash)) {
    throw new Unverified('The registry bytecode does not match its recorded fingerprint.');
  }
  const [publisher] = await registryCall(config, rpc, 'publisher');
  if (!same(publisher, config.publisher)) throw new Unverified('The registry publisher differs from the configured wallet.');
  return publisher;
}

export async function registryCall(config, rpc, method, args = []) {
  const data = registryInterface.encodeFunctionData(method, args);
  const output = await rpc('eth_call', [{to: config.registry, data}, 'latest']);
  return registryInterface.decodeFunctionResult(method, output);
}

export async function verifiedTransaction(rpc, hash, suppliedTx) {
  const tx = suppliedTx ?? await rpc('eth_getTransactionByHash', [hash]);
  if (!tx) return null;
  if (!same(tx.hash, hash)) throw new Unverified('The RPC returned a different transaction.');
  const receipt = await rpc('eth_getTransactionReceipt', [hash]);
  if (!receipt && !tx.blockHash) return {tx, receipt: null, block: null};
  if (!same(receipt?.transactionHash, hash) || !same(receipt?.blockHash, tx.blockHash)
      || receipt.blockNumber !== tx.blockNumber || (!same(receipt.to, tx.to) && receipt.to !== tx.to)
      || !same(receipt.from, tx.from) || ![0n, 1n].includes(BigInt(receipt.status))) {
    throw new Unverified('The transaction and its receipt do not agree.');
  }
  const block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]);
  if (!same(block?.hash, receipt.blockHash) || !block.transactions.some((candidate) => same(candidate, hash))) {
    throw new Unverified('The receipt does not match a canonical block.');
  }
  return {tx, receipt, block};
}

export async function verifyPublication(config, rpc, hash) {
  await readRegistry(config, rpc);
  const verified = await verifiedTransaction(rpc, hash);
  if (!verified) return null;
  const {receipt} = verified;
  if (!receipt) throw new Unverified('This publication is awaiting inclusion in a block.');
  if (BigInt(receipt.status) !== 1n || !same(receipt.to, config.registry)
      || !same(receipt.from, config.publisher)) throw new Unverified('This transaction is not a successful registry publication.');

  const topic = id('RecordPublished(bytes32,uint8,address,bytes32,bytes32,bytes32,bool)');
  const events = receipt.logs.filter((log) => same(log.address, config.registry) && same(log.topics?.[0], topic)
    && same(log.transactionHash, hash) && same(log.blockHash, receipt.blockHash));
  if (events.length !== 1) throw new Unverified('A single canonical publication event could not be found.');
  const event = registryInterface.parseLog(events[0]).args;
  const [record] = await registryCall(config, rpc, 'getRecord', [event.id]);
  const [expectedId] = await registryCall(config, rpc, 'recordId', [record.kind, record.contentSha256]);
  if (!same(expectedId, event.id) || !same(event.publisher, config.publisher)
      || event.kind !== record.kind || event.hasNft !== record.hasNft
      || !same(event.contentSha256, record.contentSha256)
      || !same(event.metadataSha256, record.metadataSha256) || !same(event.previousId, record.previousId)) {
    throw new Unverified('The on-chain record does not match its publication event.');
  }
  return {...verified, id: event.id, record};
}

export async function sha256(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return '0x' + [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function addOrSwitch(config, wallet, walletRpc = config.rpcUrl) {
  const chainId = toQuantity(config.chainId);
  if (BigInt(await wallet.request({method: 'eth_chainId'})) === BigInt(config.chainId)) return;
  try {
    await wallet.request({method: 'wallet_switchEthereumChain', params: [{chainId}]});
  } catch (error) {
    if (error.code !== 4902) throw error;
    await wallet.request({method: 'wallet_addEthereumChain', params: [{
      chainId, chainName: config.name, rpcUrls: [walletRpc],
      nativeCurrency: {name: 'Nīlaśyāma', symbol: config.symbol, decimals: 18},
      blockExplorerUrls: [location.origin],
    }]});
    await wallet.request({method: 'wallet_switchEthereumChain', params: [{chainId}]});
  }
  if (BigInt(await wallet.request({method: 'eth_chainId'})) !== BigInt(config.chainId)) {
    throw new Error('Choose the KasturiChain network in your wallet.');
  }
}

export function toSafeUrl(value) {
  try {
    const text = value.startsWith('ipfs://') ? 'https://ipfs.io/ipfs/' + value.slice(7) : value;
    const url = new URL(text);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {}
  return null;
}

export {formatEther, getAddress, toQuantity, ZeroHash};
