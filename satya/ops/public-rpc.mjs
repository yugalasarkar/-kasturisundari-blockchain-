import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {Transaction} from 'ethers';

const config=JSON.parse(readFileSync(process.argv[2],'utf8'));
const upstream='http://127.0.0.1:19749';
const fee=1000n;
const owner=config.publisher.toLowerCase();
const registry=config.registry.toLowerCase();
const equal=(a,b)=>a?.toLowerCase()===b?.toLowerCase();
const supported=/^(eth_|net_|web3_)/;
const disabled=new Set(['eth_sendTransaction','eth_sign','eth_signTransaction','eth_submitWork','eth_submitHashrate']);

function approvedFree(raw) {
  const tx=Transaction.from(raw);
  if (tx.chainId!==BigInt(config.chainId)||!tx.from) throw new Error('Sign for KasturiChain.');
  const isPublisher=equal(tx.from,owner);
  const selector=tx.data.slice(0,10);
  if (!isPublisher&&equal(tx.to,registry)&&selector===config.registryPublishSelector) {
    throw new Error('Only the registered publisher wallet may certify heritage records.');
  }
  const price=tx.gasPrice ?? tx.maxFeePerGas;
  const priority=tx.gasPrice ?? tx.maxPriorityFeePerGas;
  if (price>=fee&&priority>=fee) return;
  if (price===0n&&priority===0n&&tx.type<=2&&isPublisher) return;
  if (!isPublisher) throw new Error('Regular transactions require the standard NILA network fee.');
  throw new Error('Publisher zero-fee transactions must use zero gas price.');
}

const result=(id,value)=>({jsonrpc:'2.0',id,result:value});
const failure=(id,code,message)=>({jsonrpc:'2.0',id:id??null,error:{code,message}});
const quantity='0x'+fee.toString(16);

async function handle(request) {
  if (!request||request.jsonrpc!=='2.0'||typeof request.method!=='string') return failure(null,-32600,'Invalid JSON-RPC request.');
  const {id,method,params=[]}=request;
  if (method==='satya_publicationFee') return result(id,'0x0');
  if (method==='eth_gasPrice'||method==='eth_maxPriorityFeePerGas') return result(id,quantity);
  if (!supported.test(method)||disabled.has(method)) return failure(id,-32601,'Method not found.');
  if (method==='eth_sendRawTransaction') {
    let raw;
    try {
      raw=params[0];
      if (!Array.isArray(params)||params.length!==1||typeof raw!=='string'||!/^0x[0-9a-f]+$/i.test(raw)) {
        return failure(id,-32602,'Provide one signed raw transaction.');
      }
      approvedFree(raw);
    } catch (error) { return failure(id,-32000,error.shortMessage||error.message); }
  }
  try {
    const res=await fetch(upstream,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(request),signal:AbortSignal.timeout(15000)});
    if (!res.ok) return failure(id,-32000,'KasturiChain node unavailable.');
    return await res.json();
  } catch { return failure(id,-32000,'KasturiChain node unavailable.'); }
}

const server=createServer(async (request,response)=>{
  const reply=(code,body) => {
    response.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});
    response.end(JSON.stringify(body));
  };
  if (request.method!=='POST') return reply(405,failure(null,-32600,'Use POST for JSON-RPC.'));
  try {
    let size=0;
    const chunks=[];
    for await (const chunk of request) {
      size+=chunk.byteLength;
      if (size>1048576) return reply(413,failure(null,-32600,'Request is too large.'));
      chunks.push(chunk);
    }
    const payload=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!Array.isArray(payload)) return reply(200,await handle(payload));
    if (!payload.length||payload.length>40) return reply(200,failure(null,-32600,'Send at most 40 requests in a batch.'));
    return reply(200,await Promise.all(payload.map(handle)));
  } catch { return reply(200,failure(null,-32700,'Invalid JSON-RPC input.')); }
});
server.requestTimeout=20000;
server.headersTimeout=10000;
server.listen(19761,'127.0.0.1');
