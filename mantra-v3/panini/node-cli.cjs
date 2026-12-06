'use strict';

const { readFileSync, statSync } = require('node:fs');
const { dirname } = require('node:path');
const { parseArgs } = require('node:util');
const { requireRule } = require('./format.cjs');
const { loadWallet, passphrase } = require('./wallet.cjs');
const { startNode } = require('./node.cjs');

const json = path => JSON.parse(readFileSync(path, 'utf8'));

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  const { values } = parseArgs({ args, options: {
    journal: { type: 'string' }, policy: { type: 'string' }, database: { type: 'string' },
    key: { type: 'string' }, 'passphrase-file': { type: 'string' }, peer: { type: 'string' }, 'edition-seed': { type: 'string' },
    neighbor: { type: 'string', multiple: true, default: [] }, 'round-timeout': { type: 'string', default: '1500' },
    'tls-cert': { type: 'string' }, 'tls-key': { type: 'string' }, 'tls-ca': { type: 'string' }, bind: { type: 'string' }, 'listen-bind': { type: 'string' },
    period: { type: 'string', default: '4000' }, port: { type: 'string', default: '9041' },
    empty: { type: 'boolean', default: false },
  } });
  if (!['produce', 'observe', 'validate'].includes(mode) || !values.journal || !values.policy || !values.database ||
      (mode !== 'observe' && (!values.key || !values['passphrase-file'] || values.peer)) ||
      (mode === 'observe' && (values.key || values['passphrase-file'] || values.empty))) {
    throw new Error('usage: node panini/node-cli.cjs produce|observe|validate --journal FILE --policy FILE --database FILE [--key FILE --passphrase-file FILE | --peer http://127.0.0.1:PORT]');
  }
  process.umask(0o077);
  const storage = statSync(dirname(values.database));
  requireRule(storage.isDirectory() && (storage.mode & 0o077) === 0, 'DATABASE_DIRECTORY');
  const signer = mode !== 'observe' ? loadWallet(values.key, passphrase(values['passphrase-file'])) : null;
  const tlsFiles = ['tls-cert','tls-key','tls-ca'];
  const protectedPeer = tlsFiles.some(name => values[name]) || values.bind;
  requireRule(!protectedPeer || tlsFiles.every(name => values[name]), 'TLS_CONFIGURATION');
  const tls = protectedPeer ? { cert: readFileSync(values['tls-cert']), key: readFileSync(values['tls-key']),
    ca: readFileSync(values['tls-ca']), bind: values.bind } : undefined;
  const report = (event, value) => console.log(JSON.stringify({ event,
    ...(value instanceof Error ? { code: value.code || value.name, message: value.message } : value) }));
  const node = await startNode({ database: values.database, journal: json(values.journal), policy: json(values.policy),
    operator: mode === 'produce' ? signer : null, validator: mode === 'validate' ? signer : null, peers: values.neighbor,
    peer: values.peer, roundTimeout: Number(values['round-timeout']), editionSeed: values['edition-seed'], tls, listenBind: values['listen-bind'],
    port: Number(values.port), period: Number(values.period), empty: values.empty, report });
  report('listening', { url: node.url, role: mode });
  const stop = async () => {
    try { await node.close(); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

main().catch(error => { console.error(error.code || 'ERROR', error.message); process.exitCode = 1; });
