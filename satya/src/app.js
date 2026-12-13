import {commerceRoute} from './commerce-pages.js';
import {
  formatVrCalendarFull, formatVrCalendarShort, formatVrDateShort, formatVrTimestamp,
} from './vrTime.js';
import {showVerseProof} from './verse-proof.js';
import {editionRoute} from './edition-pages.js';
import {
  marketAbi, sendWalletTransaction, viewCall, walletAccount, zeroFeeNetwork,
} from './edition.js';
import {lakshmiRoute} from './scripture-publication.js';
import {
  erc721Meta, fetchMetadata, findRecordPublishTx, loadAllRegistryRecords, loadEditionAsset,
  loadOnChainNfts, renderVerifiedSourceSection, resolveContentUrl,
} from './onchain-catalog.js';
import './style.css';
import {needsProvenance, verifyProvenance} from './metadata.js';
import {
  addOrSwitch, client, formatEther, getAddress, inspectNetwork, isAddress, isHash, kinds, readRegistry, registryCall,
  registryInterface, same, sha256, toQuantity, toSafeUrl, Unverified, verifiedTransaction, verifyPublication, ZeroHash,
} from './chain.js';
import {AbiCoder, keccak256, parseEther} from 'ethers';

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
const timestamp = (quantity) => formatVrTimestamp(quantity);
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
  const fullVr=formatVrTimestamp(quantity);
  const time=el('time',fullVr);
  time.dateTime=date.toISOString();
  if (short) {
    const minutes=Math.max(0,Math.floor((Date.now()-date.getTime())/60000));
    time.textContent=minutes<1 ? 'Just now' : minutes<60 ? minutes+' min ago' : formatVrDateShort(quantity);
    time.title=fullVr;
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
  const heritage = content('Published Heritage & NFTs');
  const blocks = content('Latest blocks');
  const transactions = content('Latest transactions');
  main.append(heritage, blocks, transactions);
  heritage.classList.add('overview-heritage');
  blocks.classList.add('overview-blocks');
  transactions.classList.add('overview-transactions');
  verifiedView(heritage, (_, section) => listRecentHeritage(section));
  verifiedView(blocks, (identity, section) => listBlocks(identity, section, 6));
  verifiedView(transactions, (_, section) => listTransactions(section, null, 6));
}

async function listRecentHeritage(section) {
  await readRegistry(config, rpc);
  const [{items: nfts, registryRecords}, editionAsset] = await Promise.all([
    loadOnChainNfts(config, rpc),
    loadEditionAsset(config, rpc),
  ]);
  const nftByRecord = new Map(nfts.filter((n) => n.recordId).map((n) => [n.recordId.toLowerCase(), n]));
  const list = el('ul', null, 'heritage-list');

  if (editionAsset) {
    const editionNft = nfts.find((n) => n.category === 'edition');
    const card = el('li', null, 'heritage-item');
    const imgUrl = resolveContentUrl(editionAsset.metadata?.image || '');
    const thumb = imgUrl ? el('img', null, 'heritage-thumb') : el('div', 'Scripture', 'heritage-thumb empty');
    if (imgUrl) { thumb.src = imgUrl; thumb.alt = editionAsset.metadata?.name || 'Edition cover'; thumb.loading = 'lazy'; }
    const info = el('div');
    info.append(el('span', 'Scripture Edition', 'badge'), el('span', 'ERC‑721 NFT', 'badge nft'));
    const heading = el('div');
    heading.append(link(editionAsset.metadata?.name || 'Śrīmad Bhagavad Gītā · Yugala', editionNft ? editionNft.tokenPath : '/gita'));
    info.append(heading);
    info.append(el('p', `SHA-256 ${editionAsset.editionSha.slice(0, 14)}…`, 'meta-line'));
    const links = el('div', null, 'link-row');
    links.append(link('Open NFT', `/token/${editionAsset.contract}/1`), link('Read edition', '/gita'));
    info.append(links);
    card.append(thumb, info);
    list.append(card);
  }

  for (const {id, kind, record} of registryRecords.slice(0, 8)) {
    const nft = nftByRecord.get(id.toLowerCase());
    const meta = nft ? null : await fetchMetadata(record.metadataUri);
    const imgUrl = nft?.imageUrl || resolveContentUrl(meta?.image || (Number(kind) === 2 ? record.contentUri : ''));
    const card = el('li', null, 'heritage-item');
    const thumb = imgUrl ? el('img', null, 'heritage-thumb') : el('div', kinds[kind], 'heritage-thumb empty');
    if (imgUrl) { thumb.src = imgUrl; thumb.alt = record.title; thumb.loading = 'lazy'; }
    const info = el('div');
    info.append(el('span', kinds[kind], 'badge'));
    if (record.hasNft) info.append(el('span', 'ERC‑721 NFT', 'badge nft'));
    const heading = el('div');
    heading.append(link(record.title, '/record/' + id));
    info.append(heading);
    info.append(el('p', `${timestamp(record.publishedAt)} · SHA-256 ${record.contentSha256.slice(0, 14)}…`, 'meta-line'));
    const links = el('div', null, 'link-row');
    links.append(link('Verify & read', '/record/' + id));
    if (record.hasNft) links.append(link('View NFT', '/token/' + BigInt(id).toString()));
    info.append(links);
    card.append(thumb, info);
    list.append(card);
  }

  if (!list.childElementCount) return notice(section, 'No on-chain publications found yet.');
  section.append(list);
  const more = el('div', null, 'link-row');
  more.append(link('Browse full Heritage Registry', '/registry'), link('Explore NFT Gallery & Market', '/market'));
  section.append(more);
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
  page('Heritage token', '#' + query);
  const section = content();
  if (!/^\d{1,78}$/.test(query) || BigInt(query) >= 2n ** 256n) return notice(section, 'Invalid NFT token ID.', true);
  if (contract && !isAddress(contract)) return notice(section, 'Invalid NFT contract address.', true);
  verifiedView(section, async () => {
    await readRegistry(config, rpc);
    const collectionAddress = contract ? getAddress(contract.toLowerCase()) : config.registry;
    const isRegistry = same(collectionAddress, config.registry);
    const recordId = isRegistry ? '0x' + BigInt(query).toString(16).padStart(64, '0') : null;
    const record = isRegistry ? await registryRecord(recordId) : null;
    if (isRegistry && !record?.hasNft) return notice(section, 'That NFT does not exist in the heritage registry.');

    const [[owner], [uri], [colName]] = await Promise.all([
      viewCall(rpc, erc721Meta, collectionAddress, 'ownerOf', [query]).catch(() => [null]),
      viewCall(rpc, erc721Meta, collectionAddress, 'tokenURI', [query]).catch(() => ['']),
      viewCall(rpc, erc721Meta, collectionAddress, 'name').catch(() => ['ERC‑721 Token']),
    ]);
    if (!owner) return notice(section, 'This token could not be found on KasturiChain.');
    if (record && uri !== record.metadataUri) throw new Unverified('The token metadata differs from the registry record.');

    const metadata = await fetchMetadata(uri);
    const imgUrl = resolveContentUrl(metadata?.image || (record ? record.contentUri : ''));

    const layout = el('div', null, 'token-layout');
    if (imgUrl) {
      const fig = el('figure', null, 'edition-art');
      const img = el('img', null, 'edition-cover');
      img.src = imgUrl;
      img.alt = metadata?.name || record?.title || `${colName} #${query}`;
      fig.append(img);
      const extUrl = toSafeUrl(metadata?.external_url || '');
      if (extUrl) fig.append(link('Open linked scripture / item', extUrl));
      layout.append(fig);
    }

    const body = el('div');
    body.append(el('h2', metadata?.name || record?.title || `${colName} #${query}`));
    if (metadata?.description) body.append(el('p', metadata.description));
    details(body, [
      ['Collection', `${colName} (${collectionAddress})`],
      ['Contract', addressLink(collectionAddress)],
      ['Token ID', query],
      ['Current owner', addressLink(owner)],
      ['Token metadata URI', toSafeUrl(uri) && link(uri, resolveContentUrl(uri) || toSafeUrl(uri))],
      ['Source record', recordId && link(recordId, '/record/' + recordId)],
    ]);

    if (isAddress(config.market)) {
      const [listingId] = await viewCall(rpc, marketAbi, config.market, 'currentListing', [collectionAddress, query]).catch(() => [0n]);
      if (listingId > 0n) {
        const [col, tok, seller, price, state] = await viewCall(rpc, marketAbi, config.market, 'listings', [listingId]);
        if (state === 1n && same(col, collectionAddress) && tok === BigInt(query) && same(seller, owner)) {
          notice(body, `Listed for sale on Yugala Market: ${formatEther(price)} ${config.symbol}`);
          const actionRow = el('div', null, 'market-actions');
          const buyBtn = el('button', `Buy for ${formatEther(price)} ${config.symbol}`);
          const cancelBtn = el('button', 'Cancel listing', 'secondary');
          const status = el('p', null, 'form-status');
          status.setAttribute('role', 'status');
          buyBtn.addEventListener('click', () => {
            buyBtn.disabled = true;
            void (async () => {
              try {
                const wallet = await walletAccount(config);
                const hash = await sendWalletTransaction(config, rpc, wallet, {
                  from: wallet.account, to: config.market,
                  data: marketAbi.encodeFunctionData('buy', [listingId]),
                  value: toQuantity(price), chainId: toQuantity(config.chainId),
                });
                status.replaceChildren('Purchase submitted. ', txLink(hash));
              } catch (e) { status.textContent = e?.shortMessage || e?.message || 'Purchase failed.'; }
              finally { buyBtn.disabled = false; }
            })();
          });
          cancelBtn.addEventListener('click', () => {
            cancelBtn.disabled = true;
            void (async () => {
              try {
                const wallet = await walletAccount(config, seller);
                const hash = await sendWalletTransaction(config, rpc, wallet, {
                  from: wallet.account, to: config.market,
                  data: marketAbi.encodeFunctionData('cancel', [listingId]), chainId: toQuantity(config.chainId),
                });
                status.replaceChildren('Cancellation submitted. ', txLink(hash));
              } catch (e) { status.textContent = e?.shortMessage || e?.message || 'Cancellation failed.'; }
              finally { cancelBtn.disabled = false; }
            })();
          });
          actionRow.append(buyBtn, cancelBtn);
          body.append(actionRow, status);
        }
      } else {
        body.append(link('List or trade on Yugala NFT Market', '/market#sell'));
      }
    }

    layout.append(body);
    section.append(layout);
    if (record) renderRecord(section, recordId, record, metadata);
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

async function showDhanaWalletPage() {
  page('Dhana Wallet · धना', 'Manage NILA and Satya collectibles on KasturiChain Mantra.');
  const section = content();
  const web = el('div', null, 'box');
  const open = link('Open Dhana Wallet', '/dhana-web/');
  open.className = 'btn';
  web.append(el('h2', 'Web wallet'),
    el('p', 'Create or import encrypted accounts, review transfers before signing, and track activity.'), open,
    link('Legacy wallet migration', '/dhana-web/#migrate'));
  const install = el('div', null, 'box');
  const downloads = el('div', null, 'link-row');
  for (const [title, name] of [['Chrome, Edge and Brave', 'dhana-wallet-extension.zip'], ['Firefox', 'dhana-wallet-firefox.zip']]) {
    const download = link(title, '/downloads/' + name + '?v=1.3.0');
    download.download = name;
    download.className = 'btn';
    downloads.append(download);
  }
  const instructions = el('details');
  instructions.append(el('summary', 'Install the unpacked extension'),
    el('p', 'Extract the ZIP. In Chromium browsers, enable Developer mode on chrome://extensions and choose Load unpacked. In Firefox, choose Load Temporary Add-on in about:debugging and select manifest.json.'));
  const connect = el('button', 'Connect Dhana', 'btn');
  const status = el('p', '', 'meta-line');
  status.setAttribute('role', 'status');
  connect.addEventListener('click', async () => {
    try {
      if (!window.dhana) throw new Error('Open Dhana Wallet or install the browser extension to connect.');
      const account = await window.dhana.connect();
      status.textContent = `Connected · ${account.address} · ${formatMantraNila(account.balance)}`;
    } catch (error) { status.textContent = error.message; }
  });
  install.append(el('h2', 'Browser extension'), downloads, instructions, connect, status, link('Privacy policy', '/wallet/privacy'));
  section.append(web, install);
}

async function showDhanaPrivacyPage() {
  page('Dhana Wallet · Privacy Policy', 'Privacy policy for Dhana Wallet on KasturiChain Mantra.');
  const section = content();
  const box = el('div', null, 'box');
  box.append(
    el('h2', 'Dhana Wallet (धना) Privacy Policy'),
    el('p', 'Effective from Viśākhā Sakhī Saṁvat VR 5254 · Registry: https://satya.yugala.org/wallet'),
    el('h3', '1. Zero Data Collection & Local-Only Keys'),
    el('p', 'Dhana Wallet generates and stores your cryptographic keys (Ed25519 + NIST FIPS 204 ML-DSA-65) strictly inside your browser. Your encrypted keystore (AES-256-GCM with scrypt KDF) and unlocked session keys are never transmitted to Yugala, KasturiChain, or any third-party server.'),
    el('h3', '2. Legacy 0x Migration'),
    el('p', 'Your existing Ethereum wallet signs the EIP-712 migration request. Dhana receives the public legacy address and signature and can submit the claim after you review it.'),
    el('h3', '3. Permissions Usage'),
    el('p', 'The extension stores encrypted vaults, the active public address, connected-site permissions and your RPC settings in browser storage. Unlocking is temporary. A site receives your account only after you approve connection, and you can revoke it in Settings.'),
    el('h3', '4. No Analytics, Ads, or Tracking'),
    el('p', 'Dhana Wallet contains zero telemetry, analytics SDKs, cookies, third-party trackers, or remote code execution.'),
    link('Back to Dhana Wallet', '/wallet')
  );
  section.append(box);
}

function formatMantraNila(weiStr) {
  if (!weiStr) return '—';
  const [whole, dec = ''] = formatEther(BigInt(weiStr)).split('.');
  const trim = dec.slice(0, 6).replace(/0+$/, '');
  return `${whole}${trim ? '.' + trim : ''} NILA`;
}

async function showMantraRegistry() {
  page('Satya on Mantra (Post-Quantum Mainnet)', 'Live block & transaction explorer, Proof of Ṛta public mining hub, and full scripture editions stored inside KasturiChain Mantra v3.');
  const api = '/mantra-api/v1';
  const read = async path => {
    const response = await fetch(api + path, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  };

  const summarySec = content();
  const explorerSec = content('Mantra v4 Live Explorer');
  const recentTxSec = content('Recent Transactions');
  const recentBlkSec = content('Recent Blocks');
  const mineSec = content('Proof of Ṛta · Public Mining Kit');
  const archNodeSec = content('Independent Verification Node & Research Docs');
  const recordsSec = content('Satya Heritage Records & On-Chain Editions');

  const searchForm = el('form', null, 'lookup');
  const qInput = field(searchForm, 'Search निल१… address, 64-hex Tx ID, or block height', 'q', 'text', true);
  qInput.placeholder = 'निल१... or 64-hex Tx ID or block height';
  button(searchForm, 'Lookup');
  const resultBox = el('div');
  explorerSec.append(searchForm, resultBox);

  const mkLink = (label, qVal) => {
    const a = el('a', label);
    a.href = `/mantra?q=${encodeURIComponent(qVal)}`;
    a.title = String(qVal);
    a.addEventListener('click', ev => {
      ev.preventDefault();
      qInput.value = String(qVal);
      history.replaceState(null, '', `/mantra?q=${encodeURIComponent(qVal)}`);
      runLookup(String(qVal));
    });
    return a;
  };

  const renderTxTable = (target, entries) => {
    target.replaceChildren();
    if (!entries.length) {
      notice(target, 'No indexed transactions match yet.');
      return;
    }
    const wrap = el('div', null, 'table-scroll');
    const tbl = el('table', null, 'data-grid');
    tbl.innerHTML = '<thead><tr><th>Block</th><th>VR Time</th><th>Kind</th><th>Sender</th><th>To / Detail</th><th>Amount</th><th>Status</th><th>Tx ID</th></tr></thead>';
    const tb = el('tbody');
    for (const tx of entries) {
      const tr = el('tr');
      const blkTd = el('td');
      blkTd.append(mkLink(`#${number(tx.height)}`, tx.height));
      const vrTd = el('td', tx.vrCalendar ? formatVrCalendarShort(tx.vrCalendar) : '—');
      const kindTd = el('td');
      kindTd.append(el('span', tx.kind, 'badge'));
      const fromTd = el('td');
      fromTd.append(mkLink(compact(tx.sender), tx.sender));
      const toTd = el('td');
      if (tx.to) toTd.append(mkLink(compact(tx.to), tx.to));
      else if (tx.legacyAddress) toTd.textContent = `Claim ${tx.legacyAddress.slice(0, 10)}…`;
      else if (tx.editionId) toTd.textContent = `Edition ${tx.editionId.slice(0, 10)}…`;
      else if (tx.tokenId) toTd.textContent = `NFT #${tx.tokenId.slice(0, 10)}…`;
      else toTd.textContent = '—';
      const amtTd = el('td', tx.amount ? formatMantraNila(tx.amount) : (tx.nfts ? `${tx.nfts} NFT(s)` : '—'));
      const okTd = el('td', tx.ok ? 'Finalized' : (tx.code || 'Rejected'));
      const idTd = el('td');
      idTd.append(mkLink(tx.id.slice(0, 14) + '…', tx.id));
      tr.append(blkTd, vrTd, kindTd, fromTd, toTd, amtTd, okTd, idTd);
      tb.append(tr);
    }
    tbl.append(tb);
    wrap.append(tbl);
    target.append(wrap);
  };

  let allNfts = [];
  let rtaState = null;

  async function runLookup(rawQuery) {
    const q = (rawQuery || '').trim();
    resultBox.replaceChildren();
    if (!q) return;
    resultBox.append(el('p', 'Searching Mantra v3 state…', 'notice'));
    try {
      resultBox.replaceChildren();
      if (/^निल१[0-9a-f]{64}$/.test(q)) {
        const [acc, hist] = await Promise.all([
          read(`/account?address=${encodeURIComponent(q)}`),
          read(`/history?address=${encodeURIComponent(q)}&limit=50`).catch(() => ({ entries: [] })),
        ]);
        const ownedNfts = allNfts.filter(([, n]) => n.owner === q);
        const bondInfo = (rtaState?.miners || []).find(([addr]) => addr === q)?.[1];
        resultBox.append(el('h3', 'Account Overview'));
        details(resultBox, [
          ['Address', q],
          ['Liquid Balance', formatMantraNila(acc.balance || '0')],
          ['Nonce', String(acc.nonce ?? '0')],
          ['Proof of Ṛta Bond', bondInfo ? `${formatMantraNila(bondInfo.bond)}${bondInfo.frozen ? ' (Frozen)' : ' (Active)'}` : 'None'],
          ['Owned Satya NFTs', String(ownedNfts.length)],
        ]);
        const txWrap = el('div');
        renderTxTable(txWrap, hist.entries || []);
        resultBox.append(el('h3', `Address Transactions (${(hist.entries || []).length})`), txWrap);
      } else if (/^(0|[1-9][0-9]{0,14})$/.test(q)) {
        const data = await read(`/block?height=${encodeURIComponent(q)}`);
        const b = data.block;
        resultBox.append(el('h3', `Block #${number(b.height)}`));
        const blockRows = [
          ['Height', `#${number(b.height)}`],
          ...(b.vrCalendar ? [
            ['Viśākhā Sakhī Saṁvat', formatVrCalendarFull(b.vrCalendar)],
            ['Astronomical Proof (SHA-256)', b.vrCalendar.proofSha256],
          ] : []),
          ['Block Hash', b.hash],
          ['Parent Hash', b.parent],
          ['State Root', b.root],
          ['Receipt Root', b.receiptRoot],
          ['Transaction Root', b.transactionRoot],
          ['Transactions', String(b.txCount)],
        ];
        details(resultBox, blockRows);
        const txWrap = el('div');
        renderTxTable(txWrap, data.transactions || []);
        resultBox.append(txWrap);
      } else if (/^(0x)?[0-9a-fA-F]{64}$/.test(q)) {
        const cleanId = q.toLowerCase().replace(/^0x/, '');
        const data = await read(`/tx?id=${cleanId}`);
        const tx = data.transaction;
        const rec = data.receipt;
        resultBox.append(el('h3', 'Transaction Details'));
        const rows = [
          ['Tx ID', cleanId],
          ['Status', rec?.status || (tx?.ok ? 'finalized' : 'unknown')],
        ];
        if (rec?.height || tx?.height) rows.push(['Block Height', mkLink(`#${number(rec?.height || tx.height)}`, rec?.height || tx.height)]);
        if (tx?.vrCalendar) rows.push(['Viśākhā Sakhī Saṁvat', formatVrCalendarFull(tx.vrCalendar)]);
        if (tx?.kind) rows.push(['Operation', tx.kind]);
        if (tx?.sender) rows.push(['Sender', mkLink(tx.sender, tx.sender)]);
        if (tx?.to) rows.push(['Recipient', mkLink(tx.to, tx.to)]);
        if (tx?.amount) rows.push(['Amount', formatMantraNila(tx.amount)]);
        if (tx?.legacyAddress) rows.push(['Legacy 0x Source', tx.legacyAddress]);
        if (tx?.editionId) rows.push(['Edition ID', tx.editionId]);
        if (tx?.tokenId) rows.push(['Satya NFT ID', tx.tokenId]);
        if (rec?.code) rows.push(['Receipt Code', rec.code]);
        details(resultBox, rows);
      } else {
        notice(resultBox, 'Enter a valid निल१... address, a 64-hex Transaction ID, or a numeric block height.', true);
      }
    } catch (err) {
      resultBox.replaceChildren();
      notice(resultBox, `Lookup failed: ${err.message}`, true);
    }
  }

  searchForm.addEventListener('submit', ev => {
    ev.preventDefault();
    const val = qInput.value.trim();
    if (!val) return;
    history.replaceState(null, '', `/mantra?q=${encodeURIComponent(val)}`);
    runLookup(val);
  });

  async function refreshDashboard() {
    const [status, catalog, rtaData, nftData, pendingData, peersData, recTxs, recBlks, vrNow] = await Promise.all([
      read('/status'),
      read('/satya/records'),
      read('/rta').catch(() => ({ rta: null })),
      read('/nfts').catch(() => ({ nfts: [] })),
      read('/legacy-pending').catch(() => ({ legacyPending: null })),
      read('/peers').catch(() => null),
      read('/history/recent?limit=15').catch(() => ({ entries: [] })),
      read('/blocks/recent?limit=12').catch(() => ({ blocks: [] })),
      read('/vr/now').catch(() => null),
    ]);
    if (status.name !== 'Mantra' || !['2', '3', '4', '5'].includes(status.version) || !Array.isArray(catalog.records)) {
      throw new Error('The Mantra node has not activated the Satya v2–v5 registry.');
    }
    allNfts = Array.isArray(nftData?.nfts) ? nftData.nfts : [];
    rtaState = rtaData?.rta || null;
    const vrSeason = rtaData?.vrSeason || null;

    summarySec.replaceChildren();
    const metaRows = [
      ...(vrNow ? [['Viśākhā Sakhī Saṁvat', formatVrCalendarFull(vrNow)]] : []),
      ['Protocol', `Mantra v${status.version} (${status.mode}, ${status.threshold}/4 BFT · Ed25519 + ML-DSA-65)`],
      ['Native block', mkLink(`#${number(status.height)}`, status.height)],
      ['Network ID', status.network],
      ['State root', status.root],
    ];
    if (peersData) {
      metaRows.push(['Validator broadcast', `${peersData.validatorPeers} peers (${peersData.broadcastMode}) · Index ${peersData.persistentHistory ? 'SQLite WAL' : 'memory'} @ #${number(peersData.syncedHeight)}`]);
    }
    if (rtaState) {
      const seasonNote = vrSeason ? ` · ${vrSeason.ritu} (${vrSeason.ayana}, ${vrSeason.solarMasa})` : '';
      metaRows.push(['Proof of Ṛta epochs', `${rtaState.successfulEpochs} completed · next window #${rtaState.anchor.epoch}${seasonNote} · mined paid: ${formatMantraNila(rtaState.minedPaid)}`]);
    }
    metaRows.push(['Native Satya NFTs', String(allNfts.length)]);
    if (pendingData?.legacyPending) {
      metaRows.push(['Legacy claim cutoff', `Block ${number(pendingData.legacyPending.claimCutoffHeight)} (${pendingData.legacyPending.entries.length} pending)`]);
    }
    details(summarySec, metaRows);
    const refreshBtn = el('button', 'Refresh Live Explorer', 'secondary');
    refreshBtn.type = 'button';
    refreshBtn.addEventListener('click', () => { refreshDashboard().catch(() => {}); });
    const pubLink = link('Publish Scripture Edition (/publish)', '/publish');
    const walLink = link('Open Dhana Wallet (/wallet)', '/wallet');
    summarySec.append(el('div', null, 'link-row'));
    summarySec.lastChild.append(refreshBtn, pubLink, walLink);

    const txHolder = el('div');
    renderTxTable(txHolder, recTxs.entries || []);
    recentTxSec.replaceChildren(el('h2', 'Recent Transactions'), txHolder);

    recentBlkSec.replaceChildren(el('h2', 'Recent Blocks'));
    const blks = recBlks.blocks || [];
    if (!blks.length) {
      notice(recentBlkSec, 'No recent blocks indexed yet.');
    } else {
      const bWrap = el('div', null, 'table-scroll');
      const bTbl = el('table', null, 'data-grid');
      bTbl.innerHTML = '<thead><tr><th>Height</th><th>VR Time</th><th>Tx Count</th><th>Block Hash</th><th>State Root</th></tr></thead>';
      const bTb = el('tbody');
      for (const b of blks) {
        const tr = el('tr');
        const hTd = el('td');
        hTd.append(mkLink(`#${number(b.height)}`, b.height));
        const vrTd = el('td', b.vrCalendar ? formatVrCalendarShort(b.vrCalendar) : '—');
        tr.append(hTd, vrTd, el('td', String(b.txCount)), el('td', b.hash.slice(0, 22) + '…'), el('td', b.root.slice(0, 22) + '…'));
        bTb.append(tr);
      }
      bTbl.append(bTb);
      bWrap.append(bTbl);
      recentBlkSec.append(bWrap);
    }

    mineSec.replaceChildren(
      el('h2', 'Proof of Ṛta · Public Mining Kit'),
      el('p', 'Anyone holding at least 100 NILA PoR bond can solve Akshara 4-chunk Merkle & PoW windows and earn native NILA rewards via multi-peer validator broadcast.')
    );
    details(mineSec, [
      ['RPC / Broadcast Endpoint', 'https://satya.yugala.org/mantra-api (multi-peer BFT fanout)'],
      ['Required Bond', rtaState ? formatMantraNila(rtaState.bondWei) : '100 NILA'],
      ['Akshara Corpus (247 KB)', link('Download akshara-corpus.zip', '/downloads/akshara-corpus.zip?v=1.0.0')],
      ['Miner Source Code', link('GitHub: mantra-v3/panini/rta-miner.cjs', 'https://github.com/yugalasarkar/-kasturisundari-blockchain-/tree/main/mantra-v3')],
      ['CLI Run Command', 'node panini/rta-miner.cjs --node https://satya.yugala.org/mantra-api --key ./key.json --passphrase-file ./key.pass --corpus ./corpus --auto-bond'],
    ]);

    archNodeSec.replaceChildren(
      el('h2', 'Independent Verification Node & Research Docs'),
      el('p', 'Any university, library, or external institution can run an independent verifying Observer Node via Docker to check every Ed25519 + ML-DSA-65 quorum certificate and mirror all on-chain editions locally.')
    );
    details(archNodeSec, [
      ['Docker Observer Kit', link('GitHub: mantra-v3/docker-observer', 'https://github.com/yugalasarkar/-kasturisundari-blockchain-/tree/main/mantra-v3/docker-observer')],
      ['One-Command Launch', 'git clone https://github.com/yugalasarkar/-kasturisundari-blockchain-.git && cd -kasturisundari-blockchain-/mantra-v3/docker-observer && docker compose up -d'],
      ['Verified Bootstrap Checksums', link('SHA256SUMS (journal, policy, edition-seed)', '/downloads/mantra-bootstrap/SHA256SUMS')],
      ['Technical Whitepaper', link('WHITEPAPER.md (Mantra v4 + Kānhā Sitavani v1)', 'https://github.com/yugalasarkar/-kasturisundari-blockchain-/blob/main/mantra-v3/WHITEPAPER.md')],
      ['Grant & Audit Roadmap', link('GRANTS_AND_BUDGET.md (12-Month Plan)', 'https://github.com/yugalasarkar/-kasturisundari-blockchain-/blob/main/mantra-v3/GRANTS_AND_BUDGET.md')],
    ]);

    recordsSec.replaceChildren(
      el('h2', 'Satya Heritage Records & On-Chain Editions'),
      el('p', 'Unlike legacy EVM calldata blobs, Mantra v3 natively chunks UTF-8 scriptures (up to 7 KiB/chunk, 128 MiB max) into consensus state under an incremental binary Merkle accumulator (textRoot) verifiable and downloadable byte-for-byte directly from any Mantra node.')
    );
    const records = el('ol', null, 'heritage-list');
    for (const record of catalog.records) {
      const item = el('li', null, 'heritage-item');
      const info = el('div');
      info.append(el('h3', record.title));
      if (/^[0-9a-f]{64}$/.test(record.nativeEditionId ?? '')) {
        info.append(link('Download complete UTF-8 text from Mantra', api + '/editions/' + record.nativeEditionId + '/text'));
      }
      if (isHash(record.transaction) && /^(0|[1-9][0-9]*)$/.test(record.block ?? '')) {
        const original = el('p');
        original.append(link('Original EVM publication block', '/mantra-history/v1/history/blocks/' + record.block));
        info.append(original);
      }
      item.append(info);
      records.append(item);
    }
    recordsSec.append(records);
  }

  try {
    await refreshDashboard();
    const initialQ = new URLSearchParams(location.search).get('q');
    if (initialQ) {
      qInput.value = initialQ;
      await runLookup(initialQ);
    }
  } catch (error) {
    notice(summarySec, error.message, true);
  }
}

function showRegistry() {
  page('Heritage registry', 'Every scripture, sacred artifact, image, historical record and research work verified on KasturiChain.');
  const section = content();
  verifiedView(section, async () => {
    const publisher = await readRegistry(config, rpc);
    details(section, [['Registry', addressLink(config.registry)], ['Publisher', addressLink(publisher)]]);
    const [records, editionAsset] = await Promise.all([
      loadAllRegistryRecords(config, rpc),
      loadEditionAsset(config, rpc),
    ]);
    const hasEditionInRegistry = editionAsset && records.some(({record}) => same(record.contentSha256, editionAsset.editionSha));
    for (let kind = 0; kind < kinds.length; kind++) {
      const group = content(kinds[kind]);
      const kindRecords = records.filter((entry) => entry.kind === kind);
      const showEdition = kind === 0 && Boolean(editionAsset) && !hasEditionInRegistry;
      if (!kindRecords.length && !showEdition) {
        notice(group, 'No records have been published in this collection yet.');
        continue;
      }
      const list = el('ol', null, 'heritage-list');
      if (showEdition) {
        const item = el('li', null, 'heritage-item');
        const imgUrl = resolveContentUrl(editionAsset.metadata?.image || '');
        const thumb = imgUrl ? el('img', null, 'heritage-thumb') : el('div', 'Scripture', 'heritage-thumb empty');
        if (imgUrl) { thumb.src = imgUrl; thumb.alt = editionAsset.metadata?.name || 'Edition cover'; thumb.loading = 'lazy'; }
        const info = el('div');
        info.append(el('span', 'Scripture Edition', 'badge'), el('span', 'ERC‑721 NFT', 'badge nft'));
        const headRow = el('div');
        headRow.append(link(editionAsset.metadata?.name || 'Śrīmad Bhagavad Gītā · Yugala', `/token/${editionAsset.contract}/1`));
        info.append(headRow, el('p', `SHA-256 ${editionAsset.editionSha.slice(0, 14)}…`, 'meta-line'));
        const rowLinks = el('div', null, 'link-row');
        rowLinks.append(link('Cover NFT', `/token/${editionAsset.contract}/1`), link('Inspect contract', '/address/' + editionAsset.contract), link('Read & verify', '/gita'));
        info.append(rowLinks);
        item.append(thumb, info);
        list.append(item);
      }
      const metas = await Promise.all(kindRecords.map(({record}) => fetchMetadata(record.metadataUri)));
      kindRecords.forEach(({id, record}, index) => {
        const meta = metas[index];
        const imgUrl = resolveContentUrl(meta?.image || (kind === 2 ? record.contentUri : ''));
        const item = el('li', null, 'heritage-item');
        const thumb = imgUrl ? el('img', null, 'heritage-thumb') : el('div', kinds[kind], 'heritage-thumb empty');
        if (imgUrl) { thumb.src = imgUrl; thumb.alt = record.title; thumb.loading = 'lazy'; }
        const info = el('div');
        info.append(el('span', kinds[kind], 'badge'));
        if (record.hasNft) info.append(el('span', 'ERC‑721 NFT', 'badge nft'));
        const headRow = el('div');
        headRow.append(link(record.title, '/record/' + id));
        info.append(headRow, el('p', `${timestamp(record.publishedAt)} · SHA-256 ${record.contentSha256.slice(0, 14)}…`, 'meta-line'));
        const rowLinks = el('div', null, 'link-row');
        rowLinks.append(link('Verify & read', '/record/' + id));
        if (record.hasNft) rowLinks.append(link('View NFT', '/token/' + BigInt(id).toString()));
        const ext = toSafeUrl(meta?.external_url || '');
        if (ext) rowLinks.append(link('External link', ext));
        info.append(rowLinks);
        item.append(thumb, info);
        list.append(item);
      });
      group.append(list);
    }
  });
}

function renderRecord(section, recordId, record, meta = null) {
  const source = resolveContentUrl(record.contentUri) || toSafeUrl(record.contentUri);
  const manifest = resolveContentUrl(record.metadataUri) || toSafeUrl(record.metadataUri);
  const ext = toSafeUrl(meta?.external_url || '');
  details(section, [['Collection', kinds[Number(record.kind)]], ['Record ID', recordId], ['Published at', timestamp(record.publishedAt)],
    ['SHA-256 of source file', record.contentSha256], ['Source', source && link(record.contentUri, source)],
    ['SHA-256 of metadata', record.metadataSha256 !== ZeroHash && record.metadataSha256 !== null ? record.metadataSha256 : null],
    ['Metadata', manifest && link(record.metadataUri, manifest)],
    ['Previous version', record.previousId !== ZeroHash ? link(record.previousId, '/record/' + record.previousId) : null],
    ['NFT token', record.hasNft ? link(BigInt(recordId).toString(), '/token/' + BigInt(recordId).toString()) : null],
    ['Linked website', ext ? link(ext, ext) : null]]);
}

function showRecord(recordId) {
  page('Registry record');
  const section = content();
  if (!isHash(recordId)) return notice(section, 'Invalid registry record identifier.', true);
  verifiedView(section, async ({head}) => {
    await readRegistry(config, rpc);
    const record = await registryRecord(recordId);
    if (!record) return notice(section, 'This edition or record has not been published in the current registry.');
    const [meta, txHash] = await Promise.all([
      fetchMetadata(record.metadataUri),
      findRecordPublishTx(config, rpc, recordId, head),
    ]);
    section.append(el('h2', record.title));
    if (meta?.description) section.append(el('p', meta.description));
    renderRecord(section, recordId, record, meta);
    const links = el('div', null, 'link-row');
    if (txHash) links.append(link('Open publication proof & verification bundle', '/proof?tx=' + txHash));
    if (record.hasNft) links.append(link('Open ERC‑721 NFT page', '/token/' + BigInt(recordId).toString()));
    if (links.childElementCount) section.append(links);
    await renderVerifiedSourceSection(section, record, el, link);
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
    const packageParam = new URLSearchParams(location.search).get('package');
    if (packageParam && /^\/editions\/[a-z0-9._-]+\.json$/i.test(packageParam)) {
      await renderPackagePublisher(section, packageParam, publisher);
    }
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
    const fileDigestNote = el('p', null, 'meta-line');
    form.after(fileDigestNote);
    file.addEventListener('change', () => {
      const f = file.files?.[0];
      if (!f) { fileDigestNote.textContent = ''; return; }
      void f.arrayBuffer().then((buf) => sha256(buf)).then((digest) => {
        fileDigestNote.textContent = `Computed source SHA-256: ${digest}`;
      }).catch(() => { fileDigestNote.textContent = ''; });
    });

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

async function renderPackagePublisher(section, packagePath, publisher) {
  const box = el('div', null, 'edition-summary');
  try {
    const resp = await fetch(packagePath, {cache: 'no-store', signal: AbortSignal.timeout(8000)});
    if (!resp.ok) throw new Error('Release package unavailable.');
    const pkg = await resp.json();
    if (!isHash(pkg.sourceDigest) || !isHash(pkg.coverDigest) || !isHash(pkg.metadataDigest)
        || !pkg.sourceUri?.startsWith('ipfs://') || !pkg.coverUri?.startsWith('ipfs://') || !pkg.metadataUri?.startsWith('ipfs://')) {
      throw new Error('Invalid publication package.');
    }
    const kindCode = Number(pkg.kind ?? 0);
    const scriptureId = keccak256(AbiCoder.defaultAbiCoder().encode(['uint8', 'bytes32'], [kindCode, pkg.sourceDigest]));
    const coverId = keccak256(AbiCoder.defaultAbiCoder().encode(['uint8', 'bytes32'], [2, pkg.coverDigest]));
    const coverTokenId = BigInt(coverId).toString();
    const [sRec, cRec] = await Promise.all([registryRecord(scriptureId), registryRecord(coverId)]);

    const fig = el('figure', null, 'edition-art');
    const img = el('img', null, 'edition-cover');
    img.src = resolveContentUrl(pkg.coverUrl || pkg.coverUri);
    img.alt = pkg.title;
    fig.append(img);
    box.append(fig);

    const copy = el('div');
    copy.append(el('h2', pkg.sanskritTitle ? `${pkg.sanskritTitle} · ${pkg.title}` : pkg.title));
    details(copy, [
      ['Source SHA-256', pkg.sourceDigest],
      ['Cover SHA-256', pkg.coverDigest],
      ['Source URI', pkg.sourceUri],
      ['Cover URI', pkg.coverUri],
      ['Metadata URI', pkg.metadataUri],
      ['Scripture record', link(scriptureId, '/record/' + scriptureId)],
      ['Cover NFT', link(coverTokenId, '/token/' + coverTokenId)],
    ]);

    const statusLine = el('p', null, 'form-status');
    statusLine.setAttribute('role', 'status');
    if (sRec && cRec) {
      notice(copy, 'Already published on KasturiChain with ERC‑721 Cover NFT.');
      const row = el('div', null, 'link-row');
      row.append(link('Open verified text record', '/record/' + scriptureId), link('Open Cover NFT', '/token/' + coverTokenId), link('Heritage Registry', '/registry'));
      copy.append(row);
    } else if (await zeroFeeNetwork(rpc)) {
      notice(copy, !sRec && !cRec ? 'Prepared package ready to sign once with your publisher wallet.' : 'One signature remaining to complete package.');
      const btn = el('button', !sRec ? `Publish ${pkg.title} and mint cover NFT` : 'Mint cover NFT (ERC‑721)');
      copy.append(btn, statusLine);
      btn.addEventListener('click', () => {
        btn.disabled = true;
        statusLine.textContent = 'Verifying SHA-256 digests and wallet…';
        void (async () => {
          try {
            const verifyBytes = async (u, expected, label) => {
              const r = await fetch(resolveContentUrl(u), {cache: 'force-cache', signal: AbortSignal.timeout(300000)});
              if (!r.ok || !same(await sha256(await r.arrayBuffer()), expected)) throw new Error(`${label} SHA-256 verification failed.`);
            };
            const verifyChunked = async (urls, expected, label) => {
              const bufs = await Promise.all(urls.map(async (cu) => {
                const r = await fetch(resolveContentUrl(cu), {cache: 'force-cache', signal: AbortSignal.timeout(180000)});
                if (!r.ok) throw new Error(`${label} chunk download failed.`);
                return new Uint8Array(await r.arrayBuffer());
              }));
              const joined = new Uint8Array(bufs.reduce((n, b) => n + b.byteLength, 0));
              let off = 0;
              for (const b of bufs) { joined.set(b, off); off += b.byteLength; }
              if (!same(await sha256(joined.buffer), expected)) throw new Error(`${label} SHA-256 verification failed.`);
            };
            await Promise.all([
              pkg.sourceChunkUrls?.length
                ? verifyChunked(pkg.sourceChunkUrls, pkg.sourceDigest, 'Source text')
                : verifyBytes(pkg.sourceCacheUrl || pkg.sourceUrl || pkg.sourceUri, pkg.sourceDigest, 'Source text'),
              verifyBytes(pkg.coverUrl || pkg.coverUri, pkg.coverDigest, 'Cover artwork'),
              verifyBytes(pkg.metadataUrl || pkg.metadataUri, pkg.metadataDigest, 'Cover metadata'),
            ]);
            const wallet = await walletAccount(config, publisher);
            const waitTx = async (hash) => {
              for (let i = 0; i < 40; i++) {
                const rc = await rpc('eth_getTransactionReceipt', [hash]);
                if (rc) { if (BigInt(rc.status) !== 1n) throw new Error('Transaction failed on KasturiChain.'); return rc; }
                await new Promise((res) => setTimeout(res, 1500));
              }
              throw new Error('Timed out waiting for block confirmation.');
            };
            let latestTx = null;
            if (!sRec) {
              statusLine.textContent = 'Step 1/2: Confirm Sanskrit text publication in wallet…';
              const sData = registryInterface.encodeFunctionData('publish', [
                kindCode, pkg.sourceDigest, pkg.metadataDigest, ZeroHash, pkg.title, pkg.sourceUri, pkg.metadataUri, false,
              ]);
              latestTx = await sendWalletTransaction(config, rpc, wallet, {
                from: publisher, to: config.registry, data: sData, chainId: toQuantity(config.chainId), gasPrice: '0x0',
              });
              statusLine.replaceChildren('Step 1/2 submitted. Waiting for confirmation… ', txLink(latestTx));
              await waitTx(latestTx);
            }
            if (!cRec) {
              statusLine.textContent = 'Step 2/2: Confirm Cover NFT mint in wallet…';
              const cData = registryInterface.encodeFunctionData('publish', [
                2, pkg.coverDigest, pkg.metadataDigest, ZeroHash, `${pkg.title} · Cover artwork`, pkg.coverUri, pkg.metadataUri, true,
              ]);
              latestTx = await sendWalletTransaction(config, rpc, wallet, {
                from: publisher, to: config.registry, data: cData, chainId: toQuantity(config.chainId), gasPrice: '0x0',
              });
              statusLine.replaceChildren('Step 2/2 submitted. Waiting for confirmation… ', txLink(latestTx));
              await waitTx(latestTx);
            }
            statusLine.replaceChildren('Published on KasturiChain! ', link('Open verified record', '/record/' + scriptureId), ' · ', link('Open Cover NFT', '/token/' + coverTokenId));
            setTimeout(() => location.reload(), 1200);
          } catch (error) {
            statusLine.textContent = error?.shortMessage || error?.message || 'Publication failed.';
            btn.disabled = false;
          }
        })();
      });
    } else {
      notice(copy, 'Zero-fee network mode is required for scripture publication.');
    }
    box.append(copy);
    section.insertBefore(box, section.querySelector('form'));
  } catch (error) {
    notice(section, error.message || 'Could not load package.', true);
  }
}

async function showMantraPublish() {
  page('Publish to KasturiChain Mantra v3', 'Chunk, seal, and publish a full Sanskrit scripture edition and Satya NFT on-chain using your Dhana Wallet (Ed25519 + ML-DSA-65).');
  const section = content();
  const signerLabel = el('span', 'Checking Dhana Wallet…');
  try {
    const res = await fetch('/mantra-api/v1/status', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error('Mantra node unreachable.');
    const st = await res.json();
    details(section, [
      ['Protocol', `Mantra v${st.version} (${st.mode} ${st.threshold}/4)`],
      ['Current block', number(st.height)],
      ['Network ID', st.network],
      ['Signer', signerLabel],
    ]);
  } catch (err) {
    notice(section, err.message || 'Could not reach Mantra v3 node.', true);
  }

  const walletBar = el('div', null, 'link-row');
  const connectBtn = button(walletBar, 'Connect Dhana Wallet');
  const connectStatus = el('span', '', 'meta-line');
  connectStatus.setAttribute('role', 'status');
  walletBar.append(connectStatus);
  section.append(walletBar);

  const syncWalletState = async ({ promptConnect = false } = {}) => {
    if (!window.dhana) {
      signerLabel.textContent = 'Dhana Wallet not detected';
      connectStatus.textContent = 'Install & unlock Dhana Wallet extension, then refresh this page.';
      return null;
    }
    let acct = await window.dhana.getAccount?.().catch(() => null);
    if (!acct?.address && promptConnect) {
      acct = await window.dhana.connect();
    }
    if (acct?.address) {
      signerLabel.textContent = `Dhana Wallet (${acct.address.slice(0, 14)}…)`;
      connectStatus.textContent = `Connected · ${acct.address}`;
      connectBtn.textContent = 'Dhana Connected ✓';
      return acct;
    }
    signerLabel.textContent = 'Dhana Wallet (site not connected to active account)';
    connectStatus.textContent = 'Click "Connect Dhana Wallet" (or Publish below) and approve in the new Dhana popup.';
    connectBtn.textContent = 'Connect Dhana Wallet';
    return null;
  };
  connectBtn.addEventListener('click', () => {
    connectBtn.disabled = true;
    connectStatus.textContent = 'Opening Dhana Wallet connection popup…';
    void syncWalletState({ promptConnect: true }).catch(err => {
      connectStatus.textContent = err?.message || 'Connection rejected.';
    }).finally(() => {
      connectBtn.disabled = false;
    });
  });
  void syncWalletState();

  const form = el('form', null, 'publish-form');
  const title = field(form, 'Edition title (Sanskrit / IAST)', 'title', 'text', true);
  title.maxLength = 240;
  const author = field(form, 'Author / Vedic Śākhā (optional)', 'author', 'text', false);
  author.maxLength = 240;
  const srcFile = field(form, 'Source UTF-8 file (.json / .txt)', 'source', 'file', true);
  const srcUri = field(form, 'Published source URI (https://... or ipfs://...)', 'sourceUri', 'text', true);
  const metaFile = field(form, 'Metadata JSON file', 'metadata', 'file', true);
  metaFile.accept = 'application/json,.json';
  const metaUri = field(form, 'Published metadata URI (https://... or ipfs://...)', 'metadataUri', 'text', true);
  const coverFile = field(form, 'Cover artwork file (optional, sets coverSha256)', 'cover', 'file', false);
  const mintNft = field(form, 'Mint Satya NFT for this edition', 'mintNft', 'checkbox');
  mintNft.checked = true;
  mintNft.parentElement.classList.add('check');
  const status = el('p', null, 'form-status');
  status.setAttribute('role', 'status');
  const submit = button(form, 'Sign & Publish with Dhana Wallet');
  section.append(form, status);

  if (!window.dhana) {
    notice(section, 'Install & unlock Dhana Wallet extension first (or reload this page after installing from /wallet).');
  }

  const u8ToBase64 = u8 => {
    let bin = '';
    for (let i = 0; i < u8.length; i += 0x8000) {
      bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  };

  try {
    const pkgPaths = ['/editions/caitanya-caritamrta-mantra-prepared.json', '/editions/katha-up-mantra-prepared.json', '/editions/rigveda-mantra-prepared.json'];
    const [pkgResponses, recRes] = await Promise.all([
      Promise.all(pkgPaths.map(p => fetch(p, { cache: 'no-store', signal: AbortSignal.timeout(8000) }).catch(() => null))),
      fetch('/mantra-api/v1/satya/records', { cache: 'no-store', signal: AbortSignal.timeout(8000) }).catch(() => null),
    ]);
    const recJson = recRes?.ok ? await recRes.json().catch(() => ({})) : {};
    for (const pkgRes of pkgResponses) {
      if (!pkgRes?.ok) continue;
      const pkg = await pkgRes.json();
      const existing = (recJson.records || []).find(r => same(r.contentSha256, pkg.textRoot) || r.contentUri === pkg.sourceUri);
      const box = el('div', null, 'edition-summary');
      const fig = el('figure', null, 'edition-art');
      const img = el('img', null, 'edition-cover');
      img.src = pkg.coverUrl;
      img.alt = pkg.title;
      fig.append(img);
      box.append(fig);

      const copy = el('div');
      copy.append(el('h2', pkg.sanskritTitle ? `${pkg.sanskritTitle} · ${pkg.title}` : pkg.title));
      details(copy, [
        ['Scope', pkg.scope],
        ['Size & Chunks', `${number(pkg.bytes)} bytes · ${number(pkg.chunks)} chunks`],
        ['Source SHA-256', pkg.sourceDigest],
        ['Text Root', pkg.textRoot],
        ['Source URI', pkg.sourceUri],
        ['Cover URI', pkg.coverUri],
        ['Metadata URI', pkg.metadataUri],
      ]);

      const pkgStatus = el('p', null, 'form-status');
      pkgStatus.setAttribute('role', 'status');
      if (existing) {
        notice(copy, 'Already published on Mantra v4 & recorded in Satya Registry.');
        const row = el('div', null, 'link-row');
        row.append(link('View on Satya Registry', '/mantra'));
        if (existing.nativeEditionId) row.append(link('Read UTF-8 on Mantra', '/mantra-api/v1/editions/' + existing.nativeEditionId + '/text'));
        copy.append(row);
      } else {
        notice(copy, `Prepared package staged — click once to verify SHA-256 & sign with Dhana Wallet (${number(pkg.chunks)} chunks).`);
        const pkgBtn = button(copy, `Publish ${pkg.title} & Mint Satya NFT`);
        copy.append(pkgStatus);
        pkgBtn.addEventListener('click', () => {
          pkgBtn.disabled = true;
          pkgStatus.textContent = 'Fetching & verifying staged source, metadata, and cover SHA-256…';
          void (async () => {
            try {
              if (!window.dhana?.publishEdition) {
                throw new Error('Reload Dhana Wallet extension (v1.1.1+) at chrome://extensions and refresh this page.');
              }
              const existingAcct = await syncWalletState();
              if (!existingAcct?.address) {
                pkgStatus.textContent = 'Step 1/2: Approve site connection in the new Dhana Wallet popup (check Chrome windows / Alt+Tab if hidden)…';
                const connected = await syncWalletState({ promptConnect: true });
                if (!connected?.address) throw new Error('Connect this site to your active Dhana account first.');
              }
              pkgStatus.textContent = 'Fetching & verifying staged source, metadata, and cover SHA-256…';
              const fetchChecked = async (u, expected, label) => {
                const r = await fetch(u, { cache: 'no-store', signal: AbortSignal.timeout(120000) });
                if (!r.ok) throw new Error(`Failed to load staged ${label}.`);
                const buf = new Uint8Array(await r.arrayBuffer());
                const digest = await sha256(buf);
                if (!same(digest, expected)) throw new Error(`${label} SHA-256 mismatch.`);
                return { buf, digest };
              };
              const [src, meta, cov] = await Promise.all([
                fetchChecked(pkg.sourceUrl, pkg.sourceDigest, 'Source JSON'),
                fetchChecked(pkg.metadataUrl, pkg.metadataDigest, 'Metadata JSON'),
                fetchChecked(pkg.coverUrl, pkg.coverDigest, 'Cover artwork'),
              ]);
              pkgStatus.textContent = 'Verified! Approve in the NEW Dhana Wallet popup window (check Alt+Tab / Chrome windows if hidden) & wait for chunk upload…';
              const res = await window.dhana.publishEdition({
                title: pkg.title,
                author: pkg.author || '',
                sourceBytesBase64: u8ToBase64(src.buf),
                metadataSha256: meta.digest,
                sourceUri: pkg.sourceUri,
                metadataUri: pkg.metadataUri,
                coverSha256: cov.digest,
                mintNft: pkg.mintNft !== false,
              });
              pkgStatus.replaceChildren(
                `Published on Mantra v4 at block #${res.publishHeight}! Edition: ${res.editionId.slice(0, 16)}… · Record: ${res.satyaRecordId?.slice(0, 16) || ''}… · `,
                link('View on Satya Registry', '/mantra')
              );
              pkgBtn.textContent = 'Published ✓';
            } catch (err) {
              pkgStatus.textContent = err?.message || 'Publication failed.';
              pkgBtn.disabled = false;
            }
          })();
        });
      }
      box.append(copy);
      section.insertBefore(box, form);
    }
  } catch {}

  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    submit.disabled = true;
    status.textContent = 'Preparing edition & opening Dhana Wallet approval…';
    try {
      if (!window.dhana?.publishEdition) {
        throw new Error('Update Dhana Wallet extension to v1.0.5+ and reload this page.');
      }
      const existingAcct = await syncWalletState();
      if (!existingAcct?.address) {
        status.textContent = 'Step 1/2: Approve site connection in the new Dhana Wallet popup (check Chrome windows / Alt+Tab if hidden)…';
        const connected = await syncWalletState({ promptConnect: true });
        if (!connected?.address) throw new Error('Connect this site to your active Dhana account first.');
      }
      status.textContent = 'Approve publish in the NEW Dhana Wallet popup window (check Alt+Tab / Chrome windows if hidden)…';
      const sUri = srcUri.value.trim();
      const mUri = metaUri.value.trim();
      if (!toSafeUrl(sUri) || !toSafeUrl(mUri)) throw new Error('Enter valid https:// or ipfs:// URIs.');
      const sBuf = new Uint8Array(await srcFile.files[0].arrayBuffer());
      const mBuf = await metaFile.files[0].arrayBuffer();
      const metadataSha256 = await sha256(mBuf);
      const coverSha256 = coverFile.files?.[0] ? await sha256(await coverFile.files[0].arrayBuffer()) : null;

      const res = await window.dhana.publishEdition({
        title: title.value.trim(),
        author: author.value.trim(),
        sourceBytesBase64: u8ToBase64(sBuf),
        metadataSha256,
        sourceUri: sUri,
        metadataUri: mUri,
        coverSha256,
        mintNft: Boolean(mintNft.checked),
      });
      status.replaceChildren(
        `Published on Mantra v3 at block #${res.publishHeight}! Edition: ${res.editionId.slice(0, 16)}… · `,
        link('View on Satya Registry', '/mantra')
      );
    } catch (err) {
      status.textContent = err.message || 'Publication failed.';
    } finally {
      submit.disabled = false;
    }
  });
}

async function start() {
  const cleanPath = location.pathname.replace(/\/$/, '');

  if (cleanPath === '/wallet/privacy') {
    await showDhanaPrivacyPage();
    return;
  }
  if (cleanPath === '/wallet') {
    await showDhanaWalletPage();
    return;
  }
  if (cleanPath === '/publish') {
    await showMantraPublish();
    return;
  }
  if (cleanPath === '/mantra' || cleanPath === '' || cleanPath === '/registry') {
    let isMarket = false;
    try {
      const response = await fetch('/network.json', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
      if (response.ok) {
        config = await response.json();
        isMarket = config?.marketSite === location.origin;
      }
    } catch {}
    if (!isMarket) {
      await showMantraRegistry();
      return;
    }
  }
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

  const [, route, argument, tokenId, chapter, verse, ...rest] = location.pathname.replace(/\/$/, '').split('/');
  const editionContext={config,rpc,el,link,page,content,notice,details,field,button,verifiedView,gitaRecord};
  if (marketHost) {
    const nav=document.querySelector('.masthead nav');
    nav.replaceChildren(link('NFT Gallery','/'),link('Mint NFT','/#mint'),link('Sell NFT','/#sell'),
      link('Heritage Registry',config.explorer+'/registry'),link('Satya Scan',config.explorer));
    const brand=document.querySelector('.brand span');
    brand.replaceChildren(el('b','युगल'),' Yugala NFT');
  }
  if (!route && marketHost) editionRoute('market',editionContext);
  else if (!route) showHome();
  else if (route === 'blocks') { page('Blocks'); verifiedView(content(), listBlocks); }
  else if (route === 'txs') showTransactions();
  else if (route === 'network') showNetwork();
  else if (['pay','ai-services','developers','status'].includes(route)) commerceRoute(route,editionContext,argument);
  else if (route === 'block' && argument) showBlock(argument);
  else if (route === 'tx' && argument) showTx(argument);
  else if (route === 'address' && argument) showAddress(argument);
  else if (route === 'token' && argument) showToken(tokenId ? argument : null, tokenId || argument);
  else if (route === 'registry') showRegistry();
  else if (route === 'record' && same(argument,gitaRecord)) editionRoute('verify',editionContext);
  else if (route === 'record' && argument) showRecord(argument);
  else if (route === 'gita' && argument === 'edition') showVerseProof(editionContext, tokenId, chapter, verse, rest);
  else if (route === 'lakshmi-tantram') lakshmiRoute(editionContext);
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
