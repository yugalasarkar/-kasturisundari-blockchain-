'use strict';

const { createHash } = require('node:crypto');
const { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { parseArgs } = require('node:util');
const { check } = require('./legacy.cjs');
const { validatePlan } = require('./plan.cjs');
const { importedId, prepareEdition, verifyImportedText, MAX_EDITION_BYTES } = require('../panini/editions.cjs');

function main() {
  const { values } = parseArgs({ options: { plan: { type: 'string' }, sources: { type: 'string' }, out: { type: 'string' } } });
  check(values.plan && values.sources && values.out, 'Use --plan, --sources and --out NEW_DIRECTORY');
  const plan = validatePlan(JSON.parse(readFileSync(values.plan, 'utf8')));
  const books = plan.catalog.records.filter(record => record.kind === '0');
  const byHash = new Map();
  for (const entry of readdirSync(values.sources, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const file = join(values.sources, entry.name);
    if (statSync(file).size > MAX_EDITION_BYTES) continue;
    const hash = '0x' + createHash('sha256').update(readFileSync(file)).digest('hex');
    byHash.set(hash, file);
  }
  const missing = books.filter(record => !byHash.has(record.contentSha256));
  check(books.length > 0 && missing.length === 0, 'Missing exact on-chain source bytes: ' + missing.map(record => record.title).join(', '));
  process.umask(0o077);
  mkdirSync(values.out, { mode: 0o700 });
  const database = new DatabaseSync(join(values.out, 'edition-seed.sqlite'));
  const imported = [];
  try {
    database.exec(`CREATE TABLE edition_chunks(edition TEXT NOT NULL, position INTEGER NOT NULL, bytes BLOB NOT NULL,
      PRIMARY KEY(edition, position)) STRICT;
      BEGIN IMMEDIATE;`);
    const insert = database.prepare('INSERT INTO edition_chunks VALUES (?, ?, ?)');
    const covers = new Map(plan.catalog.records.filter(record => record.kind !== '0').map(record => [record.title, record.contentSha256]));
    for (const book of books) {
      const cover = covers.get(book.title + ' · Cover artwork');
      const coverSha256 = cover?.slice(2) ?? null;
      const raw = readFileSync(byHash.get(book.contentSha256));
      const { manifest, chunks } = prepareEdition(raw, { title: book.title, author: '', legacyId: book.id, coverSha256 });
      verifyImportedText(manifest, chunks, book.contentSha256);
      const id = importedId(manifest);
      for (const [position, bytes] of chunks.entries()) insert.run(id, position, bytes);
      imported.push({ id, manifest });
    }
    database.exec('COMMIT;');
  } finally { database.close(); }
  writeFileSync(join(values.out, 'records.json'), JSON.stringify(plan.catalog.records) + '\n', { flag: 'wx' });
  writeFileSync(join(values.out, 'editions.json'), JSON.stringify(imported, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ records: plan.catalog.records.length, editions: imported.length,
    sourceBytes: imported.reduce((sum, item) => sum + Number(item.manifest.totalBytes), 0),
    chunks: imported.reduce((sum, item) => sum + Number(item.manifest.totalChunks), 0),
    catalogRoot: plan.commitment.catalogRoot, allocationRoot: plan.allocationRoot }, null, 2));
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
