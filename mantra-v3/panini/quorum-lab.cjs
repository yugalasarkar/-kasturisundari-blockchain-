'use strict';

const { randomBytes } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { parseArgs } = require('node:util');
const { activationId, activationPlan, makePolicy, verifyJournal } = require('./continuation.cjs');
const { approve, createWallet, saveWallet } = require('./wallet.cjs');
const { canonical, requireRule } = require('./format.cjs');

function main() {
  const { values } = parseArgs({ options: Object.fromEntries(['archive','archive-policy','satya-seed','out'].map(name => [name, { type: 'string' }])) });
  requireRule(values.archive && values['archive-policy'] && values.out, 'LAB_ARGUMENTS');
  process.umask(0o077);
  const json = file => JSON.parse(readFileSync(file, 'utf8'));
  const archive = json(values.archive);
  const trusted = json(values['archive-policy']);
  requireRule(makePolicy(trusted).mode === 'quorum', 'ARCHIVE_QUORUM');
  verifyJournal(archive, trusted);
  const { checkpoint, state } = archive.activation;
  const members = Array.from({ length: 4 }, () => createWallet()).sort((a, b) => a.address < b.address ? -1 : 1);
  const policy = members.map(wallet => wallet.keys);
  const next = String(BigInt(checkpoint.height) + 1n);
  const upgrade = { version: '2', height: next, satyaRecords: [] };
  if (values['satya-seed']) {
    upgrade.satyaRecords = json(join(values['satya-seed'], 'records.json'));
    upgrade.importedEditions = json(join(values['satya-seed'], 'editions.json'));
    upgrade.satyaPublisher = members[0].address;
  }
  const consensus = 'bft-v1';
  const upgrades = [upgrade];
  const plan = activationPlan(checkpoint, makePolicy(policy), upgrades, consensus);
  const certificate = members.slice(0, 3).map(wallet => approve(wallet, 'ACTIVATE', activationId(plan)));
  const journal = { activation: { checkpoint, state, certificate, consensus, upgrades }, blocks: [] };
  verifyJournal(journal, policy);
  const root = values.out;
  mkdirSync(root, { mode: 0o700 });
  const write = (file, data) => writeFileSync(file, data, { flag: 'wx', mode: 0o600 });
  write(join(root, 'journal.json'), canonical(journal) + '\n');
  write(join(root, 'policy.json'), canonical(policy) + '\n');
  for (let i = 0; i < members.length; i++) {
    const directory = join(root, 'member-' + i);
    mkdirSync(directory, { mode: 0o700 });
    mkdirSync(join(directory, 'db'), { mode: 0o700 });
    const phrase = randomBytes(32).toString('hex');
    saveWallet(join(directory, 'key.json'), members[i], phrase);
    write(join(directory, 'key.pass'), phrase + '\n');
  }
  console.log(JSON.stringify({ network: plan.network, consensus, members: members.map(wallet => wallet.address), legacyHeight: checkpoint.height,
    legacyHash: checkpoint.hash, firstNativeHeight: next, books: upgrade.importedEditions?.length ?? 0 }));
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
