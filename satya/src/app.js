import {editionRoute} from './edition-pages.js';
import {discoverEdition, loadEditionManifest, zeroFeeNetwork} from './edition.js';
import './style.css';
import {needsProvenance, verifyProvenance} from './metadata.js';
import {
  addOrSwitch, client, formatEther, getAddress, inspectNetwork, isAddress, isHash, kinds, readRegistry, registryCall,
  registryInterface, same, sha256, toQuantity, toSafeUrl, Unverified, verifiedTransaction, verifyPublication, ZeroHash,
} from './chain.js';

const main = document.querySelector('#main');
const gitaRecord = '0x40ee076ea96da678c5f0528e87f923f897d3bf02f602ce7d9350bd6f574043dc';
let config, rpc, network;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function link(label, href) {
  const node = el('a', label);
  node.href = href;
  return node;
}
function page(title, description) {
  const header = el('header', null, 'page-head');
  header.append(el('h1', title));
  if (description) header.append(el('p', description));
  main.append(header);
  document.title = title + ' · Satya';
}
function content(title) {
  const section = el('section', null, 'paper');
  if (title) section.append(el('h2', title));
  main.append(section);
  return section;
}
function notice(section, message, warning = false) {
  const p = el('p', message, warning ? 'notice warning' : 'notice');
  p.setAttribute('role', 'status');
  section.append(p);
  return p;
}
function details(section, entries) {
  const dl = el('dl', null, 'details');
  for (const [label, value] of entries) {
    if (value == null) continue;
    const dd = el('dd');
    dd.append(value instanceof Node ? value : String(value));
    dl.append(el('dt', label), dd);
  }
  section.append(dl);
}
function field(form, title, name, type = 'text', required = false) {
  const label = el('label', title);
  const input = document.createElement('input');
  input.type = type;
  input.name = name;
  input.required = required;
  label.append(input);
  form.append(label);
  return input;
}
function button(form, title) {
  const b = el('button', title);
  b.type = 'submit';
  form.append(b);
  return b;
}
const compact = (str) => str.slice(0, 12) + '…' + str.slice(-6);
const number = (quantity) => BigInt(quantity).toLocaleString('en');
const timestamp = (quantity) => new Date(Number(BigInt(quantity)) * 1000).toLocaleString();
const txLink = (hash) => link(hash, '/tx/' + hash);
const blockLink = (quantity) => link(number(quantity), '/block/' + BigInt(quantity));
const addressLink = (address) => address ? link(address, '/address/' + address) : 'Contract creation';
const currency = (wei) => `${formatEther(wei)} ${config.symbol}`;

function compactLink(value, href, short = false) {
  const node = link(short ? value.slice(0,8) + '…' + value.slice(-4) : compact(value), href);
  node.title = value;
  return node;
}

function currencyPreview(value) {
  const [whole, decimals = ''] = formatEther(value).split('.');
  const fraction = decimals.slice(0,6).replace(/0+$/,'');
  return whole + (fraction ? '.' + fraction : '') + (/[1-9]/.test(decimals.slice(6)) ? '…' : '') + ' ' + config.symbol;
}

function ledgerTime(quantity, short) {
  const date=new Date(Number(BigInt(quantity))*1000);
  const time=el('time',timestamp(quantity));
  time.dateTime=date.toISOString();
  if (short) {
    const minutes=Math.max(0,Math.floor((Date.now()-date.getTime())/60000));
    time.textContent=minutes<1 ? 'Just now' : minutes<60 ? minutes+' min ago' : date.toLocaleDateString();
    time.title=timestamp(quantity);
  }
  return time;
}

function grid(section, headers, rows) {
  const scroll = el('div', null, 'table-scroll');
  scroll.tabIndex=0;
  scroll.setAttribute('role','region');
  scroll.setAttribute('aria-label',section.querySelector('h2')?.textContent || 'Ledger table');
  const table = el('table', null, 'data-grid');
  const heading = table.createTHead().insertRow();
  for (const label of headers) {
    const cell = el('th', label);
    cell.scope = 'col';
    heading.append(cell);
  }
  const body = table.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.insertCell().append(value);
  }
  scroll.append(table);
  section.append(scroll);
}

async function ledgerIndex(route) {
  const response = await fetch('/api/ledger/' + route, {cache:'no-store',signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw new Unverified('The transaction index is temporarily unavailable.');
  const data=await response.json();
  if (!data.ready || data.chainId!==config.chainId || !same(data.genesisHash,config.genesisHash)) {
    throw new Unverified('The transaction index is synchronising with KasturiChain.');
  }
  return data;
}

async function listTransactions(section, address, limit) {
  const params = new URLSearchParams();
  const before = new URLSearchParams(location.search).get('before');
  if (before && !limit) params.set('before',before);
  if (address) params.set('address',address);
  const result=await ledgerIndex('transactions?' + params);
  if (!result.items.length) return notice(section,'No transactions found in the indexed blocks.');
  const transactions=limit ? result.items.slice(0,limit) : result.items;
  const row = (tx) => {
    const transaction=compactLink(tx.hash,'/tx/' + tx.hash, Boolean(limit));
    const recipient=tx.recipient ? compactLink(tx.recipient,'/address/' + tx.recipient,Boolean(limit)) : 'Contract creation';
    if (limit) return [transaction,blockLink(tx.block_num),recipient,currencyPreview(tx.value)];
    return [transaction,blockLink(tx.block_num),compactLink(tx.sender,'/address/' + tx.sender),recipient,currency(tx.value)];
  };
  const headers = limit ? ['Transaction','Block','To','Value'] : ['Transaction','Block','From','To','Value'];
  grid(section, headers, transactions.map(row));
  if (limit) section.append(link('All transactions','/txs'));
  else if (result.before) section.append(link('Older transactions','?before=' + encodeURIComponent(result.before)));
}

function showLookup(section) {
  const form = el('form', null, 'lookup');
  const input = field(form, 'Block number or hash, transaction hash, or account address', 'query', 'search', true);
  button(form, 'Search ledger');
  section.append(form);
  const status = el('p', null, 'form-status');
  status.setAttribute('role', 'status');
  form.after(status);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const query = input.value.trim();
    if (isAddress(query)) location.assign('/address/' + query);
    else if (/^\d{1,24}$/.test(query)) location.assign('/block/' + query);
    else if (isHash(query)) {
      status.textContent = 'Looking up hash…';
      try {
        await requireNetwork();
        const [transaction, block] = await Promise.all([
          rpc('eth_getTransactionByHash', [query]), rpc('eth_getBlockByHash', [query, false]),
        ]);
        if (same(transaction?.hash, query)) location.assign('/tx/' + query);
        else if (same(block?.hash, query)) location.assign('/block/' + query);
        else status.textContent = 'Hash not found in the current ledger.';
      } catch (error) { status.textContent = displayError(error); }
    } else status.textContent = 'Enter a block number, a complete hash, or a full account address.';
  });
}
async function requireNetwork() {
  const {value, error} = await network;
  if (error) throw error;
  return value;
}
function displayError(error) {
  return error instanceof Unverified ? error.message : 'Ledger verification is unavailable. Retry when the RPC is reachable.';
}
function verifiedView(section, load) {
  const loading = notice(section, 'Checking the ledger…');
  return requireNetwork().then((identity) => load(identity, section)).catch((error) => {
    notice(section, displayError(error), true);
  }).finally(() => loading.remove());
}

function renderBlocks(section, blocks, short) {
  grid(section,['Block','Hash','Transactions','Time'], blocks.map((block) => [
    blockLink(block.number), compactLink(block.hash, '/block/' + block.hash, short),
    String(block.transactions.length), ledgerTime(block.timestamp, short),
  ]));
}

async function listBlocks({head}, section, limit=12) {
  const tip = BigInt(head.number);
  const before = new URLSearchParams(location.search).get('before');
  const start = before && /^\d{1,24}$/.test(before) && BigInt(before) < tip ? BigInt(before) : tip;
  const heights = [];
  for (let offset = 0n; offset < BigInt(limit) && start - offset >= 0n; offset++) heights.push(start - offset);
  const blocks = await Promise.all(heights.map((height) => rpc('eth_getBlockByNumber', [toQuantity(height), false])));
  const consistent = blocks.every((block, index) => block && BigInt(block.number) === heights[index] &&
    isHash(block.hash) && (index === 0 || same(blocks[index - 1]?.parentHash, block.hash)));
  if (!consistent) throw new Unverified('The RPC did not return a contiguous block range.');
  renderBlocks(section, blocks, limit < 12);
  if (limit < 12) section.append(link('All blocks','/blocks'));
  else if (start > 11n) section.append(link('Older blocks', '/blocks?before=' + (start - 12n)));
}
function showHome() {
  main.classList.add('overview');
  page('KasturiChain Explorer', 'Search the ledger and verify Yugala’s publisher-signed heritage records.');
  const search = content();
  search.classList.add('explorer-search');
  showLookup(search);
  const stats = content();
  stats.classList.add('stats-card');
  verifiedView(stats, async ({head}) => {
    const values = [
      ['Latest block',blockLink(head.number)], ['Native currency',config.symbol],
      ['Chain ID',String(config.chainId)], ['Consensus',link(config.consensus || 'QBFT','/network')],
    ];
    for (const [label,value] of values) {
      const stat=el('div',null,'stat');
      const amount=el('strong');
      amount.append(value);
      stat.append(el('span',label),amount);
      stats.append(stat);
    }
  });
  const blocks=content('Latest blocks');
  const transactions=content('Latest transactions');
  main.append(blocks,transactions);
  blocks.classList.add('overview-blocks');
  transactions.classList.add('overview-transactions');
  verifiedView(blocks, (identity,section) => listBlocks(identity,section,6));
  verifiedView(transactions, (_,section) => listTransactions(section,null,6));
}

function showNetwork() {
  page('KasturiChain network', 'Public read access to a network validated by a permissioned QBFT validator set.');
  const section=content('Network identity');
  verifiedView(section, async ({genesis, head}) => {
    const peers=await rpc('net_peerCount').catch(() => null);
    details(section, [['Chain ID',String(config.chainId)], ['Currency','NILA · 18 decimals'],
      ['RPC',config.rpcUrl], ['Genesis',link(genesis,'/block/0')], ['Latest block',blockLink(head.number)],
      ['Genesis issuance',config.issuedAtGenesis && Number(config.issuedAtGenesis).toLocaleString('en') + ' NILA'],
      ['Peers connected to public observer',peers && number(peers)],
      ['Registry deployment',config.registryTransaction && txLink(config.registryTransaction)],
      ['Publisher',addressLink(config.publisher)], ['Wallet manifest',link('EIP‑155 network data','/network-eip155.json')]]);
    const add=el('button','Add KasturiChain to wallet');
    const status=el('p');
    status.setAttribute('role','status');
    section.append(add,status);
    add.addEventListener('click',async () => {
      add.disabled=true;
      try {
        if (!window.ethereum?.request) throw new Error('Open Satya in a browser with an EVM wallet.');
        await addOrSwitch(config,window.ethereum);
        const block=await window.ethereum.request({method:'eth_getBlockByNumber',params:['0x0',false]});
        if (!same(block?.hash,genesis)) throw new Error('This network ID points to a different genesis in your wallet. Check its RPC URL.');
        status.textContent='Wallet connected to the verified network.';
      } catch (error) { status.textContent=error.message; }
      finally {add.disabled=false;}
    });
    if (config.validators?.length) {
      const validators=content('Validator addresses recorded at launch');
      grid(validators,['Network address'],config.validators.map((validator)=>[addressLink(validator)]));
    }
  });
}

function showTransactions() {
  page('Transactions', 'Browse transactions indexed from the canonical ledger.');
  verifiedView(content(), (_, section) => listTransactions(section));
}
function showBlock(query) {
  page('Block ' + (isHash(query) ? compact(query) : query));
  const section = content();
  if (!isHash(query) && !/^\d{1,24}$/.test(query)) return notice(section, 'Invalid block identifier.', true);
  verifiedView(section, async () => {
    const block = isHash(query) ? await rpc('eth_getBlockByHash', [query, false]) :
      await rpc('eth_getBlockByNumber', [toQuantity(BigInt(query)), false]);
    if (!block) return notice(section, 'Block not found.');
    if (isHash(query) ? !same(block.hash, query) : BigInt(block.number) !== BigInt(query)) {
      throw new Unverified('The RPC returned a different block.');
    }
    details(section, [['Height', number(block.number)], ['Hash', block.hash], ['Parent', link(block.parentHash, '/block/' + block.parentHash)],
      ['Time', timestamp(block.timestamp)], ['Gas used', number(block.gasUsed)], ['State root', block.stateRoot],
      ['Transactions root', block.transactionsRoot], ['Receipts root', block.receiptsRoot]]);
    const rows = content('Transactions');
    if (!block.transactions.length) return notice(rows, 'This block contains no transactions.');
    const list = el('ul', null, 'entries');
    for (const hash of block.transactions) {
      const item = el('li');
      item.append(txLink(hash));
      list.append(item);
    }
    rows.append(list);
  });
}
function showTx(hash) {
  page('Transaction', hash);
  const section = content();
  if (!isHash(hash)) return notice(section, 'Invalid transaction hash.', true);
  verifiedView(section, async () => {
    const current = await verifiedTransaction(rpc, hash);
    if (!current) return notice(section, 'Transaction not found in the current ledger.');
    const {tx, receipt, block} = current;
    details(section, [['Status', receipt ? BigInt(receipt.status) === 1n ? 'Success' : 'Reverted' : 'Pending'],
      ['Block', block && blockLink(block.number)], ['Time', block && timestamp(block.timestamp)],
      ['From', addressLink(tx.from)], ['To', addressLink(tx.to)], ['Value', currency(tx.value)],
      ['Nonce', number(tx.nonce)], ['Gas used', receipt && number(receipt.gasUsed)],
      ['Contract created', receipt?.contractAddress && addressLink(receipt.contractAddress)], ['Input', tx.input]]);
    if (receipt?.logs.length) {
      const logSection = content('Event logs');
      for (const log of receipt.logs) details(logSection, [['Emitter', addressLink(log.address)], ['Topics', log.topics.join(' ')], ['Data', log.data]]);
    }
    if (same(tx.to, config.registry)) section.append(link('Check the publication proof', '/proof?tx=' + hash));
  });
}
function showAddress(address) {
  page('Account', address);
  const section = content();
  if (!isAddress(address)) return notice(section, 'Invalid account address.', true);
  verifiedView(section, async () => {
    const [balance, nonce, code] = await Promise.all([
      rpc('eth_getBalance', [address, 'latest']), rpc('eth_getTransactionCount', [address, 'latest']),
      rpc('eth_getCode', [address, 'latest']),
    ]);
    details(section, [['Address', getAddress(address.toLowerCase())], ['Balance', currency(balance)],
      ['Outgoing transaction count', number(nonce)], ['Bytecode', code === '0x' ? 'No contract bytecode' : code]]);
    const history=content('Account transactions');
    await listTransactions(history,address).catch((error)=>notice(history,displayError(error),true));
  });
}
function showToken(contract, query) {
  page('Heritage token', query);
  const section = content();
  if (!/^\d{1,78}$/.test(query) || BigInt(query) >= 2n ** 256n) return notice(section, 'Invalid NFT token ID.', true);
  verifiedView(section, async () => {
    await readRegistry(config, rpc);
    if (contract && !same(contract, config.registry)) return notice(section, 'This token address is outside the configured heritage registry.');
    const id = '0x' + BigInt(query).toString(16).padStart(64, '0');
    const record = await registryRecord(id);
    if (!record?.hasNft) return notice(section, 'That NFT does not exist in the heritage registry.');
    const [[owner], [uri]] = await Promise.all([
      registryCall(config, rpc, 'ownerOf', [query]), registryCall(config, rpc, 'tokenURI', [query]),
    ]);
    if (uri !== record.metadataUri) throw new Unverified('The token metadata differs from the registry record.');
    details(section, [['Collection contract', addressLink(config.registry)], ['Current owner', addressLink(owner)]]);
    renderRecord(section, id, record);
    section.append(link('Open the source record', '/record/' + id));
  });
}
async function registryRecord(recordId) {
  try {
    const [record]=await registryCall(config,rpc,'getRecord',[recordId]);
    return record;
  } catch (error) {
    if (typeof error.rpcData==='string' && error.rpcData.startsWith(registryInterface.getError('RecordNotFound').selector)) return null;
    throw error;
  }
}
function showRegistry() {
  page('Heritage registry', 'Scriptures, sacred artifacts, images, historical records and research published by Yugala’s registered wallet.');
  const section = content();
  verifiedView(section, async ({head}) => {
    const publisher = await readRegistry(config, rpc);
    details(section, [['Registry', addressLink(config.registry)], ['Publisher', addressLink(publisher)]]);
    const [counts, manifest] = await Promise.all([
      Promise.all(kinds.map((_, kind) => registryCall(config, rpc, 'recordCount', [kind]))),
      loadEditionManifest().catch(() => null),
    ]);
    const gitaEdition = manifest ? await discoverEdition(config, rpc, manifest, head).catch(() => null) : null;
    for (let kind = 0; kind < kinds.length; kind++) {
      const group = content(kinds[kind]);
      const [count] = counts[kind];
      const ids = [];
      if (count > 0n) {
        const first = count > 10n ? count - 10n : 0n;
        const lookups = [];
        for (let index = count - 1n; index >= first; index--) lookups.push(registryCall(config, rpc, 'recordAt', [kind, index]));
        ids.push(...(await Promise.all(lookups)).map(([id]) => id));
      }
      const records = await Promise.all(ids.map((id) => registryCall(config, rpc, 'getRecord', [id])));
      const hasGitaInRegistry = kind === 0 && ids.some((id) => same(id, gitaRecord));
      const showVerifiedEdition = kind === 0 && Boolean(gitaEdition) && !hasGitaInRegistry;
      if (!records.length && !showVerifiedEdition) { notice(group, 'No records have been published in this collection.'); continue; }
      const list = el('ol', null, 'entries');
      if (showVerifiedEdition) {
        const item = el('li');
        item.append(
          link(manifest.title, '/record/' + gitaRecord),
          ' · ',
          `${manifest.verses} ślokas · On-chain edition `,
          compactLink(gitaEdition.address, '/address/' + gitaEdition.address),
          ' · ',
          link('Read & verify', '/gita'),
        );
        list.append(item);
      }
      records.forEach(([record], index) => {
        const item = el('li');
        item.append(link(record.title, '/record/' + ids[index]));
        list.append(item);
      });
      group.append(list);
    }
  });
}
function renderRecord(section, recordId, record) {
  const source = toSafeUrl(record.contentUri);
  const manifest = toSafeUrl(record.metadataUri);
  details(section, [['Collection', kinds[Number(record.kind)]], ['Record ID', recordId], ['Published at', timestamp(record.publishedAt)],
    ['SHA-256 of source file', record.contentSha256], ['Source', source && link(record.contentUri, source)],
    ['SHA-256 of metadata', record.metadataSha256 !== ZeroHash && record.metadataSha256 !== null ? record.metadataSha256 : null],
    ['Metadata', manifest && link(record.metadataUri, manifest)],
    ['Previous version', record.previousId !== ZeroHash ? link(record.previousId, '/record/' + record.previousId) : null],
    ['NFT token ID', record.hasNft ? BigInt(recordId).toString() : null]]);
}

function showRecord(recordId) {
  page('Registry record');
  const section = content();
  if (!isHash(recordId)) return notice(section, 'Invalid registry record identifier.', true);
  verifiedView(section, async ({head}) => {
    await readRegistry(config, rpc);
    const record = await registryRecord(recordId);
    if (!record) return notice(section,'This edition or record has not been published in the current registry.');
    section.append(el('h2', record.title));
    renderRecord(section, recordId, record);
    if (config.registryBlock == null) return;
    const topic = registryInterface.getEvent('RecordPublished').topicHash;
    const logs = await rpc('eth_getLogs', [{
      address: config.registry, topics: [topic, recordId], fromBlock: toQuantity(config.registryBlock), toBlock: head.number,
    }]).catch(() => null);
    if (logs?.length === 1) section.append(link('Open the publication proof', '/proof?tx=' + logs[0].transactionHash));
    else notice(section, 'A transaction hash is required to verify the publication event.');
  });
}

function showProof() {
  page('Verify a publication', 'Check the transaction, registry event and exact bytes of a source or metadata file.');
  const lookup = content();
  const form = el('form', null, 'lookup');
  const query = field(form, 'Publication transaction hash', 'tx', 'search', true);
  button(form, 'Verify transaction');
  lookup.append(form);
  const hash = new URLSearchParams(location.search).get('tx');
  if (!hash) return;
  query.value = hash;
  const section = content();
  if (!isHash(hash)) return notice(section, 'Invalid transaction hash.', true);
  verifiedView(section, async () => {
    const proof = await verifyPublication(config, rpc, hash);
    if (!proof) return notice(section, 'Publication transaction not found.');
    notice(section, 'Publication verified against the registry and its canonical block.');
    section.append(el('h2', proof.record.title));
    details(section, [['Publisher', addressLink(proof.receipt.from)], ['Block', blockLink(proof.block.number)],
      ['Transaction', txLink(hash)]]);
    renderRecord(section, proof.id, proof.record);
    const download=el('button','Download verification bundle');
    download.addEventListener('click', () => {
      const bundle={
        schema:'satya-verification-v1',
        chainId:config.chainId,
        genesisHash:config.genesisHash,
        registry:config.registry,
        registryCodeHash:config.registryCodeHash,
        recordId:proof.id,
        record:proof.record.toObject(),
        transaction:proof.tx,
        receipt:proof.receipt,
        block:proof.block,
      };
      const bytes=JSON.stringify(bundle, (_, value) => typeof value==='bigint' ? String(value) : value, 2) + '\n';
      const url=URL.createObjectURL(new Blob([bytes],{type:'application/json'}));
      const file=link('',url);
      file.download='satya-proof-' + proof.id.slice(2,14) + '.json';
      file.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
    section.append(download);
    const verifier = el('form', null, 'verify-file');
    const file = field(verifier, 'Choose the original source or metadata file to match its SHA-256', 'file', 'file', true);
    const submit = button(verifier, 'Compare file');
    const status = el('p');
    status.setAttribute('role', 'status');
    verifier.addEventListener('submit', async (event) => {
      event.preventDefault();
      submit.disabled = true;
      try {
        const bytes = await file.files[0].arrayBuffer();
        const hash = await sha256(bytes);
        if (same(hash, proof.record.contentSha256)) {
          status.textContent = 'Source file matches the published record.';
        } else if (same(hash, proof.record.metadataSha256)) {
          status.textContent = 'Metadata file matches the published record.';
          if (needsProvenance(proof.record.kind)) {
            verifyProvenance(proof.record.kind, JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes)));
            status.textContent += ' Its provenance follows the Yugala format.';
          }
        } else {
          status.textContent = 'File digest does not match this record.';
        }
      } catch (error) {
        status.textContent = error.message || 'The file could not be checked.';
      } finally { submit.disabled = false; }
    });
    section.append(verifier, status);
  });
}

function showPublish() {
  page('Publish to KasturiChain', 'Prepare a record, hash its files and sign the publication using the registered Yugala wallet.');
  const section = content();
  verifiedView(section, async () => {
    const publisher = await readRegistry(config, rpc);
    details(section, [['Authorized publisher', addressLink(publisher)], ['Registry', addressLink(config.registry)]]);
    section.append(link('Heritage metadata schema for artifacts, history and research', '/heritage-metadata.schema.json'));
    const form = el('form', null, 'publish-form');
    const kindLabel = el('label', 'Collection');
    const kind = document.createElement('select');
    kinds.forEach((name, index) => {
      const option = el('option', name);
      option.value = index;
      kind.append(option);
    });
    kindLabel.append(kind);
    form.append(kindLabel);
    const title = field(form, 'Record title', 'title', 'text', true);
    title.maxLength = 240;
    const file = field(form, 'Original source file', 'source', 'file', true);
    const uri = field(form, 'Published source URI (HTTPS or IPFS)', 'sourceUri', 'text', true);
    const metadata = field(form, 'Metadata JSON file', 'metadata', 'file');
    metadata.accept = 'application/json,.json';
    const metadataUri = field(form, 'Published metadata URI (HTTPS or IPFS)', 'metadataUri');
    const previous = field(form, 'Previous record ID, for a new version', 'previous');
    const nft = field(form, 'Mint an ERC‑721 token for an image or sacred artifact', 'nft', 'checkbox');
    nft.parentElement.classList.add('check');
    const status = el('p', null, 'form-status');
    status.setAttribute('role', 'status');
    const submit = button(form, 'Sign and publish');
    section.append(form, status);
    section.insertBefore(link('Publish the full Sanskrit Gītā and mint its cover','/gita'),form);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      submit.disabled = true;
      status.textContent = 'Checking publication files and wallet…';
      try {
        const sourceUri = uri.value.trim();
        const manifestUri = metadataUri.value.trim();
        const revision = previous.value.trim() || ZeroHash;
        const category = Number(kind.value);
        if (!isHash(revision) || !toSafeUrl(sourceUri) || Boolean(manifestUri) !== Boolean(metadata.files[0])
            || (manifestUri && !toSafeUrl(manifestUri))) throw new Error('Check the source URI, metadata pair and previous record ID.');
        const manifest = metadata.files[0] ? await metadata.files[0].arrayBuffer() : null;
        const metadataJson = manifest && JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(manifest));
        if (manifest && (!metadataJson || typeof metadataJson !== 'object' || Array.isArray(metadataJson))) throw new Error('Metadata must be a JSON object.');
        verifyProvenance(category, metadataJson);
        if (nft.checked && (!(category === 1 || category === 2) || !sourceUri.startsWith('ipfs://') ||
            !manifestUri.startsWith('ipfs://') || metadataJson?.image !== sourceUri || !metadataJson?.name)) {
          throw new Error('An image or artifact NFT requires IPFS files and metadata with a name and a matching image URI.');
        }
        const wallet = window.ethereum;
        if (!wallet?.request) throw new Error('Open Satya in a browser with an EVM wallet.');
        await addOrSwitch(config, wallet);
        const [account] = await wallet.request({method:'eth_requestAccounts'});
        if (!same(account, publisher)) throw new Error('Select the authorized publisher wallet to sign.');
        const walletGenesis = await wallet.request({method:'eth_getBlockByNumber',params:['0x0',false]});
        if (!same(walletGenesis?.hash, config.genesisHash)) throw new Error('The wallet is connected to a different chain history.');
        if (category===0 && !await zeroFeeNetwork(rpc)) throw new Error('Scripture publication is available only when the network fee is zero.');
        const contentHash = await sha256(await file.files[0].arrayBuffer());
        const metadataHash = manifest ? await sha256(manifest) : ZeroHash;
        const data = registryInterface.encodeFunctionData('publish',
          [category, contentHash, metadataHash, revision, title.value.trim(), sourceUri, manifestUri, nft.checked]);
        const txParams = {from:account, to:config.registry, data, chainId:toQuantity(config.chainId), gasPrice:'0x0'};
        await rpc('eth_estimateGas', [txParams]);
        const hash = await wallet.request({method:'eth_sendTransaction', params:[txParams]});
        if (!isHash(hash)) throw new Error('The wallet did not return a transaction hash.');
        status.replaceChildren('Submitted. ', link('Check publication and confirmation', '/proof?tx=' + hash));
      } catch (error) {
        status.textContent = error?.shortMessage || error?.message || 'Publication could not be submitted.';
      } finally { submit.disabled = false; }
    });
  });
}

async function start() {
  try {
    const response = await fetch('/network.json', {cache: 'no-store', signal:AbortSignal.timeout(8000)});
    if (response.ok) config = await response.json();
  } catch {}
  // The public wallet URL stays canonical. Browser reads use the same-origin observer route.
  const marketHost=config?.marketSite===location.origin;
  const browserRpc = config?.explorer === location.origin || marketHost ? location.origin + '/rpc' : config?.rpcUrl;
  rpc = config && client({...config, rpcUrl:browserRpc});
  network = config ? inspectNetwork(config, rpc).then((value) => ({value}), (error) => ({error})) :
    Promise.resolve({error: new Error('Network configuration is unavailable.')});

  const [, route, argument, tokenId] = location.pathname.split('/');
  const editionContext={config,rpc,el,link,page,content,notice,details,field,button,verifiedView,gitaRecord};
  if (marketHost) {
    const nav=document.querySelector('.masthead nav');
    nav.replaceChildren(link('Market','/'),link('Mint NFT','/#mint'),link('Satya Scan',config.explorer),
      link('Bhagavad Gītā',config.explorer+'/gita'));
    const brand=document.querySelector('.brand span');
    brand.replaceChildren(el('b','युगल'),' Yugala NFT');
  }
  if (!route && marketHost) editionRoute('market',editionContext);
  else if (!route) showHome();
  else if (route === 'blocks') { page('Blocks'); verifiedView(content(), listBlocks); }
  else if (route === 'txs') showTransactions();
  else if (route === 'network') showNetwork();
  else if (route === 'block' && argument) showBlock(argument);
  else if (route === 'tx' && argument) showTx(argument);
  else if (route === 'address' && argument) showAddress(argument);
  else if (route === 'token' && argument) showToken(tokenId ? argument : null, tokenId || argument);
  else if (route === 'registry') showRegistry();
  else if (route === 'record' && same(argument,gitaRecord)) editionRoute('verify',editionContext);
  else if (route === 'record' && argument) showRecord(argument);
  else if (route === 'gita' || route === 'market') editionRoute(route,editionContext);
  else if (route === 'verify') {
    const query=new URLSearchParams(location.search);
    if (query.has('tx')) showProof();
    else editionRoute('verify',editionContext);
  }
  else if (route === 'proof') showProof();
  else if (route === 'publish') showPublish();
  else { page('Page not found'); content().append(link('Back to explorer', '/')); }
}
start();
