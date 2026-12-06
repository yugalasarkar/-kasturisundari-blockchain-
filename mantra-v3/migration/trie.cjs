'use strict';

const { decodeRlp, encodeRlp, getBytes, keccak256, toBeHex, zeroPadValue } = require('ethers');
const { check } = require('./legacy.cjs');

const EMPTY_ROOT = keccak256('0x80');
const EMPTY_CODE = keccak256('0x');
const digits = hex => hex.slice(2);
const scalar = value => BigInt(value) === 0n ? '0x' : toBeHex(value);
const integer = value => value === '0x' ? 0n : BigInt(value);

function compact(path, leaf) {
  const odd = path.length % 2;
  const flag = (leaf ? 2 : 0) + odd;
  return '0x' + flag + (odd ? '' : '0') + path;
}

function unpack(hex) {
  const key = digits(hex);
  const flag = Number(key[0]);
  check(Number.isInteger(flag) && flag >= 0 && flag <= 3 && (flag % 2 || key[1] === '0'), 'Invalid trie path');
  return { path: key.slice(flag % 2 ? 1 : 2), leaf: flag >= 2 };
}

function indexedRoot(values) {
  function reference(node) {
    const encoded = encodeRlp(node);
    return getBytes(encoded).length < 32 ? node : keccak256(encoded);
  }
  function branch(rows) {
    if (rows.length === 1) return [compact(rows[0][0], true), rows[0][1]];
    let prefix = '';
    while (rows[0][0].length > prefix.length && rows.every(([key]) => key[prefix.length] === rows[0][0][prefix.length])) {
      prefix += rows[0][0][prefix.length];
    }
    if (prefix) return [compact(prefix, false), reference(branch(rows.map(([key, value]) => [key.slice(prefix.length), value])))];
    const slots = Array.from({ length: 17 }, () => []);
    for (const [key, value] of rows) slots[key ? parseInt(key[0], 16) : 16].push([key.slice(1), value]);
    return slots.slice(0, 16).map(slot => slot.length ? reference(branch(slot)) : '0x')
      .concat(slots[16].length ? slots[16][0][1] : '0x');
  }
  return values.length ? keccak256(encodeRlp(branch(values.map((value, i) => [digits(encodeRlp(scalar(i))), value])))) : EMPTY_ROOT;
}

function prove(root, key, proof) {
  check(Array.isArray(proof) && proof.length <= 65, 'Invalid trie proof length');
  const nodes = new Map(proof.map(encoded => [keccak256(encoded), encoded]));
  let path = digits(key);
  let pointer = root;
  if (root === EMPTY_ROOT && proof.length === 0) return null;
  while (pointer !== '0x') {
    const encoded = Array.isArray(pointer) ? encodeRlp(pointer) : nodes.get(pointer);
    check(encoded, 'Trie proof does not reach the signed root');
    const node = decodeRlp(encoded);
    check(Array.isArray(node), 'Invalid trie node');
    if (node.length === 17) {
      if (!path) return node[16] === '0x' ? null : node[16];
      pointer = node[parseInt(path[0], 16)];
      path = path.slice(1);
      continue;
    }
    check(node.length === 2, 'Invalid trie node length');
    const part = unpack(node[0]);
    if (!path.startsWith(part.path)) return null;
    path = path.slice(part.path.length);
    if (part.leaf) return path ? null : node[1];
    check(part.path.length > 0, 'Invalid trie extension');
    pointer = node[1];
  }
  return null;
}

function accountProof(stateRoot, response) {
  const encoded = prove(stateRoot, keccak256(response.address), response.accountProof);
  const account = encoded === null ? ['0x', '0x', EMPTY_ROOT, EMPTY_CODE] : decodeRlp(encoded);
  check(Array.isArray(account) && account.length === 4 && integer(account[0]) === BigInt(response.nonce) &&
    integer(account[1]) === BigInt(response.balance) && account[2] === response.storageHash &&
    account[3] === response.codeHash, 'RPC balance, nonce or account roots disagree with the verified proof');
  for (const slot of response.storageProof ?? []) {
    const key = keccak256(zeroPadValue(toBeHex(BigInt(slot.key)), 32));
    const value = prove(account[2], key, slot.proof);
    check((value === null ? 0n : integer(decodeRlp(value))) === BigInt(slot.value), 'Storage value disagrees with the proof');
  }
  return encoded !== null;
}

module.exports = { accountProof, indexedRoot, scalar, EMPTY_CODE };
