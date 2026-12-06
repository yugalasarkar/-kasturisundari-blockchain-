'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');
const { networkId } = require('../panini/anchor.cjs');
const { activationPlan, activationId, blockId, makePolicy, NativeChain } = require('../panini/continuation.cjs');
const { importedId, prepareEdition } = require('../panini/editions.cjs');
const { Ledger } = require('../panini/ledger.cjs');
const { NodeStore } = require('../panini/store.cjs');
const { approve, createWallet, seal } = require('../panini/wallet.cjs');
const { startNode } = require('../panini/node.cjs');

const hash = n => '0x' + n.repeat(32);

function fixture(wallets, upgrades) {
  const config = { version: '1', chainId: '31337', genesisHash: hash('10'), baselineHeight: '8', baselineHash: hash('11'),
    inbox: '0x' + '12'.repeat(20), inboxCodeHash: hash('13') };
  const { state, root } = new Ledger(networkId(config)).commitment();
  const checkpoint = { config, height: '14', hash: hash('14'), root, closed: true, closedAt: '14' };
  const policy = wallets.map(wallet => wallet.keys);
  const plan = activationPlan(checkpoint, makePolicy(policy), upgrades);
  const certificate = wallets.slice(0, 3).map(wallet => approve(wallet, 'ACTIVATE', activationId(plan)));
  return { journal: { activation: { checkpoint, state, certificate, upgrades }, blocks: [] }, policy, plan };
}

async function waitFor(action) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const result = await action();
    if (result) return result;
    await delay(40);
  }
  throw new Error('Node did not reach the expected height');
}

describe('Mantra v2 Satya storage', function () {
  it('seeds authenticated text at the upgrade, retains it across a restart, and synchronizes a second copy', async function () {
    const root = mkdtempSync(join(tmpdir(), 'mantra-satya-'));
    const operator = createWallet();
    const bytes = Buffer.from('महाभारतम्।\n'.repeat(1_400));
    const contentSha256 = '0x' + createHash('sha256').update(bytes).digest('hex');
    const record = { id: hash('20'), kind: '0', title: 'महाभारतम्', contentSha256, metadataSha256: hash('30') };
    const { manifest, chunks } = prepareEdition(bytes, { legacyId: record.id, title: record.title, author: '', coverSha256: null });
    const id = importedId(manifest);
    const upgrade = { version: '2', height: '15', satyaRecords: [record], satyaPublisher: operator.address,
      importedEditions: [{ id, manifest }] };
    const config = fixture([operator], [upgrade]);
    const seed = join(root, 'seed.sqlite');
    const source = new DatabaseSync(seed);
    source.exec('CREATE TABLE edition_chunks(edition TEXT, position INTEGER, bytes BLOB) STRICT');
    const insert = source.prepare('INSERT INTO edition_chunks VALUES (?,?,?)');
    for (const [index, chunk] of chunks.entries()) insert.run(id, index, chunk);
    const bad = join(root, 'bad.sqlite');
    assert.throws(() => new NodeStore(bad, config.journal, config.policy), /EDITION_INCOMPLETE/);
    let primary, observer, restarted;
    try {
      const producerFile = join(root, 'producer.sqlite');
      primary = await startNode({ ...config, operator, database: producerFile, editionSeed: seed, period: 100, empty: true });
      observer = await startNode({ ...config, database: join(root, 'observer.sqlite'), editionSeed: seed, peer: primary.url, period: 100 });
      const verified = await waitFor(async () => {
        const response = await fetch(observer.url + '/v1/editions/' + id + '/text');
        return response.ok && Buffer.from(await response.arrayBuffer());
      });
      assert.deepEqual(verified, bytes);
      const [first] = await (await fetch(observer.url + '/v1/blocks?after=14&limit=1')).json();
      assert.equal(first.block.header.version, '2');
      assert.equal(first.block.header.parent, hash('14'));
      await primary.close();
      restarted = await startNode({ ...config, operator, database: producerFile, period: 100 });
      assert.deepEqual(Buffer.from(await (await fetch(restarted.url + '/v1/editions/' + id + '/text')).arrayBuffer()), bytes);
      await restarted.close();
      source.prepare('UPDATE edition_chunks SET bytes=? WHERE position=0').run(Buffer.from('invalid'));
      assert.throws(() => new NodeStore(join(root, 'corrupt.sqlite'), config.journal, config.policy, seed), /EDITION_INCOMPLETE/);
    } finally {
      await Promise.all([primary?.close(), observer?.close(), restarted?.close()]);
      source.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('commits book publishing only at the certified version and rejects a two-member minority', function () {
    const wallets = Array.from({ length: 4 }, () => createWallet());
    const config = fixture(wallets, [{ version: '2', height: '16', satyaRecords: [] }]);
    const chain = new NativeChain(config.journal.activation, config.policy);
    const owner = wallets[0];
    const { manifest, chunks } = prepareEdition(Buffer.from('नमस्ते।\n'.repeat(1_000)),
      { title: 'परीक्षा', author: '', coverSha256: null, legacyId: null });
    const envelope = (nonce, operation) => seal(owner, { version: '1', network: config.plan.network, sender: owner.address,
      validThrough: '100', nonce: String(nonce), operation }).toString('base64');
    const append = (txs, voters = 3) => {
      const block = chain.propose(txs);
      const approvals = wallets.slice(0, voters).map(wallet => approve(wallet, 'BLOCK', blockId(block.header)));
      return chain.append(block, approvals);
    };
    const open = { kind: 'edition-open', manifest };
    assert.throws(() => append([], 2), /QUORUM_THRESHOLD/);
    assert.equal(append([envelope(1, open)]).receipts[0].code, 'EDITION_NATIVE_ONLY');
    const opened = append([envelope(2, open)]);
    const id = opened.receipts[0].edition;
    assert.equal(chain.ledger.version, '2');
    assert.equal(append([envelope(3, { kind: 'edition-seal', edition: id })]).receipts[0].code, 'EDITION_INCOMPLETE');
    assert.equal(append([envelope(4, { kind: 'edition-chunk', edition: id, index: '1', data: chunks[1].toString('base64') })]).receipts[0].code,
      'EDITION_CHUNK_ORDER');
    const commands = chunks.map((data, i) => envelope(5 + i, { kind: 'edition-chunk', edition: id, index: String(i), data: data.toString('base64') }));
    assert(append(commands).receipts.every(receipt => receipt.ok));
    assert.equal(append([envelope(5 + chunks.length, { kind: 'edition-seal', edition: id })]).receipts[0].sealed, true);
  });
});
