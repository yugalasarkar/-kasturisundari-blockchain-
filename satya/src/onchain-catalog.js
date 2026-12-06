import {Interface} from 'ethers';
import {
  isAddress, isHash, kinds, registryCall, registryInterface, same, sha256, toQuantity, toSafeUrl,
} from './chain.js';
import {collectiblesAbi, editionAbi, marketAbi, viewCall} from './edition.js';

const RECORD_TOPIC = registryInterface.getEvent('RecordPublished').topicHash;
const erc721Meta = new Interface([
  'function name() view returns (string)',
  'function ownerOf(uint256) view returns (address)',
  'function tokenURI(uint256) view returns (string)',
  'function getApproved(uint256) view returns (address)',
  'function isApprovedForAll(address,address) view returns (bool)',
  'function approve(address,uint256)',
]);

export {erc721Meta};

/** Convert an ipfs://, root-relative, or https:// reference into a browser-fetchable URL. */
export function resolveContentUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const trimmed = value.trim();
  if (/^\/(?!\/)[^?#\s\\]+$/.test(trimmed) && !trimmed.includes('..')) {
    return trimmed;
  }
  if (trimmed.startsWith('ipfs://')) {
    const path = trimmed.slice(7).replace(/^\/+/, '');
    if (!path || path.includes('..') || /[?#\s\\]/.test(path)) return null;
    return '/ipfs/' + path;
  }
  return toSafeUrl(trimmed);
}

/** Decode data:application/json;base64,... or fetch JSON metadata from IPFS/HTTPS. */
export async function fetchMetadata(uri) {
  if (typeof uri !== 'string' || !uri.trim()) return null;
  const trimmed = uri.trim();
  if (trimmed.startsWith('data:application/json;base64,')) {
    try {
      const bin = atob(trimmed.slice('data:application/json;base64,'.length));
      const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
      return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
    } catch {
      return null;
    }
  }
  const url = resolveContentUrl(trimmed);
  if (!url) return null;
  try {
    const response = await fetch(url, {cache: 'force-cache', signal: AbortSignal.timeout(8000)});
    if (!response.ok) return null;
    const json = await response.json();
    return json && typeof json === 'object' && !Array.isArray(json) ? json : null;
  } catch {
    return null;
  }
}

/** Find the RecordPublished transaction hash for a registry ID without exceeding RPC block range limits. */
export async function findRecordPublishTx(config, rpc, id, head) {
  if (config.registryBlock == null || !head?.number) return null;
  const minBlock = BigInt(config.registryBlock);
  let to = BigInt(head.number);
  while (to >= minBlock) {
    const from = to > minBlock + 4000n ? to - 4000n : minBlock;
    const logs = await rpc('eth_getLogs', [{
      address: config.registry,
      topics: [RECORD_TOPIC, id],
      fromBlock: toQuantity(from),
      toBlock: toQuantity(to),
    }]).catch(() => null);
    if (logs?.length) return logs[logs.length - 1].transactionHash;
    if (from === minBlock) break;
    to = from - 1n;
  }
  return null;
}

/** Load every published heritage record dynamically across all YugalaRegistry categories. */
export async function loadAllRegistryRecords(config, rpc) {
  const counts = await Promise.all(kinds.map((_, kind) => registryCall(config, rpc, 'recordCount', [kind])));
  const idRequests = [];
  for (let kind = 0; kind < kinds.length; kind++) {
    const count = counts[kind][0];
    for (let index = count - 1n; index >= 0n; index--) {
      idRequests.push(registryCall(config, rpc, 'recordAt', [kind, index]).then(([id]) => ({id, kind})));
    }
  }
  const entries = await Promise.all(idRequests);
  const records = await Promise.all(entries.map(async ({id, kind}) => {
    const [record] = await registryCall(config, rpc, 'getRecord', [id]);
    return {id, kind, record};
  }));
  return records.sort((a, b) => Number(b.record.publishedAt - a.record.publishedAt));
}

/** Inspect configured standalone Edition ERC-721 contract dynamically from chain state. */
export async function loadEditionAsset(config, rpc) {
  if (!isAddress(config.edition)) return null;
  try {
    const code = await rpc('eth_getCode', [config.edition, 'latest']);
    if (!code || code === '0x') return null;
    const [[owner], [tokenUri], [editionSha], [coverSha]] = await Promise.all([
      viewCall(rpc, editionAbi, config.edition, 'ownerOf', [1n]),
      viewCall(rpc, editionAbi, config.edition, 'tokenURI', [1n]),
      viewCall(rpc, editionAbi, config.edition, 'editionSha256'),
      viewCall(rpc, editionAbi, config.edition, 'coverSha256'),
    ]);
    const metadata = await fetchMetadata(tokenUri);
    return {
      contract: config.edition,
      tokenId: '1',
      owner,
      tokenUri,
      editionSha,
      coverSha,
      metadata,
      txHash: isHash(config.editionTransaction) ? config.editionTransaction : null,
    };
  } catch {
    return null;
  }
}

/** Check whether a market listing matches current NFT ownership and approval. */
async function isLiveListing(rpc, marketAddress, row) {
  const [nft, token, seller, price, state] = row;
  if (state !== 1n) return false;
  try {
    const [[owner], [approved], [operator]] = await Promise.all([
      viewCall(rpc, erc721Meta, nft, 'ownerOf', [token]),
      viewCall(rpc, erc721Meta, nft, 'getApproved', [token]),
      viewCall(rpc, erc721Meta, nft, 'isApprovedForAll', [seller, marketAddress]),
    ]);
    return same(owner, seller) && (same(approved, marketAddress) || operator === true) && price > 0n;
  } catch {
    return false;
  }
}

/** Load all active ERC-721 listings from YugalaMarket. */
export async function loadActiveMarketListings(config, rpc) {
  if (!isAddress(config.market)) return {byKey: new Map(), listings: []};
  const [count] = await viewCall(rpc, marketAbi, config.market, 'listingCount');
  const ids = [];
  for (let id = count; id >= 1n; id--) ids.push(id);
  const rows = await Promise.all(ids.map(async (id) => ({
    id,
    row: await viewCall(rpc, marketAbi, config.market, 'listings', [id]),
  })));
  const checked = await Promise.all(rows.map(async (entry) => ({
    ...entry,
    active: await isLiveListing(rpc, config.market, entry.row),
  })));
  const byKey = new Map();
  const listings = [];
  for (const {id, row, active} of checked) {
    if (!active) continue;
    const [collection, tokenId, seller, price] = row;
    const item = {listingId: id, collection, tokenId: tokenId.toString(), seller, price};
    byKey.set(`${collection.toLowerCase()}:${item.tokenId}`, item);
    listings.push(item);
  }
  return {byKey, listings};
}

/** Discover every ERC-721 NFT minted across Registry, Edition, Collectibles and active listings. */
export async function loadOnChainNfts(config, rpc) {
  const [registryRecords, editionAsset, marketState, collectiblesCount] = await Promise.all([
    loadAllRegistryRecords(config, rpc).catch(() => []),
    loadEditionAsset(config, rpc).catch(() => null),
    loadActiveMarketListings(config, rpc).catch(() => ({byKey: new Map(), listings: []})),
    isAddress(config.collectibles)
      ? viewCall(rpc, collectiblesAbi, config.collectibles, 'totalMinted').then(([n]) => n).catch(() => 0n)
      : Promise.resolve(0n),
  ]);

  const items = [];
  const seen = new Set();

  // 1. Official Heritage NFTs minted via YugalaRegistry
  const registryNftTasks = registryRecords
    .filter(({record}) => record.hasNft)
    .map(async ({id, kind, record}) => {
      const tokenId = BigInt(id).toString();
      const [[owner], metadata] = await Promise.all([
        registryCall(config, rpc, 'ownerOf', [tokenId]).catch(() => [config.publisher]),
        fetchMetadata(record.metadataUri),
      ]);
      const key = `${config.registry.toLowerCase()}:${tokenId}`;
      seen.add(key);
      return {
        category: 'heritage',
        collectionLabel: `Official Heritage · ${kinds[kind]}`,
        contract: config.registry,
        tokenId,
        tokenPath: '/token/' + tokenId,
        recordId: id,
        recordPath: '/record/' + id,
        title: metadata?.name || record.title,
        description: metadata?.description || '',
        imageUrl: resolveContentUrl(metadata?.image || record.contentUri),
        externalUrl: toSafeUrl(metadata?.external_url || ''),
        metadataUri: record.metadataUri,
        sha256: record.contentSha256,
        publishedAt: Number(record.publishedAt),
        owner,
        listing: marketState.byKey.get(key) || null,
      };
    });
  items.push(...await Promise.all(registryNftTasks));

  // 2. Standalone Edition NFT (e.g., GitaEdition cover token #1)
  if (editionAsset) {
    const key = `${editionAsset.contract.toLowerCase()}:1`;
    seen.add(key);
    items.push({
      category: 'edition',
      collectionLabel: 'Official Scripture Edition',
      contract: editionAsset.contract,
      tokenId: '1',
      tokenPath: `/token/${editionAsset.contract}/1`,
      recordId: null,
      recordPath: '/gita',
      title: editionAsset.metadata?.name || 'Śrīmad Bhagavad Gītā · Cover artwork',
      description: editionAsset.metadata?.description || '',
      imageUrl: resolveContentUrl(editionAsset.metadata?.image || ''),
      externalUrl: toSafeUrl(editionAsset.metadata?.external_url || ''),
      metadataUri: editionAsset.tokenUri,
      sha256: editionAsset.coverSha,
      publishedAt: 0,
      owner: editionAsset.owner,
      listing: marketState.byKey.get(key) || null,
    });
  }

  // 3. Community Collectibles on YugalaCollectibles
  const collectibleTasks = [];
  for (let token = collectiblesCount; token >= 1n; token--) {
    collectibleTasks.push((async () => {
      const tokenId = token.toString();
      const [[title, description, image], [owner], [creator]] = await Promise.all([
        viewCall(rpc, collectiblesAbi, config.collectibles, 'collectibles', [token]),
        viewCall(rpc, collectiblesAbi, config.collectibles, 'ownerOf', [token]),
        viewCall(rpc, collectiblesAbi, config.collectibles, 'creator', [token]),
      ]);
      const key = `${config.collectibles.toLowerCase()}:${tokenId}`;
      seen.add(key);
      return {
        category: 'collectible',
        collectionLabel: 'Yugala Collectible',
        contract: config.collectibles,
        tokenId,
        tokenPath: `/token/${config.collectibles}/${tokenId}`,
        recordId: null,
        recordPath: null,
        title,
        description,
        imageUrl: resolveContentUrl(image),
        externalUrl: null,
        metadataUri: null,
        sha256: null,
        publishedAt: 0,
        owner,
        creator,
        listing: marketState.byKey.get(key) || null,
      };
    })());
  }
  items.push(...await Promise.all(collectibleTasks));

  // 4. Any external ERC-721 actively listed on YugalaMarket
  for (const listing of marketState.listings) {
    const key = `${listing.collection.toLowerCase()}:${listing.tokenId}`;
    if (seen.has(key)) continue;
    const [[colName], [uri]] = await Promise.all([
      viewCall(rpc, erc721Meta, listing.collection, 'name').catch(() => ['ERC-721 Token']),
      viewCall(rpc, erc721Meta, listing.collection, 'tokenURI', [listing.tokenId]).catch(() => ['']),
    ]);
    const metadata = await fetchMetadata(uri);
    items.push({
      category: 'external',
      collectionLabel: colName,
      contract: listing.collection,
      tokenId: listing.tokenId,
      tokenPath: `/token/${listing.collection}/${listing.tokenId}`,
      recordId: null,
      recordPath: null,
      title: metadata?.name || `${colName} #${listing.tokenId}`,
      description: metadata?.description || '',
      imageUrl: resolveContentUrl(metadata?.image || ''),
      externalUrl: toSafeUrl(metadata?.external_url || ''),
      metadataUri: uri,
      sha256: null,
      publishedAt: 0,
      owner: listing.seller,
      listing,
    });
  }

  return {items, registryRecords, listings: marketState.listings};
}

/** Verify source content bytes against record.contentSha256 and render image/reader automatically. */
export async function renderVerifiedSourceSection(container, record, el, link) {
  const url = resolveContentUrl(record.contentUri);
  if (!url) return;

  const status = el('p', 'Fetching and verifying source bytes against KasturiChain SHA-256…', 'form-status');
  status.setAttribute('role', 'status');
  container.append(status);

  try {
    const response = await fetch(url, {cache: 'no-store', signal: AbortSignal.timeout(15000)});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const bytes = new Uint8Array(await response.arrayBuffer());
    const computed = await sha256(bytes);

    if (!same(computed, record.contentSha256)) {
      status.className = 'notice warning';
      status.textContent = 'Source bytes fetched from URI do not match the on-chain SHA-256 digest.';
      return;
    }

    status.className = 'notice';
    status.textContent = 'Source file verified live: SHA-256 matches the on-chain KasturiChain record.';

    const safeName = (record.title || 'heritage-record').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'heritage';
    const isImage = Number(record.kind) === 2 || contentType.startsWith('image/')
      || (bytes[0] === 0xff && bytes[1] === 0xd8) || (bytes[0] === 0x89 && bytes[1] === 0x50);

    if (isImage) {
      const fig = el('figure', null, 'edition-art');
      const img = el('img', null, 'edition-cover');
      img.src = URL.createObjectURL(new Blob([bytes], {type: contentType || 'image/jpeg'}));
      img.alt = record.title;
      fig.append(img);
      container.append(fig);
    }

    const downloadBtn = el('button', 'Download verified file');
    const mime = isImage ? (contentType || 'application/octet-stream') : (contentType.includes('json') ? 'application/json' : 'application/octet-stream');
    const ext = isImage ? (contentType.includes('png') ? '.png' : '.jpg') : '.json';
    downloadBtn.addEventListener('click', () => {
      const blobUrl = URL.createObjectURL(new Blob([bytes], {type: mime}));
      const a = link('', blobUrl);
      a.download = safeName + ext;
      a.click();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    });
    container.append(downloadBtn);

    if (!isImage) {
      try {
        const parsed = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
        if (Array.isArray(parsed?.verses) && parsed.verses.length) {
          const reader = el('div');
          reader.append(el('h3', `${parsed.verses.length.toLocaleString('en')} ślokas verified on-chain`));
          const chapters = new Map();
          for (const verse of parsed.verses) {
            const chKey = verse.chapter ?? verse.adhyaya ?? 1;
            if (!chapters.has(chKey)) {
              const group = el('details', null, 'edition-chapter');
              group.append(el('summary', `Chapter ${chKey}`));
              chapters.set(chKey, group);
              reader.append(group);
            }
            const textEl = el('p', verse.text || verse.shloka || '', 'edition-verse');
            textEl.lang = 'sa-Deva';
            chapters.get(chKey).append(
              el('p', `${chKey}.${verse.verse ?? verse.num ?? ''}`, 'edition-verse-number'),
              textEl,
            );
          }
          container.append(reader);
        }
      } catch {
        // Non-JSON document still verified and downloadable above.
      }
    }
  } catch (error) {
    status.textContent = `Could not auto-fetch source file (${error.message || 'offline'}). Use the direct Source URI above.`;
  }
}
