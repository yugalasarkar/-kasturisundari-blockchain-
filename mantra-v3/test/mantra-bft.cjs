'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { networkId } = require('../panini/anchor.cjs');
const { activationId, activationPlan, makePolicy } = require('../panini/continuation.cjs');
const { Ledger } = require('../panini/ledger.cjs');
const { startNode } = require('../panini/node.cjs');
const { approve, createWallet, seal } = require('../panini/wallet.cjs');

const hash = value => '0x' + value.repeat(32);
const pre = 'bft-v1';

async function ports() {
  const sockets = Array.from({ length: 4 }, () => createServer());
  for (const server of sockets) server.listen(0, '127.0.0.1');
  await Promise.all(sockets.map(server => once(server, 'listening')));
  const values = sockets.map(server => server.address().port);
  await Promise.all(sockets.map(server => new Promise(resolve => server.close(resolve))));
  return values;
}

async function until(callback) {
  const end = Date.now() + 22_000;
  while (Date.now() < end) {
    const result = await callback();
    if (result) return result;
    await delay(80);
  }
  throw new Error('Quorum integration timed out');
}

async function read(node, path = 'status') {
  return (await fetch(node.url + '/v1/' + path)).json();
}

describe('Mantra four-validator hybrid consensus lab', function () {
  this.timeout(60_000);

  it('changes rounds with an absent proposer, halts below quorum, and resumes from durable validator state', async function () {
    const root = mkdtempSync(join(tmpdir(), 'mantra-bft-'));
    const wallets = Array.from({ length: 4 }, () => createWallet()).sort((a, b) => a.address < b.address ? -1 : 1);
    const owner = createWallet();
    const recipient = createWallet();
    const policy = wallets.map(wallet => wallet.keys);
    const config = { version: '1', chainId: '31337', genesisHash: hash('10'), baselineHeight: '8', baselineHash: hash('11'),
      inbox: '0x' + '12'.repeat(20), inboxCodeHash: hash('13') };
    const ledger = new Ledger(networkId(config));
    ledger.lock(owner.address, '100');
    const { state, root: stateRoot } = ledger.commitment();
    const checkpoint = { config, height: '14', hash: hash('14'), root: stateRoot, closed: true, closedAt: '14' };
    const upgrades = [{ version: '2', height: '15', satyaRecords: [] }];
    const plan = activationPlan(checkpoint, makePolicy(policy), upgrades, pre);
    const certificate = wallets.slice(1).map(wallet => approve(wallet, 'ACTIVATE', activationId(plan)));
    const journal = { activation: { checkpoint, state, certificate, upgrades, consensus: pre }, blocks: [] };
    const peers = await ports();
    const nodes = [];
    async function connect(index) {
      nodes[index] = await startNode({ policy, journal, database: join(root, `${index}.sqlite`), port: peers[index],
        validator: wallets[index], peers: peers.filter((_, i) => i !== index).map(port => `http://127.0.0.1:${port}`),
        period: 100, roundTimeout: 450 });
    }

    try {
      await Promise.all([1,2,3].map(connect));
      const tx = seal(owner, { version: '1', sender: owner.address, network: plan.network, nonce: '1', validThrough: '100',
        operation: { kind: 'send', to: recipient.address, amount: '25' } });
      const response = await fetch(nodes[1].url + '/v1/transactions', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: tx });
      assert.equal(response.status, 202);
      const { id } = await response.json();
      const result = await until(async () => {
        const data = await read(nodes[3], 'receipts/' + id);
        return data.status === 'finalized' && data;
      });
      assert(result.ok);
      const first = await until(async () => (await read(nodes[1], 'blocks?after=14&limit=1'))[0]);
      assert.equal(first.block.header.parent, hash('14'));
      assert.equal(first.block.header.version, '2');
      assert(Number(first.certificate.round) > 0);
      assert.equal(first.certificate.votes.length, 3);
      await nodes[3].close();
      await delay(900);
      const halted = BigInt((await read(nodes[1])).height);
      await delay(1300);
      assert.equal(BigInt((await read(nodes[1])).height), halted);

      await connect(3);
      await until(async () => BigInt((await read(nodes[1])).height) > halted);
      const row = await until(async () => {
        const results = await Promise.all([1,2,3].map(i => read(nodes[i], `blocks?after=${halted}&limit=1`)));
        return results.every(items => items.length === 1) && results.map(items => items[0]);
      });
      assert(row.every(item => item.block.header.root === row[0].block.header.root));
      assert.equal((await read(nodes[3], 'account?address=' + encodeURIComponent(recipient.address))).balance, '25');
    } finally {
      await Promise.all(nodes.map(node => node.close()));
      rmSync(root, { recursive: true, force: true });
    }
  });
});
