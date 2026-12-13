'use strict';

const { digest, HASH, requireRule } = require('./format.cjs');

const EMPTY = digest('Mantra/state-tree/empty/v1', []);
const route = key => digest('Mantra/state-tree/key/v1', key);
const rightAt = (hex, bit) => Boolean(parseInt(hex[Math.floor(bit / 4)], 16) & (8 >> (bit % 4)));
const leafHash = (key, value) => digest('Mantra/state-tree/leaf/v1', [key, value.toString()]);
const branchHash = (bit, left, right) => digest('Mantra/state-tree/branch/v1', [String(bit), left, right]);

function leaf(key, value, path) {
  return { key, value, path, size: 1, total: value, hash: leafHash(key, value) };
}

function branch(bit, left, right) {
  return { bit, left, right, hash: branchHash(bit, left.hash, right.hash),
    size: left.size + right.size, total: left.total + right.total };
}

function possible(node, path) {
  while (node?.bit !== undefined) node = rightAt(path, node.bit) ? node.right : node.left;
  return node;
}

function replace(node, entry) {
  if (node.bit === undefined) return entry;
  return rightAt(entry.path, node.bit) ? branch(node.bit, node.left, replace(node.right, entry))
    : branch(node.bit, replace(node.left, entry), node.right);
}

function insert(node, entry, bit) {
  if (node.bit === undefined || node.bit > bit) return rightAt(entry.path, bit) ? branch(bit, node, entry) : branch(bit, entry, node);
  return rightAt(entry.path, node.bit) ? branch(node.bit, node.left, insert(node.right, entry, bit))
    : branch(node.bit, insert(node.left, entry, bit), node.right);
}

function remove(node, path) {
  if (node.bit === undefined) return null;
  if (rightAt(path, node.bit)) {
    const next = remove(node.right, path);
    return next ? branch(node.bit, node.left, next) : node.left;
  }
  const next = remove(node.left, path);
  return next ? branch(node.bit, next, node.right) : node.right;
}

function* entries(node) {
  if (!node) return;
  if (node.bit === undefined) yield [node.key, node.value];
  else { yield* entries(node.left); yield* entries(node.right); }
}

// Branches skip common prefixes. Every path is bounded by the 256-bit key hash.
class StateTree {
  #node;

  constructor(rows = [], root = null) {
    this.#node = root;
    for (const [key, value] of rows) this.set(key, value);
  }

  get root() { return this.#node?.hash ?? EMPTY; }
  get size() { return this.#node?.size ?? 0; }
  get total() { return this.#node?.total ?? 0n; }
  fork() { return new StateTree([], this.#node); }

  get(key) {
    const item = possible(this.#node, route(key));
    return item?.key === key ? item.value : undefined;
  }

  has(key) { return this.get(key) !== undefined; }

  set(key, value) {
    const entry = leaf(key, value, route(key));
    if (!this.#node) { this.#node = entry; return this; }
    const match = possible(this.#node, entry.path);
    if (match.key === key) {
      if (match.value !== value) this.#node = replace(this.#node, entry);
    } else {
      requireRule(match.path !== entry.path, 'STATE_KEY_COLLISION');
      let bit = 0;
      while (rightAt(entry.path, bit) === rightAt(match.path, bit)) bit++;
      this.#node = insert(this.#node, entry, bit);
    }
    return this;
  }

  delete(key) {
    const path = route(key);
    if (possible(this.#node, path)?.key !== key) return false;
    this.#node = remove(this.#node, path);
    return true;
  }

  prove(key) {
    const path = route(key);
    const siblings = [];
    let item = this.#node;
    while (item?.bit !== undefined) {
      const right = rightAt(path, item.bit);
      siblings.push([item.bit, (right ? item.left : item.right).hash]);
      item = right ? item.right : item.left;
    }
    return { leaf: item ? [item.key, item.value.toString()] : null, siblings };
  }

  static verify(key, { leaf: item, siblings }, expectedRoot) {
    requireRule(Array.isArray(siblings) && siblings.length <= 256, 'STATE_PROOF');
    if (item === null) {
      requireRule(siblings.length === 0 && expectedRoot === EMPTY, 'STATE_PROOF');
      return undefined;
    }
    requireRule(Array.isArray(item) && item.length === 2 && typeof item[0] === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(item[1]), 'STATE_PROOF');
    const wanted = route(key), neighbor = route(item[0]);
    let bitBefore = 256;
    let root = leafHash(item[0], item[1]);
    for (let i = siblings.length - 1; i >= 0; i--) {
      const [bit, hash] = siblings[i];
      requireRule(Number.isInteger(bit) && bit >= 0 && bit < bitBefore && HASH.test(hash) &&
        rightAt(wanted, bit) === rightAt(neighbor, bit), 'STATE_PROOF');
      root = rightAt(wanted, bit) ? branchHash(bit, hash, root) : branchHash(bit, root, hash);
      bitBefore = bit;
    }
    requireRule(root === expectedRoot, 'STATE_PROOF');
    return item[0] === key ? BigInt(item[1]) : undefined;
  }

  entries() { return entries(this.#node); }
  *keys() { for (const [key] of this.entries()) yield key; }
  *values() { for (const [, value] of this.entries()) yield value; }
  [Symbol.iterator]() { return this.entries(); }
}

module.exports = { StateTree };
