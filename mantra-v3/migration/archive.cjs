'use strict';

const { DatabaseSync } = require('node:sqlite');
const { gzipSync, gunzipSync } = require('node:zlib');
const { parseArgs } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { concat, encodeRlp, keccak256, toBeHex, toQuantity } = require('ethers');
const { GENESIS_HASH, CHAIN_ID } = require('../scripts/chain.cjs');
const { commitEvidence } = require('../scripts/qbft-commit.cjs');
const { authenticateBlock, check, checkpoint, rpcAt } = require('./legacy.cjs');
const { indexedRoot, scalar } = require('./trie.cjs');

const BATCH = 40;

function receiptBytes(receipt) {
  const fields = encodeRlp([receipt.status == null ? receipt.root : scalar(receipt.status), scalar(receipt.cumulativeGasUsed),
    receipt.logsBloom, receipt.logs.map(log => [log.address, log.topics, log.data])]);
  return BigInt(receipt.type ?? '0x0') ? concat([toBeHex(BigInt(receipt.type)), fields]) : fields;
}

function verifyRecord(record, height, previousHash) {
  const { block, rawTransactions, receipts } = record;
  check(block?.number === toQuantity(height) && (height === 0 ? block.hash === GENESIS_HASH : block.parentHash === previousHash),
    'Broken history at block ' + height);
  check(commitEvidence(block, { headerSelection: true }).blockHash === block.hash, 'Header hash mismatch at ' + height);
  check(rawTransactions.length === block.transactions.length && receipts.length === rawTransactions.length, 'Missing transaction evidence');
  const txRoot = indexedRoot(rawTransactions);
  const receiptRoot = indexedRoot(receipts.map(receiptBytes));
  check(txRoot === block.transactionsRoot && receiptRoot === block.receiptsRoot, 'Transaction or receipt root mismatch at ' + height);
  let nextLog = 0;
  for (let i = 0; i < rawTransactions.length; i++) {
    const receipt = receipts[i];
    const transaction = keccak256(rawTransactions[i]);
    check(transaction === block.transactions[i] && receipt.transactionHash === transaction && receipt.blockHash === block.hash &&
      receipt.transactionIndex === toQuantity(i) && receipt.blockNumber === block.number, 'Transaction assignment mismatch at ' + height);
    for (const log of receipt.logs) {
      check(log.blockHash === block.hash && log.blockNumber === block.number && log.transactionHash === transaction &&
        log.transactionIndex === toQuantity(i) && log.logIndex === toQuantity(nextLog++) && !log.removed,
      'Log assignment mismatch at ' + height);
    }
  }
  return block.hash;
}

function metadata(db) {
  const row = db.prepare("SELECT value FROM fields WHERE key='checkpoint'").get();
  return row ? JSON.parse(row.value) : null;
}

function archiveStatus(db, pin) {
  const head = db.prepare('SELECT height,hash FROM blocks ORDER BY height DESC LIMIT 1').get();
  const { count } = db.prepare('SELECT count(*) AS count FROM blocks').get();
  return { chainId: pin.chainId, genesisHash: pin.genesisHash, targetHeight: pin.height, targetHash: pin.block.hash,
    storedHeight: head?.height ?? -1, blocks: count, sealed: head?.hash === pin.block.hash && count === pin.height + 1 };
}

async function download(db, pin, rpc, pause) {
  const insert = db.prepare('INSERT INTO blocks (height,hash,record) VALUES (?,?,?)');
  const head = db.prepare('SELECT height,hash FROM blocks ORDER BY height DESC LIMIT 1').get();
  let previous = head?.hash;
  if (head) {
    const [block] = await rpc([['eth_getBlockByNumber', [toQuantity(head.height), false]]]);
    check(block?.hash === previous, 'Archive head diverged');
  }
  for (let start = (head?.height ?? -1) + 1; start <= pin.height;) {
    const count = Math.min(BATCH, pin.height - start + 1);
    const blocks = await rpc(Array.from({ length: count }, (_, i) => ['eth_getBlockByNumber', [toQuantity(start + i), false]]));
    const saved = [];
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      check(block && Array.isArray(block.transactions), 'Missing block at ' + (start + i));
      let receipts = [];
      const rawTransactions = [];
      if (block.transactions.length) {
        [receipts] = await rpc([['eth_getBlockReceipts', [block.number]]]);
        for (let j = 0; j < block.transactions.length; j += BATCH) {
          rawTransactions.push(...await rpc(block.transactions.slice(j, j + BATCH).map(hash => ['eth_getRawTransactionByHash', [hash]])));
        }
      }
      const record = { block, rawTransactions, receipts };
      previous = verifyRecord(record, start + i, previous);
      saved.push([start + i, previous, gzipSync(JSON.stringify(record), { level: 1 })]);
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of saved) insert.run(...row);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    start += count;
    if (start % 15000 === 0 || start === pin.height + 1) console.error('Archived through block', start - 1);
    if (pause) await delay(pause);
  }
  check(previous === pin.block.hash || head?.hash === pin.block.hash, 'Archive does not reach the signed checkpoint');
}

function readRecord(row) { return JSON.parse(gunzipSync(row.record).toString('utf8')); }

function verify(db, pin) {
  let previous;
  let height = 0;
  let transactions = 0;
  let logs = 0;
  for (const row of db.prepare('SELECT * FROM blocks ORDER BY height').iterate()) {
    const decoded = readRecord(row);
    previous = verifyRecord(decoded, height, previous);
    check(previous === row.hash && row.height === height++, 'Archive index diverges from records');
    transactions += decoded.receipts.length;
    for (const receipt of decoded.receipts) logs += receipt.logs.length;
  }
  check(height === pin.height + 1 && previous === pin.block.hash, 'Archive is incomplete');
  return { ...archiveStatus(db, pin), transactions, logs };
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  const { values } = parseArgs({ args, options: { file: { type: 'string' }, rpc: { type: 'string' }, peer: { type: 'string' },
    height: { type: 'string' }, pause: { type: 'string', default: '30' } } });
  check(values.file && ['download', 'verify', 'status'].includes(action), 'Use download, verify or status and --file');
  process.umask(0o077);
  const db = new DatabaseSync(values.file, { readOnly: action !== 'download' });
  try {
    if (action === 'download') {
      db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS fields(key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS blocks(height INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, record BLOB NOT NULL) STRICT;`);
    }
    let pin = metadata(db);
    if (action === 'download') {
      const rpc = rpcAt(values.rpc);
      const peer = rpcAt(values.peer);
      const pause = Number(values.pause);
      check(Number.isSafeInteger(pause) && pause >= 0 && pause <= 2000, 'Invalid pause');
      const target = values.height == null ? pin?.height : Number(values.height);
      const current = await checkpoint(rpc, peer, target);
      if (pin) check(current.height === pin.height && current.block.hash === pin.block.hash, 'Archive target already pinned');
      else db.prepare("INSERT INTO fields VALUES ('checkpoint',?)").run(JSON.stringify(pin = current));
      console.error('Archive checkpoint', pin.height, pin.block.hash);
      await download(db, pin, rpc, pause);
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.exec('PRAGMA journal_mode=DELETE');
    }
    check(pin?.genesisHash === GENESIS_HASH && pin.chainId === CHAIN_ID.toString() &&
      Number(BigInt(pin.block.number)) === pin.height, 'Invalid archive checkpoint');
    authenticateBlock(pin.block);
    console.log(JSON.stringify(action === 'verify' ? verify(db, pin) : archiveStatus(db, pin), null, 2));
  } finally { db.close(); }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { verifyRecord, readRecord, metadata, archiveStatus };
