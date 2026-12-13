'use strict';

const { createHash } = require('node:crypto');
const { ACCOUNT, HASH, base64, digest, exactKeys, requireRule, uint } = require('./format.cjs');
const { verifyVrSkySeal } = require('./vr-time.cjs');

const MAX_CHUNK_BYTES = 7 * 1024;
const MAX_EDITION_BYTES = 128 * 1024 * 1024;
const MAX_EDITION_CHUNKS = 32_768;
const MAX_PEAKS = 16;
const MANIFEST = ['title','author','coverSha256','legacyId','textRoot','totalBytes','totalChunks'];
const MANIFEST_V5 = [...MANIFEST, 'vrSeal'];
const EMPTY = Object.freeze({ bytes: '0', chunks: '0', peaks: Object.freeze([]) });

function text(value, minimum, maximum) {
  requireRule(typeof value === 'string' && Buffer.byteLength(value) >= minimum && Buffer.byteLength(value) <= maximum &&
    Buffer.from(value).toString('utf8') === value && !/[\u0000-\u001f\u007f]/u.test(value), 'EDITION_METADATA');
}

function utf8(bytes) {
  try { new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { requireRule(false, 'EDITION_UTF8'); }
  return bytes;
}

function checkManifest(manifest, allowVrSeal = false) {
  const hasVrSeal = allowVrSeal && manifest && Object.hasOwn(manifest, 'vrSeal');
  exactKeys(manifest, hasVrSeal ? MANIFEST_V5 : MANIFEST);
  text(manifest.title, 1, 240);
  text(manifest.author, 0, 240);
  requireRule(manifest.coverSha256 === null || (typeof manifest.coverSha256 === 'string' && HASH.test(manifest.coverSha256)), 'EDITION_COVER');
  requireRule(manifest.legacyId === null || (typeof manifest.legacyId === 'string' && /^0x[0-9a-f]{64}$/.test(manifest.legacyId)), 'EDITION_LEGACY_ID');
  requireRule(typeof manifest.textRoot === 'string' && HASH.test(manifest.textRoot), 'EDITION_ROOT');
  const count = uint(manifest.totalChunks, BigInt(MAX_EDITION_CHUNKS));
  const bytes = uint(manifest.totalBytes, BigInt(MAX_EDITION_BYTES));
  requireRule(count > 0n && bytes >= count && bytes <= count * BigInt(MAX_CHUNK_BYTES), 'EDITION_SIZE');
  if (hasVrSeal) verifyVrSkySeal(manifest.vrSeal);
}

function chunkBytes(encoded) { return utf8(base64(encoded, MAX_CHUNK_BYTES)); }

function validateEditionOperation(operation, allowVrSeal = false) {
  if (operation.kind === 'edition-open') {
    exactKeys(operation, ['kind','manifest']);
    checkManifest(operation.manifest, allowVrSeal);
    return;
  }
  requireRule(typeof operation.edition === 'string' && HASH.test(operation.edition), 'EDITION_ID');
  if (operation.kind === 'edition-chunk') {
    exactKeys(operation, ['kind','edition','index','data']);
    uint(operation.index, BigInt(MAX_EDITION_CHUNKS - 1));
    chunkBytes(operation.data);
  } else {
    exactKeys(operation, ['kind','edition']);
  }
}

function editionRoot(progress) { return digest('Mantra/Satya/text-root/v1', progress); }

function appendChunk(progress, bytes) {
  const peaks = [...progress.peaks];
  let peak = digest('Mantra/Satya/text-chunk/v1', { index: progress.chunks, data: bytes.toString('base64') });
  let level = 0;
  while (peaks[level]) {
    peak = digest('Mantra/Satya/text-node/v1', [peaks[level], peak]);
    peaks[level++] = null;
  }
  peaks[level] = peak;
  return { bytes: String(BigInt(progress.bytes) + BigInt(bytes.length)), chunks: String(BigInt(progress.chunks) + 1n), peaks };
}

function restoreEdition(value, allowVrSeal = false) {
  exactKeys(value, ['owner','manifest','progress','sealed']);
  requireRule(typeof value.owner === 'string' && ACCOUNT.test(value.owner) && typeof value.sealed === 'boolean', 'EDITION_STATE');
  checkManifest(value.manifest, allowVrSeal);
  const { progress, manifest } = value;
  exactKeys(progress, ['bytes','chunks','peaks']);
  const count = uint(progress.chunks, BigInt(manifest.totalChunks));
  const bytes = uint(progress.bytes, BigInt(manifest.totalBytes));
  requireRule(bytes >= count && bytes <= count * BigInt(MAX_CHUNK_BYTES) && Array.isArray(progress.peaks) &&
    progress.peaks.length <= MAX_PEAKS && progress.peaks.length === (count === 0n ? 0 : count.toString(2).length) &&
    progress.peaks.every((item, i) => (count & (1n << BigInt(i))) ? typeof item === 'string' && HASH.test(item) : item === null), 'EDITION_PROGRESS');
  if (value.sealed) requireComplete(value);
  return value;
}

function requireComplete(edition) {
  const { progress, manifest } = edition;
  requireRule(progress.chunks === manifest.totalChunks && progress.bytes === manifest.totalBytes &&
    editionRoot(progress) === manifest.textRoot, 'EDITION_INCOMPLETE');
}

function applyEdition(editions, network, sender, transactionId, operation, allowVrSeal = false) {
  const { kind } = operation;
  if (kind === 'edition-open') {
    checkManifest(operation.manifest, allowVrSeal);
    const id = digest('Mantra/Satya/edition/v1', { network, transactionId });
    requireRule(!editions.has(id), 'EDITION_EXISTS');
    editions.set(id, { owner: sender, manifest: operation.manifest, progress: EMPTY, sealed: false });
    return operation.manifest?.vrSeal ? { edition: id, vrSeal: operation.manifest.vrSeal.sealSha256 } : { edition: id };
  }
  const id = operation.edition;
  const edition = editions.get(id);
  requireRule(edition && edition.owner === sender && !edition.sealed, 'EDITION_AUTHORITY');
  if (kind === 'edition-chunk') {
    requireRule(operation.index === edition.progress.chunks && BigInt(operation.index) < BigInt(edition.manifest.totalChunks), 'EDITION_CHUNK_ORDER');
    const progress = appendChunk(edition.progress, chunkBytes(operation.data));
    const remaining = BigInt(edition.manifest.totalChunks) - BigInt(progress.chunks);
    const bytes = BigInt(edition.manifest.totalBytes) - BigInt(progress.bytes);
    requireRule(bytes >= remaining && bytes <= remaining * BigInt(MAX_CHUNK_BYTES), 'EDITION_CHUNK_SIZE');
    editions.set(id, { ...edition, progress });
    return { edition: id, chunk: operation.index };
  }
  requireComplete(edition);
  editions.set(id, { ...edition, sealed: true });
  return edition.manifest?.vrSeal
    ? { edition: id, sealed: true, vrSeal: edition.manifest.vrSeal.sealSha256 }
    : { edition: id, sealed: true };
}

function* splitUtf8(bytes) {
  requireRule(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= MAX_EDITION_BYTES, 'EDITION_SIZE');
  for (let start = 0; start < bytes.length;) {
    let end = Math.min(start + MAX_CHUNK_BYTES, bytes.length);
    while (end < bytes.length && end > start && (bytes[end] & 0xc0) === 0x80) --end;
    requireRule(end > start, 'EDITION_UTF8');
    yield utf8(bytes.subarray(start, end));
    start = end;
  }
}

function prepareEdition(bytes, details) {
  const chunks = [...splitUtf8(bytes)];
  const progress = chunks.reduce(appendChunk, EMPTY);
  const manifest = { ...details, textRoot: editionRoot(progress), totalBytes: progress.bytes, totalChunks: progress.chunks };
  checkManifest(manifest, Boolean(details && Object.hasOwn(details, 'vrSeal')));
  return { manifest, chunks };
}

function importedId(manifest) {
  checkManifest(manifest);
  requireRule(manifest.legacyId !== null, 'EDITION_LEGACY_ID');
  return digest('Mantra/Satya/imported-edition/v2', { legacyId: manifest.legacyId, textRoot: manifest.textRoot });
}

function verifyImportedText(manifest, chunks, expectedSha256) {
  const hash = createHash('sha256');
  let progress = EMPTY;
  for (const raw of chunks) {
    const bytes = Buffer.from(raw);
    requireRule(bytes.length > 0 && bytes.length <= MAX_CHUNK_BYTES &&
      BigInt(progress.chunks) < BigInt(manifest.totalChunks) && BigInt(progress.bytes) + BigInt(bytes.length) <= BigInt(manifest.totalBytes), 'EDITION_SIZE');
    utf8(bytes);
    hash.update(bytes);
    progress = appendChunk(progress, bytes);
  }
  requireComplete({ progress, manifest });
  requireRule('0x' + hash.digest('hex') === expectedSha256, 'EDITION_LEGACY_DIGEST');
  return progress;
}

module.exports = { validateEditionOperation, restoreEdition, applyEdition, chunkBytes, prepareEdition, importedId,
  verifyImportedText, MAX_EDITION_CHUNKS, MAX_EDITION_BYTES };
