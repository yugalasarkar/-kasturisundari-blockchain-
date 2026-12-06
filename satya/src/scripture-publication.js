import {AbiCoder, keccak256} from 'ethers';
import {
  isHash, readRegistry, registryCall, registryInterface, same, sha256, toQuantity, Unverified, ZeroHash,
} from './chain.js';
import {sendWalletTransaction, walletAccount, zeroFeeNetwork} from './edition.js';

const MANIFEST_PATH = '/editions/lakshmi-tantram-release.json';
const RECORD_TOPIC = registryInterface.getEvent('RecordPublished').topicHash;

export function registryRecordId(kind, digest) {
  return keccak256(AbiCoder.defaultAbiCoder().encode(['uint8', 'bytes32'], [kind, digest]));
}

export async function loadLakshmiManifest() {
  const response = await fetch(MANIFEST_PATH, {cache: 'no-store', signal: AbortSignal.timeout(8000)});
  if (!response.ok) throw new Unverified('The Śrī Lakṣmī Tantra package is unavailable.');
  const manifest = await response.json();
  if (!isHash(manifest.sourceDigest) || !isHash(manifest.coverDigest) || !isHash(manifest.metadataDigest)
      || !/^ipfs:\/\/[a-z0-9]+$/i.test(manifest.sourceUri)
      || !/^ipfs:\/\/[a-z0-9]+$/i.test(manifest.coverUri)
      || !/^ipfs:\/\/[a-z0-9]+$/i.test(manifest.metadataUri)) {
    throw new Unverified('Invalid Śrī Lakṣmī Tantra manifest.');
  }
  return manifest;
}

async function fetchRecordOptional(config, rpc, id) {
  try {
    const [record] = await registryCall(config, rpc, 'getRecord', [id]);
    return record;
  } catch (error) {
    if (typeof error.rpcData === 'string' && error.rpcData.startsWith(registryInterface.getError('RecordNotFound').selector)) {
      return null;
    }
    throw error;
  }
}

async function findPublishTx(config, rpc, id, head) {
  if (config.registryBlock == null) return null;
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

async function waitForReceipt(rpc, hash) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const receipt = await rpc('eth_getTransactionReceipt', [hash]);
    if (receipt) {
      if (BigInt(receipt.status) !== 1n) throw new Error('Transaction failed on KasturiChain.');
      return receipt;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error('Timed out waiting for block confirmation. Refresh the page in a moment.');
}

async function verifyAssetDigest(url, expectedDigest, label) {
  const response = await fetch(url, {cache: 'no-store', signal: AbortSignal.timeout(12000)});
  if (!response.ok) throw new Error(`Could not load ${label}.`);
  const bytes = await response.arrayBuffer();
  if (!same(await sha256(bytes), expectedDigest)) {
    throw new Error(`${label} bytes do not match its SHA-256 fingerprint.`);
  }
  return bytes;
}

function renderChapters(section, editionData, bytes, linkEl, el) {
  const download = el('button', 'Download the verified Sanskrit JSON');
  download.addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([bytes], {type: 'application/json'}));
    const anchor = linkEl('', url);
    anchor.download = 'lakshmi-tantram.sanskrit.json';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  section.append(download);
  const chapters = new Map();
  for (const verse of editionData.verses) {
    if (!chapters.has(verse.chapter)) {
      const group = el('details', null, 'edition-chapter');
      group.append(el('summary', `Chapter ${verse.chapter}`));
      chapters.set(verse.chapter, group);
      section.append(group);
    }
    const verseText = el('p', verse.text, 'edition-verse');
    verseText.lang = 'sa-Deva';
    chapters.get(verse.chapter).append(
      el('p', `${verse.chapter}.${verse.verse}`, 'edition-verse-number'),
      verseText,
    );
  }
}

/** Render the dedicated Satya publication, Cover NFT mint, and verified reader view for Śrī Lakṣmī Tantra. */
export function lakshmiRoute(context) {
  const {config, rpc, el, link, page, content, notice, details, verifiedView} = context;
  const txLink = (hash) => link('View transaction proof', '/proof?tx=' + hash);

  page('Śrī Lakṣmī Tantra', 'Complete Devanāgarī Sanskrit text (56 chapters, 3,720 ślokas) and its cover artwork NFT.');
  verifiedView(content(), async ({head}, section) => {
    await readRegistry(config, rpc);
    const manifest = await loadLakshmiManifest();
    const scriptureId = registryRecordId(0, manifest.sourceDigest);
    const coverId = registryRecordId(2, manifest.coverDigest);
    const coverTokenId = BigInt(coverId).toString();

    const [scriptureRecord, coverRecord] = await Promise.all([
      fetchRecordOptional(config, rpc, scriptureId),
      fetchRecordOptional(config, rpc, coverId),
    ]);

    const summary = el('div', null, 'edition-summary');
    const fig = el('figure', null, 'edition-art');
    const img = el('img', null, 'edition-cover');
    img.src = manifest.coverUrl;
    img.alt = 'Śrī Lakṣmī Tantra — cover artwork';
    img.width = 724;
    img.height = 1024;
    fig.append(img, link('Original cover image', manifest.coverUrl));
    summary.append(fig);

    const copy = el('div');
    copy.append(el('h2', `${manifest.sanskritTitle} · ${manifest.title}`));
    details(copy, [
      ['Scope', `${manifest.chapters} chapters · ${manifest.verses.toLocaleString('en-US')} ślokas`],
      ['Source SHA-256', manifest.sourceDigest],
      ['Cover SHA-256', manifest.coverDigest],
      ['IPFS metadata', link(manifest.metadataUri.slice(7), 'https://ipfs.io/ipfs/' + manifest.metadataUri.slice(7))],
      ['IPFS cover CID', link(manifest.coverUri.slice(7), 'https://ipfs.io/ipfs/' + manifest.coverUri.slice(7))],
      ['Read on library', link('book.yugala.org/lakshmi-tantram', manifest.bookUrl)],
    ]);
    summary.append(copy);
    section.append(summary);

    const statusLine = el('p', null, 'form-status');
    statusLine.setAttribute('role', 'status');

    if (!scriptureRecord || !coverRecord) {
      notice(copy, !scriptureRecord && !coverRecord
        ? 'Awaiting publisher signature on KasturiChain.'
        : 'One step remaining — click below to complete on-chain registration and cover NFT minting.');
      if (await zeroFeeNetwork(rpc)) {
        const publishBtn = el('button', !scriptureRecord
          ? 'Publish Śrī Lakṣmī Tantra and mint cover NFT'
          : 'Mint cover NFT (ERC-721)');
        copy.append(publishBtn, statusLine);
        publishBtn.addEventListener('click', () => {
          publishBtn.disabled = true;
          statusLine.textContent = 'Verifying source text, cover and wallet…';
          void (async () => {
            try {
              await verifyAssetDigest(manifest.sourceUrl, manifest.sourceDigest, 'Sanskrit JSON source');
              await verifyAssetDigest(manifest.coverUrl, manifest.coverDigest, 'Cover artwork');
              const wallet = await walletAccount(config, config.publisher);
              let sRec = scriptureRecord;
              let cRec = coverRecord;
              let lastTx = null;

              if (!sRec) {
                const sData = registryInterface.encodeFunctionData('publish', [
                  0, manifest.sourceDigest, manifest.metadataDigest, ZeroHash,
                  manifest.title, manifest.sourceUri, manifest.metadataUri, false,
                ]);
                statusLine.textContent = 'Step 1/2: Please sign the Sanskrit text publication in your wallet…';
                lastTx = await sendWalletTransaction(config, rpc, wallet, {
                  from: config.publisher, to: config.registry, data: sData, chainId: toQuantity(config.chainId), gasPrice: '0x0',
                });
                statusLine.replaceChildren('Step 1/2 submitted. Waiting for confirmation… ', link(lastTx, '/tx/' + lastTx));
                await waitForReceipt(rpc, lastTx);
                sRec = await fetchRecordOptional(config, rpc, scriptureId);
              }

              if (!cRec) {
                const cData = registryInterface.encodeFunctionData('publish', [
                  2, manifest.coverDigest, manifest.metadataDigest, ZeroHash,
                  `${manifest.title} · Cover artwork`, manifest.coverUri, manifest.metadataUri, true,
                ]);
                statusLine.textContent = sRec ? 'Step 2/2: Please sign the Cover NFT mint in your wallet…' : 'Please sign Cover NFT mint in wallet…';
                lastTx = await sendWalletTransaction(config, rpc, wallet, {
                  from: config.publisher, to: config.registry, data: cData, chainId: toQuantity(config.chainId), gasPrice: '0x0',
                });
                statusLine.replaceChildren('Step 2/2 submitted. Waiting for confirmation… ', link(lastTx, '/tx/' + lastTx));
                await waitForReceipt(rpc, lastTx);
              }

              statusLine.replaceChildren(
                'Published on KasturiChain! ',
                link('Open Heritage Registry', '/registry'),
                ' · ',
                link('Cover NFT #' + coverTokenId.slice(0, 10) + '…', '/token/' + coverTokenId),
                lastTx ? ' · ' : '',
                lastTx ? txLink(lastTx) : '',
              );
              setTimeout(() => location.reload(), 1200);
            } catch (error) {
              statusLine.textContent = error?.shortMessage || error?.message || 'Publication could not be completed.';
              publishBtn.disabled = false;
            }
          })();
        });
      } else {
        notice(copy, 'Publication is available only when the network fee is zero.');
      }
      return;
    }

    const [scriptureTx, coverTx, [nftOwner]] = await Promise.all([
      findPublishTx(config, rpc, scriptureId, head),
      findPublishTx(config, rpc, coverId, head),
      registryCall(config, rpc, 'ownerOf', [coverTokenId]),
    ]);

    notice(copy, 'Verified on KasturiChain in Heritage Registry with ERC-721 Cover NFT.');
    details(copy, [
      ['Scripture registry record', link(scriptureId, '/record/' + scriptureId)],
      ['Scripture proof', scriptureTx && txLink(scriptureTx)],
      ['Cover NFT registry record', link(coverId, '/record/' + coverId)],
      ['Cover NFT token (ERC-721)', link(coverTokenId, '/token/' + coverTokenId)],
      ['Cover NFT owner', link(nftOwner, '/address/' + nftOwner)],
      ['Cover NFT proof', coverTx && txLink(coverTx)],
      ['Heritage Registry', link('View in /registry', '/registry')],
    ]);

    const verifyBtn = el('button', 'Verify source & cover SHA-256 bytes');
    copy.append(verifyBtn, statusLine);

    const bytes = await verifyAssetDigest(manifest.sourceUrl, manifest.sourceDigest, 'Sanskrit source');
    const editionData = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));

    verifyBtn.addEventListener('click', () => {
      verifyBtn.disabled = true;
      statusLine.textContent = 'Checking source text and cover bytes…';
      void (async () => {
        try {
          await verifyAssetDigest(manifest.sourceUrl, scriptureRecord.contentSha256, 'Sanskrit source');
          await verifyAssetDigest(manifest.coverUrl, coverRecord.contentSha256, 'Cover artwork');
          statusLine.textContent = 'Both the 3,720 Sanskrit ślokas and the cover image match the on-chain SHA-256 digests.';
        } catch (error) {
          statusLine.textContent = error.message || 'Verification failed.';
        } finally {
          verifyBtn.disabled = false;
        }
      })();
    });

    const readerSection = content('Sanskrit text verified against KasturiChain');
    renderChapters(readerSection, editionData, bytes, link, el);
  });
}
