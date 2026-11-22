import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';

const source = new URL('../../yugala-shastra-redesign/src/data/gita.json', import.meta.url);
const canonical = JSON.parse(readFileSync(source, 'utf8'));
const verses = canonical.map(({chapter_number, verse_number, text}) => ({chapter:chapter_number, verse:verse_number, text}));
assert.equal(verses.length, 701);
assert.equal(new Set(verses.map(({chapter}) => chapter)).size, 18);
assert.ok(verses.every(({text}) => typeof text === 'string' && text.length && /[\u0900-\u097f]/.test(text)));
const draft = JSON.stringify({
  schema:'yugala-scripture-edition-v1',
  title:'Śrīmad Bhagavad Gītā',
  language:'sa-Deva',
  editionSource:'https://book.yugala.org/bhagavad-gita',
  verses,
}, null, 2) + '\n';
const root = new URL('../public/editions/', import.meta.url);
mkdirSync(root, {recursive:true});
writeFileSync(new URL('bhagavad-gita.sanskrit.json', root), draft);
console.log('Bhagavad Gītā draft SHA-256:', createHash('sha256').update(draft).digest('hex'));
