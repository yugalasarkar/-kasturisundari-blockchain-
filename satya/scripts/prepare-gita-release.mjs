import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {brotliCompressSync, constants} from 'node:zlib';

const publicDir = new URL('../public/', import.meta.url);
const path = 'editions/bhagavad-gita.sanskrit.json';
const edition=readFileSync(new URL(path,publicDir));
const artwork=readFileSync(new URL('edition-art/gita-cover.png',publicDir));
const coverCid=process.argv[2];
const metadataCid=process.argv[3];
const cid=(id) => /^b[a-z2-7]+$/.test(id || '');
if (!cid(coverCid)) throw new Error('Supply the already-pinned IPFS cover CID.');
const archive=brotliCompressSync(edition,{params:{[constants.BROTLI_PARAM_QUALITY]:11}});
function sha(bytes){return '0x'+createHash('sha256').update(bytes).digest('hex');}
const parsed=JSON.parse(edition);
assert.equal(parsed.verses.length,701);
const book=JSON.parse(readFileSync(new URL('../../yugala-shastra-redesign/src/data/gita.json',import.meta.url)));
assert.deepEqual(parsed.verses,book.map(({chapter_number,verse_number,text})=>({chapter:chapter_number,verse:verse_number,text})));
const metadata={
  name:'Śrīmad Bhagavad Gītā · Yugala archival cover',
  description:'The official cover issued with Yugala’s Sanskrit edition on KasturiChain. The token records the digital cover and its link to the published edition.',
  image:'ipfs://'+coverCid,
  external_url:'https://satya.yugala.org/gita',
  properties:{coverSha256:sha(artwork),editionSha256:sha(edition),chainId:108108,chapters:18,verses:701},
};
writeFileSync(new URL('edition-art/gita-cover.metadata.json',publicDir),JSON.stringify(metadata,null,2)+'\n');
writeFileSync(new URL('editions/bhagavad-gita.sanskrit.br',publicDir),archive);
if (metadataCid) {
  if (!cid(metadataCid)) throw new Error('Invalid pinned metadata CID.');
  const manifest={
    title:parsed.title,
    sourceDigest:sha(edition),
    archiveDigest:sha(archive),
    coverDigest:sha(artwork),
    coverUri:metadata.image,
    coverUrl:'/edition-art/gita-cover.png',
    metadataUri:'ipfs://'+metadataCid,
    metadataUrl:'/edition-art/gita-cover.metadata.json',
    archiveUrl:'/editions/bhagavad-gita.sanskrit.br',
    chapters:18,
    verses:701,
  };
  writeFileSync(new URL('editions/gita-release.json',publicDir),JSON.stringify(manifest,null,2)+'\n');
}
console.log(`Validated ${book.length} exact Sanskrit verses, ${edition.length} bytes, ${archive.length} compressed bytes.`);
