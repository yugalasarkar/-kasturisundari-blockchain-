import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AbiCoder, Interface, keccak256, ZeroHash } from 'ethers';

const [sourceCid, coverCid, metadataCid] = process.argv.slice(2);
const cidRe = /^b[a-z2-7]+$/;
if (!cidRe.test(sourceCid || '') || !cidRe.test(coverCid || '')) {
  console.error('Usage: node scripts/prepare-ananga-release.mjs <sourceCid> <coverCid> [metadataCid]');
  process.exit(1);
}

const rootDir = resolve(import.meta.dirname, '..');
const editionPath = resolve(rootDir, 'public/editions/ananga-manjari-samputika.sanskrit.json');
const coverPath = resolve(rootDir, 'public/edition-art/ananga-manjari-samputika-cover.webp');
const metadataPath = resolve(rootDir, 'public/edition-art/ananga-manjari-samputika-cover.metadata.json');
const releasePath = resolve(rootDir, 'public/editions/ananga-manjari-samputika-release.json');
const txPath = resolve(rootDir, 'public/editions/ananga-manjari-samputika-tx-prepared.json');

const editionBytes = readFileSync(editionPath);
const coverBytes = readFileSync(coverPath);
const editionJson = JSON.parse(editionBytes.toString('utf8'));

function sha256Hex(bytes) {
  return '0x' + createHash('sha256').update(bytes).digest('hex');
}

const sourceDigest = sha256Hex(editionBytes);
const coverDigest = sha256Hex(coverBytes);
const merkleRoot = '0x854a780bbcaeb7aa3a821a778bf761e60bb754dbec766ef2b1c3d30ce624f25c';
assert.equal(sourceDigest, '0x731e6d9d66e6bcefeee44c2ffa3bf7b2eb3631c475981f3d9b4931642e66fa3c');
assert.equal(coverDigest, '0x21280ff7e2634f9edea0a9f5964449960d865695633743457036e4e669102343');
assert.equal(editionJson.khandas.length, 1);

const sourceUri = `ipfs://${sourceCid}`;
const coverUri = `ipfs://${coverCid}`;

const coverMetadata = {
  name: 'Śrī-Śrī Anaṅga-Mañjarī-Sampuṭikā · Cover artwork',
  description:
    'The official original copyright-free cover issued with Śrī-Śrī Anaṅga-Mañjarī-Sampuṭikā by Śrī Rāmacandra Gosvāmī (4 Laharīs, 184 numbered verses / 185 blocks) in pure Devanāgarī Sanskrit, Bengali script (বাংলা), and Latin IAST on KasturiChain.',
  image: coverUri,
  external_url: 'https://book.yugala.org/ananga-manjari-samputika',
  attributes: [
    { trait_type: 'Scripture', value: 'Śrī-Śrī Anaṅga-Mañjarī-Sampuṭikā' },
    { trait_type: 'Sanskrit Title', value: 'श्रीश्रीअनङ्गमञ्जरीसम्पुटिका' },
    { trait_type: 'Author', value: 'Śrī Rāmacandra Gosvāmī (श्रीरामचन्द्रगोस्वामी)' },
    { trait_type: 'Tradition', value: 'Rasa-Śāstram (Gauḍīya Vaiṣṇava)' },
    { trait_type: 'Scope', value: '4 Laharīs · 184 ślokas (185 blocks) · Devanāgarī + বাংলা + IAST' },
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
  title: 'Śrī-Śrī Anaṅga-Mañjarī-Sampuṭikā',
  sanskritTitle: 'श्रीश्रीअनङ्गमञ्जरीसम्पुटिका · श्रीरामचन्द्रगोस्वामी',
  author: 'Śrī Rāmacandra Gosvāmī',
  kind: 0,
  sourceDigest,
  coverDigest,
  metadataDigest,
  merkleRoot,
  sourceUri,
  sourceUrl: '/editions/ananga-manjari-samputika.sanskrit.json',
  coverUri,
  coverUrl: '/edition-art/ananga-manjari-samputika-cover.webp',
  metadataUri,
  metadataUrl: '/edition-art/ananga-manjari-samputika-cover.metadata.json',
  bookUrl: 'https://book.yugala.org/ananga-manjari-samputika',
  scriptureId,
  coverId,
  coverTokenId,
  khandas: 1,
  chapters: 4,
  verses: 185,
};

writeFileSync(releasePath, JSON.stringify(releaseManifest, null, 2) + '\n', 'utf8');

const iface = new Interface(['function publish(uint8,bytes32,bytes32,bytes32,string,string,string,bool)']);
const args1 = [
  0,
  sourceDigest,
  metadataDigest,
  ZeroHash,
  'Śrī-Śrī Anaṅga-Mañjarī-Sampuṭikā · श्रीरामचन्द्रगोस्वामी (श्रीश्रीअनङ्गमञ्जरीसम्पुटिका)',
  sourceUri,
  metadataUri,
  false,
];
const args2 = [
  2,
  coverDigest,
  metadataDigest,
  ZeroHash,
  'Śrī-Śrī Anaṅga-Mañjarī-Sampuṭikā · Cover artwork',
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
      purpose: 'Publish Complete Śrī-Śrī Anaṅga-Mañjarī-Sampuṭikā by Śrī Rāmacandra Gosvāmī (Kind.Scripture = 0)',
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
      purpose: 'Publish & Mint Śrī-Śrī Anaṅga-Mañjarī-Sampuṭikā Cover Artwork NFT (Kind.Image = 2, mintNft = true)',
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
