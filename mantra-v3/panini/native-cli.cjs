'use strict';

const {
  closeSync, fsyncSync, openSync, readFileSync, statSync, writeFileSync,
} = require('node:fs');
const { join } = require('node:path');
const { parseArgs } = require('node:util');
const { canonical, digest, requireRule } = require('./format.cjs');
const { approve, loadWallet, passphrase } = require('./wallet.cjs');
const { Ledger } = require('./ledger.cjs');
const {
  activationId, activationPlan, blockId, makePolicy, openJournal, verifyJournal,
} = require('./continuation.cjs');

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, object) => writeFileSync(path, canonical(object) + '\n', { flag: 'wx' });

function reserveVote(folder, member, phase, network, height, subject) {
  const permissions = statSync(folder);
  requireRule(permissions.isDirectory() && (permissions.mode & 0o077) === 0, 'VOTE_DIRECTORY');
  const key = digest('KasturiChain/सूत्र/local-vote/v1', { member, phase, network, height });
  const path = join(folder, key + '.vote');
  let fd;
  let existing = false;
  try {
    fd = openSync(path, 'wx', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    existing = true;
    fd = openSync(path, 'r');
  }
  try {
    if (existing) requireRule(readFileSync(fd, 'utf8') === subject + '\n', 'DOUBLE_VOTE');
    else writeFileSync(fd, subject + '\n');
    fsyncSync(fd);
  } finally { closeSync(fd); }
  const dir = openSync(folder, 'r');
  try { fsyncSync(dir); } finally { closeSync(dir); }
}

function main() {
  const [action, ...args] = process.argv.slice(2);
  const { values } = parseArgs({ args, options: {
    snapshot: { type: 'string' }, journal: { type: 'string' }, block: { type: 'string' },
    policy: { type: 'string' }, member: { type: 'string', multiple: true, default: [] },
    key: { type: 'string' }, 'passphrase-file': { type: 'string' }, 'vote-directory': { type: 'string' },
    vote: { type: 'string', multiple: true, default: [] },
    transaction: { type: 'string', multiple: true, default: [] }, out: { type: 'string' },
  } });
  const need = (...names) => {
    for (const name of names) if (!values[name]) throw new Error('missing --' + name);
  };

  if (action === 'policy') {
    need('out');
    const keys = values.member.map(file => json(file).keys);
    const policy = makePolicy(keys);
    save(values.out, keys);
    console.log(policy.hash);
    return;
  }

  if (!['plan', 'approve', 'launch', 'propose', 'append', 'verify'].includes(action)) {
    throw new Error('commands: policy, plan, approve, launch, propose, append, verify');
  }
  need('policy');
  const publicKeys = json(values.policy);
  const policy = makePolicy(publicKeys);

  if (action === 'approve') {
    need('key', 'passphrase-file', 'vote-directory', 'out');
    requireRule(Boolean(values.snapshot) !== Boolean(values.block), 'APPROVAL_SOURCE');
    const wallet = loadWallet(values.key, passphrase(values['passphrase-file']));
    requireRule(policy.identities.has(wallet.address), 'APPROVAL_MEMBER');
    let phase, network, height, subject;
    if (values.snapshot) {
      const data = json(values.snapshot);
      const plan = activationPlan(data.checkpoint, policy, data.upgrades, data.consensus);
      requireRule(data.state.network === plan.priorNetwork, 'CUTOVER_NETWORK');
      Ledger.restore(data.state, data.checkpoint.root);
      network = digest('KasturiChain/सूत्र/legacy-lineage/v1', {
        chainId: data.checkpoint.config.chainId, genesisHash: plan.legacyGenesis,
      });
      height = plan.height;
      phase = 'ACTIVATE';
      subject = activationId(plan);
    } else {
      need('journal');
      const { chain } = openJournal(json(values.journal), publicKeys);
      const block = json(values.block);
      const independentlyProposed = chain.propose(block.transactions);
      requireRule(canonical(independentlyProposed) === canonical(block), 'BLOCK_DIVERGENCE');
      ({ network, height } = block.header);
      phase = 'BLOCK';
      subject = blockId(block.header);
    }
    reserveVote(values['vote-directory'], wallet.address, phase, network, height, subject);
    save(values.out, approve(wallet, phase, subject));
    console.log(subject);
    return;
  }

  if (action === 'plan' || action === 'launch') {
    need('snapshot', 'out');
    const data = json(values.snapshot);
    const plan = activationPlan(data.checkpoint, policy, data.upgrades, data.consensus);
    requireRule(data.state.network === plan.priorNetwork, 'CUTOVER_NETWORK');
    Ledger.restore(data.state, data.checkpoint.root);
    if (action === 'plan') {
      save(values.out, plan);
      console.log(activationId(plan));
      return;
    }
    const journal = { activation: { checkpoint: data.checkpoint, state: data.state,
      certificate: values.vote.map(json) }, blocks: [] };
    if (data.upgrades) journal.activation.upgrades = data.upgrades;
    if (data.consensus) journal.activation.consensus = data.consensus;
    verifyJournal(journal, publicKeys);
    save(values.out, journal);
    return;
  }

  need('journal');
  const journal = json(values.journal);
  if (action === 'verify') {
    const result = verifyJournal(journal, publicKeys);
    if (values.out) save(values.out, result);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  need('out');
  const { chain } = openJournal(journal, publicKeys);
  if (action === 'propose') {
    const candidate = chain.propose(values.transaction.map(file => readFileSync(file).toString('base64')));
    save(values.out, candidate);
    console.log(blockId(candidate.header));
  } else {
    need('block');
    const block = json(values.block);
    const certificate = values.vote.map(json);
    const receipt = chain.append(block, certificate);
    journal.blocks.push({ block, certificate });
    save(values.out, journal);
    console.log(JSON.stringify(receipt, null, 2));
  }
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.code || 'ERROR', error.message); process.exitCode = 1; }
}
module.exports = { reserveVote };
