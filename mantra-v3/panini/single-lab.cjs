'use strict';

const { randomBytes } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { parseArgs } = require('node:util');
const { activationId, activationPlan, makePolicy, verifyJournal } = require('./continuation.cjs');
const { approve, createWallet, saveWallet, seal } = require('./wallet.cjs');
const { canonical, requireRule } = require('./format.cjs');

function main() {
  const { values } = parseArgs({ options: {
    archive: { type: 'string' }, 'archive-policy': { type: 'string' }, out: { type: 'string' },
    'state-v2': { type: 'boolean' }, 'satya-records': { type: 'string' },
    'satya-editions': { type: 'string' },
  } });
  if (!values.archive || !values['archive-policy'] || !values.out) {
    throw new Error('usage: npm run mantra:single-lab -- --archive FILE --archive-policy FILE --out NEW_DIRECTORY');
  }
  process.umask(0o077);
  const json = path => JSON.parse(readFileSync(path, 'utf8'));
  const archive = json(values.archive);
  const previousPolicy = json(values['archive-policy']);
  requireRule(makePolicy(previousPolicy).mode === 'quorum', 'ARCHIVE_QUORUM');
  verifyJournal(archive, previousPolicy);
  const { checkpoint, state } = archive.activation;
  const operator = createWallet();
  const policy = [operator.keys];
  requireRule(!values['satya-records'] || values['state-v2'], 'PROTOCOL_UPGRADE_VERSION');
  const upgrades = values['state-v2'] ? [{ version: '2', height: String(BigInt(checkpoint.height) + 1n),
    satyaRecords: values['satya-records'] ? json(values['satya-records']) : [] }] : [];
  if (values['satya-editions']) {
    requireRule(values['state-v2'] && values['satya-records'], 'SATYA_IMPORT_RECORD');
    upgrades[0].importedEditions = json(values['satya-editions']);
    upgrades[0].satyaPublisher = operator.address;
  }
  const plan = activationPlan(checkpoint, makePolicy(policy), upgrades);
  const journal = { activation: {
    checkpoint, state, certificate: [approve(operator, 'ACTIVATE', activationId(plan))],
  }, blocks: [] };
  if (upgrades.length) journal.activation.upgrades = upgrades;
  verifyJournal(journal, policy);

  const demo = createWallet();
  const source = readFileSync(join(__dirname, '..', 'examples', 'निधिः.मन्त्र'), 'utf8');
  const demoTransaction = seal(demo, { version: '1', network: plan.network, sender: demo.address,
    nonce: '1', validThrough: String(BigInt(plan.height) + 1000n), operation: { kind: 'deploy', source } });
  const root = values.out;
  mkdirSync(root, { mode: 0o700 });
  for (const folder of ['bootstrap', 'operator', 'demo', 'producer', 'observer']) {
    mkdirSync(join(root, folder), { mode: 0o700 });
  }
  const write = (path, content) => writeFileSync(join(root, path), content, { flag: 'wx', mode: 0o600 });
  const phrase = randomBytes(32).toString('hex');
  saveWallet(join(root, 'operator', 'key.json'), operator, phrase);
  write('operator/key.pass', phrase + '\n');
  write('bootstrap/policy.json', canonical(policy) + '\n');
  write('bootstrap/journal.json', canonical(journal) + '\n');
  write('demo/deploy.tx', demoTransaction);
  console.log(JSON.stringify({ name: 'Mantra', legacyChainId: checkpoint.config.chainId,
    legacyHeight: checkpoint.height, legacyHash: checkpoint.hash, anchoredRoot: checkpoint.root,
    network: plan.network, operator: operator.address }));
}

if (require.main === module) {
  try { main(); }
  catch (error) { console.error(error.code || 'ERROR', error.message); process.exitCode = 1; }
}
