import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AbiCoder, Interface, keccak256, ZeroHash } from 'ethers';

const [sourceCid, coverCid, metadataCid] = process.argv.slice(2);
const cidRe = /^b[a-z2-7]+$/;
if (!cidRe.test(sourceCid || '') || !cidRe.test(coverCid || '')) {
  console.error('Usage: node scripts/prepare-kalisantarana-release.mjs <sourceCid> <coverCid> [metadataCid]');
  process.exit(1);
}

const rootDir = resolve(import.meta.dirname, '..');
const editionPath = resolve(rootDir, 'public/editions/kalisantaranopanisad.sanskrit.json');
const coverPath = resolve(rootDir, 'public/edition-art/kalisantaranopanisad-cover.webp');
const metadataPath = resolve(rootDir, 'public/edition-art/kalisantaranopanisad-cover.metadata.json');
const releasePath = resolve(rootDir, 'public/editions/kalisantaranopanisad-release.json');
const txPath = resolve(rootDir, 'public/editions/kalisantaranopanisad-tx-prepared.json');

const editionBytes = readFileSync(editionPath);
const coverBytes = readFileSync(coverPath);
const editionJson = JSON.parse(editionBytes.toString('utf8'));

function sha256Hex(bytes) {
  return '0x' + createHash('sha256').update(bytes).digest('hex');
}

const sourceDigest = sha256Hex(editionBytes);
const coverDigest = sha256Hex(coverBytes);
const merkleRoot = '0x92ff5a973831e3662b5db96938049bc7ef242426ee4cb1d96b78071d36d58663';
assert.equal(sourceDigest, '0x7fed95e5af4ac6c4a797072074f4b164501e1f36d959ea4a1bdd04508d4690dc');
assert.equal(editionJson.khandas.length, 1);

const sourceUri = `ipfs://${sourceCid}`;
const coverUri = `ipfs://${coverCid}`;

const coverMetadata = {
  name: 'Śrī Kalisantaraṇopaniṣad · Cover artwork',
  description:
    'Devotional book cover artwork of sapphire-blue Śrī Kṛṣṇa playing the golden flute, issued with the complete Kṛṣṇa-Yajurvedīya Śrī Kalisantaraṇopaniṣad (Nārada–Brahmā dialogue revealing the sixteen-name Mahāmantra, with traditional maṅgala & śāntipāṭhas) in Devanāgarī Sanskrit and Latin IAST on KasturiChain.',
  image: coverUri,
  external_url: 'https://book.yugala.org/kalisantaranopanisad',
  attributes: [
    { trait_type: 'Scripture', value: 'Śrī Kalisantaraṇopaniṣad' },
    { trait_type: 'Sanskrit Title', value: 'श्रीकलिसन्तरणोपनिषत्' },
    { trait_type: 'Tradition', value: 'Kṛṣṇa-Yajurveda · Upaniṣad' },
    { trait_type: 'Scope', value: 'Complete Upaniṣad · 8 entries · Devanāgarī + IAST' },
    { trait_type: 'Source SHA-256', value: sourceDigest },
    { trait_type: 'Merkle Root', value: merkleRoot },
    { trait_type: 'Source URI', value: sourceUri },
    { trait_type: 'Network', value: 'KasturiChain' },
  ],
};

writeFileSync(metadataPath, JSON.stringify(coverMetadata, null, 2) + '\n', 'utf8');
const metadataDigest = sha256Hex(readFileSync(metadataPath));

console.log(JSON.stringify({ phase: 'metadata_written', sourceDigest, coverDigest, metadataDigest, merkleRoot }, null, 2));

if (!metadataCid) {
  process.exit(0);
}
if (!cidRe.test(metadataCid)) {
  throw new Error('Invalid metadataCid: ' + metadataCid);
}

const metadataUri = `ipfs://${metadataCid}`;
const registry = '0x08a6268decac45231f086b13bdc2425f2c22f874';
const publisher = '0xe01262D7D8E37c6BF36d6B52B2acf469B165a417';

const coder = AbiCoder.defaultAbiCoder();
const scriptureId = keccak256(coder.encode(['uint8', 'bytes32'], [0, sourceDigest]));
const coverId = keccak256(coder.encode(['uint8', 'bytes32'], [2, coverDigest]));
const coverTokenId = BigInt(coverId).toString();

const releaseManifest = {
  title: 'Śrī Kalisantaraṇopaniṣad',
  sanskritTitle: 'श्रीकलिसन्तरणोपनिषत् · कृष्णयजुर्वेदः',
  kind: 0,
  sourceDigest,
  coverDigest,
  metadataDigest,
  merkleRoot,
  sourceUri,
  sourceUrl: '/editions/kalisantaranopanisad.sanskrit.json',
  coverUri,
  coverUrl: '/edition-art/kalisantaranopanisad-cover.webp?v=2',
  metadataUri,
  metadataUrl: '/edition-art/kalisantaranopanisad-cover.metadata.json',
  bookUrl: 'https://book.yugala.org/kalisantaranopanisad',
  scriptureId,
  coverId,
  coverTokenId,
  khandas: 1,
  chapters: 1,
  verses: 8,
};

writeFileSync(releasePath, JSON.stringify(releaseManifest, null, 2) + '\n', 'utf8');

const iface = new Interface(['function publish(uint8,bytes32,bytes32,bytes32,string,string,string,bool)']);
const args1 = [
  0,
  sourceDigest,
  metadataDigest,
  ZeroHash,
  'Śrī Kalisantaraṇopaniṣad (श्रीकलिसन्तरणोपनिषत्)',
  sourceUri,
  metadataUri,
  false,
];
const args2 = [
  2,
  coverDigest,
  metadataDigest,
  ZeroHash,
  'Śrī Kalisantaraṇopaniṣad · Cover artwork',
  coverUri,
  metadataUri,
  true,
];

const txPrepared = {
  network: 'KasturiChain Mainnet',
  chainId: 108108,
  rpcUrl: 'https://rpc.yugala.org',
  registry,
  publisher,
  status: 'PREPARED_READY_FOR_SIGNATURE',
  scriptureRecordId: scriptureId,
  coverRecordId: coverId,
  coverTokenId,
  transactions: [
    {
      step: 1,
      purpose: 'Publish Complete Śrī Kalisantaraṇopaniṣad (Kind.Scripture = 0)',
      to: registry,
      from: publisher,
      chainId: 108108,
      value: '0x0',
      method: 'publish(uint8,bytes32,bytes32,bytes32,string,string,string,bool)',
      args: args1,
      data: iface.encodeFunctionData('publish', args1),
    },
    {
      step: 2,
      purpose: 'Publish & Mint Śrī Kalisantaraṇopaniṣad Cover Artwork NFT (Kind.Image = 2, mintNft = true)',
      to: registry,
      from: publisher,
      chainId: 108108,
      value: '0x0',
      method: 'publish(uint8,bytes32,bytes32,bytes32,string,string,string,bool)',
      args: args2,
      data: iface.encodeFunctionData('publish', args2),
    },
  ],
};

writeFileSync(txPath, JSON.stringify(txPrepared, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ phase: 'release_and_tx_written', scriptureId, coverId, coverTokenId }, null, 2));
