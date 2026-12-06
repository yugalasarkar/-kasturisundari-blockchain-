'use strict';

const { createServer } = require('node:http');
const { readFileSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { parseArgs } = require('node:util');
const { archiveStatus, metadata, readRecord, verifyRecord } = require('./archive.cjs');
const { authenticateBlock, check } = require('./legacy.cjs');
const { validatePlan } = require('./plan.cjs');

function respond(response, status, payload, contentType = 'application/json; charset=utf-8') {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  response.writeHead(status, { 'content-type': contentType, 'content-length': body.length,
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  response.end(body);
}

function startGateway(plan, archive, port) {
  validatePlan(plan);
  check(Number.isSafeInteger(port) && port >= 0 && port <= 65535, 'Invalid gateway port');
  const { anchor, catalogRoot } = plan.commitment;
  const { catalog } = plan;
  const byId = new Map(catalog.records.map(record => [record.id, record]));
  const file = archive ? new DatabaseSync(archive, { readOnly: true }) : null;
  let findBlock;
  try {
    if (file) {
      const pin = metadata(file);
      check(pin.chainId === anchor.chainId && pin.genesisHash === anchor.legacyGenesis && pin.block.hash === anchor.blockHash &&
        pin.block.stateRoot === anchor.stateRoot && archiveStatus(file, pin).sealed, 'Archive must reach the authenticated migration checkpoint');
      authenticateBlock(pin.block);
      findBlock = file.prepare(`SELECT blocks.*, (SELECT hash FROM blocks WHERE height = ?) AS previousHash FROM blocks WHERE height = ?`);
    }
  } catch (error) {
    file?.close();
    throw error;
  }
  const server = createServer((request, response) => {
    try {
      if (request.method !== 'GET') return respond(response, 405, { error: 'READ_ONLY' });
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.pathname === '/v1/status') return respond(response, 200, { name: 'Mantra Migration Rehearsal', anchor, catalogRoot,
        archivedHistory: Boolean(file), active: false });
      if (url.pathname === '/v1/satya/records') return respond(response, 200, { publisher: catalog.publisher, catalogRoot, records: catalog.records });
      const id = /^\/v1\/satya\/records\/(0x[0-9a-f]{64})$/.exec(url.pathname)?.[1];
      if (id && byId.has(id)) return respond(response, 200, byId.get(id));
      if (url.pathname === '/v1/satya/assets') return respond(response, 200, { nfts: catalog.nfts, listings: catalog.listings, proceeds: catalog.proceeds });
      if (url.pathname === '/v1/satya/edition/archive') {
        return respond(response, 200, Buffer.from(catalog.edition.archiveBase64, 'base64'), 'application/octet-stream');
      }
      if (url.pathname === '/v1/commerce/payments') return respond(response, 200, { throughHeight: anchor.height, payments: catalog.invoices });
      const height = /^\/v1\/history\/blocks\/(0|[1-9][0-9]{0,15})$/.exec(url.pathname)?.[1];
      if (height && BigInt(height) <= BigInt(anchor.height) && findBlock) {
        const row = findBlock.get(Number(height) - 1, Number(height));
        const decoded = readRecord(row);
        check(verifyRecord(decoded, Number(height), row.previousHash) === row.hash, 'Archive block mismatch');
        return respond(response, 200, decoded);
      }
      return respond(response, 404, { error: 'NOT_FOUND' });
    } catch (error) {
      console.error(error.message);
      return respond(response, 500, { error: 'ARCHIVE_OR_CATALOG_ERROR' });
    }
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 5000;
  server.maxConnections = 24;
  server.once('close', () => file?.close());
  return server.listen(port, '127.0.0.1');
}

function main() {
  const { values } = parseArgs({ options: { plan: { type: 'string' }, archive: { type: 'string' }, port: { type: 'string', default: '19043' } } });
  check(values.plan, 'Use --plan with an optional --archive');
  const server = startGateway(JSON.parse(readFileSync(values.plan, 'utf8')), values.archive, Number(values.port));
  server.once('listening', () => console.log('Mantra rehearsal API listening on ' + server.address().address + ':' + server.address().port));
  process.once('SIGTERM', () => server.close());
  process.once('SIGINT', () => server.close());
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { startGateway };
