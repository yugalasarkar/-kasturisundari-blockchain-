'use strict';

const { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync, writeSync } = require('node:fs');
const { resolve } = require('node:path');
const { createHash } = require('node:crypto');
const { keccak256, solidityPackedKeccak256 } = require('ethers');
const CHUNK_BYTES = 1024;
const MAX_CHUNKS = 2 ** 24;
const levelName = level => 'level-' + level + '.bin';

function readBytes(fd, amount, position) {
  const result = Buffer.alloc(amount);
  let received = 0;
  while (received < amount) {
    const count = readSync(fd, result, received, amount - received, position + received);
    if (count === 0) throw new Error('unexpected end of corpus file');
    received += count;
  }
  return result;
}

function writeBytes(fd, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const sent = writeSync(fd, buffer, offset, buffer.length - offset);
    if (sent === 0) throw new Error('unable to write corpus file');
    offset += sent;
  }
}

function leaf(index, chunk) {
  return Buffer.from(solidityPackedKeccak256(['bytes1', 'uint32', 'bytes32'], ['0x00', index, keccak256(chunk)]).slice(2), 'hex');
}

function parent(left, right) {
  return Buffer.from(keccak256(Buffer.concat([Buffer.from([1]), left, right])).slice(2), 'hex');
}

function hex(bytes) { return '0x' + bytes.toString('hex'); }

function buildCorpus(inputFile, directory) {
  const stat = statSync(inputFile);
  const { size } = stat;
  if (!stat.isFile() || size === 0 || size > MAX_CHUNKS * CHUNK_BYTES) throw new Error('invalid corpus source');
  const chunks = Math.max(8, 2 ** Math.ceil(Math.log2(Math.ceil(size / CHUNK_BYTES))));
  const depth = Math.log2(chunks);
  mkdirSync(directory, { mode: 0o755 });
  const digest = createHash('sha256');
  const input = openSync(inputFile, 'r');
  const data = openSync(resolve(directory, 'chunks.bin'), 'wx');
  const leaves = openSync(resolve(directory, levelName(0)), 'wx');
  try {
    // Sequential I/O in batches keeps memory bounded even for multi-GB corpora.
    const batchChunks = 256;
    for (let first = 0; first < chunks; first += batchChunks) {
      const count = Math.min(batchChunks, chunks - first);
      const batch = Buffer.alloc(count * CHUNK_BYTES);
      const position = first * CHUNK_BYTES;
      const actual = Math.max(0, Math.min(batch.length, size - position));
      if (actual > 0) {
        const source = readBytes(input, actual, position);
        digest.update(source);
        source.copy(batch);
      }
      const hashes = Buffer.alloc(count * 32);
      for (let i = 0; i < count; ++i) {
        const offset = i * CHUNK_BYTES;
        leaf(first + i, batch.subarray(offset, offset + CHUNK_BYTES)).copy(hashes, 32 * i);
      }
      writeBytes(data, batch);
      writeBytes(leaves, hashes);
    }
    if (fstatSync(input).size !== size) throw new Error('source changed while building corpus');
  } finally {
    closeSync(input);
    closeSync(data);
    closeSync(leaves);
  }

  for (let level = 1; level <= depth; ++level) {
    const previous = openSync(resolve(directory, levelName(level - 1)), 'r');
    const output = openSync(resolve(directory, levelName(level)), 'wx');
    try {
      const parents = chunks / 2 ** level;
      for (let first = 0; first < parents; first += 512) {
        const count = Math.min(512, parents - first);
        const bytes = readBytes(previous, count * 64, first * 64);
        const hashes = Buffer.alloc(count * 32);
        for (let i = 0; i < count; ++i) {
          const offset = i * 64;
          parent(bytes.subarray(offset, offset + 32), bytes.subarray(offset + 32, offset + 64)).copy(hashes, i * 32);
        }
        writeBytes(output, hashes);
      }
    } finally {
      closeSync(previous);
      closeSync(output);
    }
  }

  const root = hex(readFileSync(resolve(directory, levelName(depth))));
  const manifest = { format: 'kasturi-akshara-v1', root, chunks, chunkBytes: CHUNK_BYTES, sourceBytes: size, sourceSha256: digest.digest('hex') };
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  writeFileSync(resolve(directory, 'manifest.json'), bytes, { flag: 'wx' });
  return { ...manifest, manifestHash: keccak256(bytes) };
}

class CorpusDisk {
  constructor(directory, authenticate) {
    const manifestFile = resolve(directory, 'manifest.json');
    const manifestBytes = readFileSync(manifestFile);
    if (authenticate) authenticate(manifestFile, manifestBytes);
    const manifest = JSON.parse(manifestBytes);
    const { root, chunks, chunkBytes, sourceBytes, sourceSha256 } = manifest;
    const depth = Math.log2(chunks);
    if (manifest.format !== 'kasturi-akshara-v1' || chunkBytes !== CHUNK_BYTES || !Number.isInteger(depth) ||
        chunks < 8 || chunks > MAX_CHUNKS || !Number.isSafeInteger(sourceBytes) || sourceBytes <= 0 ||
        sourceBytes > chunks * CHUNK_BYTES || !/^0x[\da-f]{64}$/.test(root) || !/^[\da-f]{64}$/.test(sourceSha256)) {
      throw new Error('invalid corpus manifest');
    }
    this.info = { ...manifest, manifestHash: keccak256(manifestBytes) };
    this.files = [];
    try {
      const open = (name, size) => {
        const fd = openSync(resolve(directory, name), 'r');
        this.files.push(fd);
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size !== size) throw new Error('invalid corpus data file: ' + name);
        return fd;
      };
      this.data = open('chunks.bin', chunks * CHUNK_BYTES);
      this.levels = [];
      for (let level = 0; level < depth; ++level) this.levels.push(open(levelName(level), chunks * 32 / 2 ** level));
      const rootFile = open(levelName(depth), 32);
      if (hex(readBytes(rootFile, 32, 0)) !== root) throw new Error('corpus root file mismatch');
    } catch (error) {
      this.close();
      throw error;
    }
  }

  metadata() { return { ...this.info }; }

  sample(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.info.chunks) throw new Error('invalid sample index');
    const chunk = readBytes(this.data, CHUNK_BYTES, index * CHUNK_BYTES);
    const siblings = [];
    let node = leaf(index, chunk);
    let position = index;
    for (const file of this.levels) {
      const sibling = readBytes(file, 32, (position ^ 1) * 32);
      siblings.push(hex(sibling));
      node = position & 1 ? parent(sibling, node) : parent(node, sibling);
      position >>= 1;
    }
    if (hex(node) !== this.info.root) throw new Error('disk data failed the Merkle check');
    return { chunk: hex(chunk), siblings };
  }

  close() {
    for (const fd of this.files) closeSync(fd);
    this.files.length = 0;
  }
}

function sequential(seed, rounds) {
  let result = seed;
  for (let i = 0; i < rounds; ++i) result = keccak256(result);
  return result;
}

module.exports = { buildCorpus, CorpusDisk, leaf, parent, hex, sequential, CHUNK_BYTES };
