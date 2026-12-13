import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AbiCoder, Interface, keccak256, ZeroHash } from 'ethers';

const [sourceCid, coverCid, metadataCid] = process.argv.slice(2);
const cidRe = /^b[a-z2-7]+$/;
if (!cidRe.test(sourceCid || '') || !cidRe.test(coverCid || '')) {
  console.error('Usage: node scripts/prepare-mahabharata-release.mjs <sourceCid> <coverCid> [metadataCid]');
  process.exit(1);
}

const rootDir = resolve(import.meta.dirname, '..');
const editionPath = resolve(rootDir, 'public/editions/mahabharata.sanskrit.json');
const coverPath = resolve(rootDir, 'public/edition-art/mahabharata-cover.webp');
const metadataPath = resolve(rootDir, 'public/edition-art/mahabharata-cover.metadata.json');
const releasePath = resolve(rootDir, 'public/editions/mahabharata-release.json');
const txPath = resolve(rootDir, 'public/editions/mahabharata-tx-prepared.json');

const editionBytes = readFileSync(editionPath);
const coverBytes = readFileSync(coverPath);
const editionJson = JSON.parse(editionBytes.toString('utf8'));

function sha256Hex(bytes) {
  return '0x' + createHash('sha256').update(bytes).digest('hex');
}

const sourceDigest = sha256Hex(editionBytes);
const coverDigest = sha256Hex(coverBytes);
const merkleRoot = '0x9b034d6396d876733f1f64177e226661b44bcef0fd0fdfce17fbcfb95b80fc1e';
assert.equal(sourceDigest, '0x245900a5f601fd6d50a86db6948c71935242860bd9084528fc123a519125bfb2');
assert.equal(editionJson.khandas.length, 21);

const sourceUri = `ipfs://${sourceCid}`;
const coverUri = `ipfs://${coverCid}`;

const coverMetadata = {
  name: 'Śrīman Mahābhāratam & Harivaṃśa · Cover artwork',
  description:
    'The official cover issued with Śrīman Mahābhāratam (18 Parvas, 2,320 Adhyāyas, 98,431 ślokas) unified with Complete Harivaṃśa Parva (3 Parvas, 318 Adhyāyas, 15,739 ślokas — total 21 Parvas, 2,638 Adhyāyas, 114,170 ślokas) in pure Devanāgarī Sanskrit & IAST on KasturiChain.',
  image: coverUri,
  external_url: 'https://book.yugala.org/mahabharata',
  attributes: [
    { trait_type: 'Scripture', value: 'Śrīman Mahābhāratam (with Harivaṃśa)' },
    { trait_type: 'Sanskrit Title', value: 'श्रीमन्महाभारतम् (हरिवंशपर्वसहितम्)' },
    { trait_type: 'Tradition', value: 'Itihāsa (Pañcama Veda)' },
    { trait_type: 'Scope', value: '21 Parvas (18 + 3 Harivaṃśa) · 2,638 chapters · 114,170 ślokas' },
    { trait_type: 'Source SHA-256', value: sourceDigest },
    { trait_type: 'Merkle Root', value: merkleRoot },
    { trait_type: 'Source URI', value: sourceUri },
    { trait_type: 'Network', value: 'KasturiChain' },
  ],
};

writeFileSync(metadataPath, JSON.stringify(coverMetadata, null, 2) + '\n', 'utf8');
const metadataBytes = readFileSync(metadataPath);
const metadataDigest = sha256Hex(metadataBytes);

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
  title: 'Śrīman Mahābhāratam (with Harivaṃśa)',
  sanskritTitle: 'श्रीमन्महाभारतम् (हरिवंशपर्वसहितम्)',
  kind: 0,
  sourceDigest,
  coverDigest,
  metadataDigest,
  merkleRoot,
  sourceUri,
  sourceUrl: '/editions/mahabharata.sanskrit.json',
  sourceChunkUrls: Array.from({ length: 14 }, (_, i) => `/editions/mb_part_${String(i).padStart(2, '0')}.js`),
  coverUri,
  coverUrl: '/edition-art/mahabharata-cover.webp',
  metadataUri,
  metadataUrl: '/edition-art/mahabharata-cover.metadata.json',
  bookUrl: 'https://book.yugala.org/mahabharata',
  scriptureId,
  coverId,
  coverTokenId,
  khandas: 21,
  chapters: 2638,
  verses: 114170,
};

writeFileSync(releasePath, JSON.stringify(releaseManifest, null, 2) + '\n', 'utf8');

const iface = new Interface(['function publish(uint8,bytes32,bytes32,bytes32,string,string,string,bool)']);
const args1 = [
  0,
  sourceDigest,
  metadataDigest,
  ZeroHash,
  'Śrīman Mahābhāratam · हरिवंशसहितम् (श्रीमन्महाभारतम्)',
  sourceUri,
  metadataUri,
  false,
];
const args2 = [
  2,
  coverDigest,
  metadataDigest,
  ZeroHash,
  'Śrīman Mahābhāratam · Cover artwork',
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
      purpose: 'Publish Complete Śrīman Mahābhāratam & Harivaṃśa Corpus (Kind.Scripture = 0)',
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
      purpose: 'Publish & Mint Śrīman Mahābhāratam Cover Artwork NFT (Kind.Image = 2, mintNft = true)',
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
