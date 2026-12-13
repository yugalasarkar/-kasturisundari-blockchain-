'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { networkId } = require('../panini/anchor.cjs');
const { Ledger } = require('../panini/ledger.cjs');
const { NativeChain, activationId, activationPlan, blockId, makePolicy } = require('../panini/continuation.cjs');
const { approve, createWallet, seal } = require('../panini/wallet.cjs');
const { NodeStore } = require('../panini/store.cjs');
const { startNode } = require('../panini/node.cjs');

const hash = value => '0x' + value.repeat(32);

function sandbox() {
  const owner = createWallet();
  const guest = createWallet();
  const operator = createWallet();
  const policy = [operator.keys];
  const config = {
    version: '1', chainId: '31337', genesisHash: hash('10'), baselineHeight: '8', baselineHash: hash('11'),
    inbox: '0x' + '12'.repeat(20), inboxCodeHash: hash('13'),
  };
  const chain = new Ledger(networkId(config));
  chain.lock(owner.address, '100');
  const { state, root } = chain.commitment();
  const checkpoint = { config, height: '14', hash: hash('14'), root, closed: true, closedAt: '14' };
  const plan = activationPlan(checkpoint, makePolicy(policy));
  const activation = { checkpoint, state, certificate: [approve(operator, 'ACTIVATE', activationId(plan))] };
  return { owner, guest, operator, policy, plan, journal: { activation, blocks: [] } };
}

function payment({ owner, guest, plan }, nonce, amount) {
  return seal(owner, { version: '1', network: plan.network, sender: owner.address, nonce: String(nonce),
    validThrough: '80', operation: { kind: 'send', to: guest.address, amount: String(amount) } });
}

async function request(node, path, options) {
  const response = await fetch(node.url + path, options);
  return { status: response.status, data: await response.json() };
}

function submit(node, body) {
  return request(node, '/v1/transactions', {
    method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body,
  });
}

async function until(check) {
  const stop = Date.now() + 12_000;
  while (Date.now() < stop) {
    const value = await check();
    if (value) return value;
    await delay(40);
  }
  throw new Error('node did not reach the expected state');
}

describe('Mantra single-operator network', function () {
  it('produces certified blocks, resumes with the queued transaction, and catches up an independent observer', async function () {
    const root = mkdtempSync(join(tmpdir(), 'mantra-network-'));
    const fixture = sandbox();
    const base = { journal: fixture.journal, policy: fixture.policy };
    const producer = { ...base, operator: fixture.operator, database: join(root, 'producer.sqlite') };
    let first, second, observer;
    try {
      first = await startNode({ ...producer, period: 60_000 });
      const raw = payment(fixture, 1, 25);
      const queued = await submit(first, raw);
      assert.equal(queued.status, 202);
      assert.deepEqual(await submit(first, raw), queued);
      const competing = await submit(first, payment(fixture, 1, 24));
      assert.equal(competing.data.error, 'REPLAY_OR_NONCE');
      const early = await request(first, '/v1/status');
      assert.equal(early.data.height, '14');
      await first.close();
      const port = Number(new URL(first.url).port);

      second = await startNode({ ...producer, period: 100, port });
      observer = await startNode({ ...base, database: join(root, 'observer.sqlite'), peer: ['http://127.0.0.1:1', second.url], period: 100 });
      assert.equal((await submit(observer, raw)).status, 405);
      const receipt = await until(async () => {
        const candidate = await request(observer, '/v1/receipts/' + queued.data.id);
        return candidate.data?.status === 'finalized' && candidate.data;
      });
      assert(receipt.ok);
      assert.equal(receipt.height, '15');
      assert.equal((await submit(second, raw)).status, 200);
      const secondPayment = await submit(second, payment(fixture, 2, 5));
      assert.equal(secondPayment.status, 202);
      await until(async () => (await request(observer, '/v1/status')).data.height === '16');
      const primary = (await request(second, '/v1/status')).data;
      const replica = (await request(observer, '/v1/status')).data;
      assert.deepEqual([primary.height, primary.hash, primary.root], [replica.height, replica.hash, replica.root]);
      const account = (await request(observer, '/v1/account?address=' + encodeURIComponent(fixture.guest.address))).data;
      assert.equal(account.balance, '30');
      assert.equal(replica.mode, 'single-operator');
      assert.equal(replica.threshold, 1);
      const blocks = (await request(observer, '/v1/blocks?after=14')).data;
      assert.equal(blocks[0].block.header.parent, hash('14'));
      assert.equal(blocks.length, 2);
    } finally {
      await Promise.all([first?.close(), second?.close(), observer?.close()]);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rolls back an entire invalid import and refuses to open under a different signed anchor', function () {
    const root = mkdtempSync(join(tmpdir(), 'mantra-import-'));
    const fixture = sandbox();
    const chain = new NativeChain(fixture.journal.activation, fixture.policy);
    const certified = commands => {
      const block = chain.propose(commands);
      const certificate = [approve(fixture.operator, 'BLOCK', blockId(block.header))];
      chain.append(block, certificate);
      return { block, certificate };
    };
    const a = certified([payment(fixture, 1, 9).toString('base64')]);
    const b = certified([payment(fixture, 2, 1).toString('base64')]);
    const invalid = JSON.parse(JSON.stringify(b));
    invalid.certificate[0].signatures.ed25519 = Buffer.alloc(64).toString('base64');
    const path = join(root, 'observer.sqlite');
    const store = new NodeStore(path, fixture.journal, fixture.policy);
    try {
      assert.throws(() => store.ingest([a, invalid]), error => error.code === 'APPROVAL_SIGNATURE');
      assert.equal(store.status().height, '14');
      assert.deepEqual(store.blockRange(14n), []);
      store.ingest([a, b]);
      assert.equal(store.status().hash, chain.parent);
      assert.equal(store.account(fixture.guest.address).balance, '10');
      const other = sandbox();
      assert.throws(() => new NodeStore(path, other.journal, other.policy), error => error.code === 'DB_ANCHOR_MISMATCH');
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
