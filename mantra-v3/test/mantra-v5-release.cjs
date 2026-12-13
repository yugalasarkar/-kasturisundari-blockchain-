'use strict';

const assert = require('node:assert/strict');
const { readFileSync, mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { Ledger } = require('../panini/ledger.cjs');
const { StateTree } = require('../panini/state-tree.cjs');
const { compile } = require('../panini/language.cjs');
const { NodeStore } = require('../panini/store.cjs');
const { NativeChain, activationId, blockId, mainnetActivationPlan, makePolicy } = require('../panini/continuation.cjs');
const { releaseHashes, releaseId } = require('../panini/upgrade-release.cjs');
const { PHASES, voteSubject } = require('../panini/votes.cjs');
const { approve, createWallet, seal } = require('../panini/wallet.cjs');

function operation(ledger, wallet, nonce, op) {
  return ledger.submit(seal(wallet, { version: '1', network: ledger.network, sender: wallet.address,
    nonce: String(nonce), validThrough: '200', operation: op }), 100n);
}

function quorum() {
  const wallets = Array.from({length:4}, createWallet);
  const keys = wallets.map(wallet => wallet.keys);
  const ledger = new Ledger('a'.repeat(64));
  ledger.version = '3';
  const state = ledger.commitment();
  const mainnetCutover = { version:'3', chainId:'108108', legacyGenesis:'0x'+'1'.repeat(64), height:'499',
    hash:'0x'+'2'.repeat(64), allocationRoot:ledger.network, stateRoot:state.root, importedEditions:[] };
  const plan = mainnetActivationPlan(mainnetCutover, makePolicy(keys), 'bft-v1');
  const signatures = (phase, subject) => wallets.slice(0,3).map(wallet => approve(wallet, phase, subject));
  const activation = { mainnetCutover, state:state.state, consensus:'bft-v1', certificate:signatures('ACTIVATE', activationId(plan)) };
  const commit = chain => {
    const block = chain.propose([]);
    const round = '0';
    const votes = signatures(PHASES.precommit, voteSubject(chain.plan.network, block.header.height, round, blockId(block.header)));
    return {block, certificate:{round,votes}};
  };
  return { activation, keys, signatures, plan, commit };
}

describe('Mantra v5 release and execution', () => {
  it('binds the activation to three distinct hybrid votes, a build and a known ancestor', () => {
    const data = quorum();
    const chain = new NativeChain(data.activation, data.keys);
    chain.ledger.upgradeToV4();
    const manifest = { ...releaseHashes(), network: data.plan.network, version:'5', height:'500', anchorHeight:'499', anchorHash:chain.parent };
    const make = m => ({manifest:m,certificate:data.signatures('PROTOCOL_RELEASE',releaseId(m))});
    assert.throws(() => chain.setRelease({...make(manifest),certificate:make(manifest).certificate.slice(0,2)}), /QUORUM_THRESHOLD/);
    assert.throws(() => chain.setRelease(make({...manifest,engineSha256:'f'.repeat(64)})), /RELEASE_BUILD/);
    assert.throws(() => chain.setRelease(make({...manifest,anchorHash:'0x'+'f'.repeat(64)})), /RELEASE_ANCHOR/);
    chain.setRelease(make(manifest));
    const committed = data.commit(chain);
    assert.equal(committed.block.header.release, releaseId(manifest));
    chain.append(committed.block, committed.certificate);
    assert.equal(chain.ledger.version, '5');
  });

  it('restores a certified persisted checkpoint and rolls back when SQLite already aborted', () => {
    const data = quorum();
    const path = mkdtempSync(join(tmpdir(),'mantra-checkpoint-'));
    const dbPath = join(path, 'state.sqlite');
    const journal = {activation:data.activation,blocks:[]};
    let store;
    try {
      store = new NodeStore(dbPath,journal,data.keys);
      store.ingest([data.commit(store.chain)]);
      assert.equal(store.statements.getCheckpoint.get().height,'500');
      const before = store.status();
      assert.throws(() => store.atomic(() => {
        store.chain.height += 1n;
        store.database.exec('ROLLBACK');
        throw new Error('simulated storage failure');
      }), /simulated storage failure/);
      assert.deepEqual(store.status(), before);
      store.close();store=null;
      store = new NodeStore(dbPath,journal,data.keys);
      assert.deepEqual(store.status(),before);
    } finally {store?.close();rmSync(path,{recursive:true,force:true});}
  });

  it('keeps the v4 interpreter and runs v5 bounded maps, roles and events atomically', () => {
    const owner=createWallet(), member=createWallet(), other=createWallet();
    const ledger=new Ledger('b'.repeat(64));ledger.version='4';
    ledger.lock(owner.address,'100');ledger.lock(member.address,'100');ledger.lock(other.address,'100');
    const old='संविदा निधिः । अधिकारः दर्शय(तिथिः पूर्णाङ्कः) { आवश्यकम् तिथिः = १ । }';
    const legacy=operation(ledger,owner,1,{kind:'deploy',source:old});
    assert.ok(legacy.ok);
    ledger.upgradeToV5();
    const source=readFileSync(join(__dirname,'../examples/संरक्षा.मन्त्र'),'utf8').replace(' १६ ', ' १ ');
    const deployed=operation(ledger,owner,2,{kind:'deploy',source});assert.ok(deployed.ok);
    const credit=operation(ledger,member,1,{kind:'call',contract:deployed.contract,entry:'निक्षेपः',args:[],value:'25'});
    assert.deepEqual(credit.events,[{name:'निक्षेपम्',value:'25'}]);
    const full=operation(ledger,other,1,{kind:'call',contract:deployed.contract,entry:'निक्षेपः',args:[],value:'7'});
    assert.equal(full.code,'MAP_CAPACITY');assert.equal(ledger.balance(other.address),100n);
    const withdrawal={kind:'call',contract:deployed.contract,entry:'मोचनम्',args:[member.address,'5'],value:'0'};
    assert.equal(operation(ledger,member,2,withdrawal).code,'OWNER_REQUIRED');
    assert.deepEqual(operation(ledger,owner,3,withdrawal).events,[{name:'मोचनम्',value:'5'}]);
    assert.equal(ledger.balance(deployed.contract),20n);
    assert.ok(operation(ledger,owner,4,{kind:'call',contract:legacy.contract,entry:'दर्शय',args:['1'],value:'0'}).ok);
    const {state,root}=ledger.commitment();const restored=Ledger.restore(state,root);
    assert.equal(restored.contracts.get(legacy.contract).languageVersion,'1');
    assert.equal(restored.contracts.get(deployed.contract).state.get('लेखाः').items.get(member.address),20n);
    assert.throws(() => compile('संविदा व्रतम् । नियमः तिथिः > ० । अधिकारः पश्य() { आवश्यकम् सत्यम् । }',{vrBuiltins:true}), /Unbound/);
  });

  it('produces sequence-independent account roots and checks membership and absence', () => {
    const rows=[['a',1n],['b',7n],['c',3n],['d',10n]];
    const first=new StateTree(rows), other=new StateTree([...rows].reverse());
    assert.equal(first.root,other.root);assert.equal(first.total,21n);
    const fork=first.fork();fork.set('b',3n);fork.delete('c');
    assert.equal(first.get('b'),7n);assert.equal(first.get('c'),3n);
    assert.equal(fork.root,new StateTree([['a',1n],['b',3n],['d',10n]]).root);
    assert.equal(StateTree.verify('b',fork.prove('b'),fork.root),3n);
    assert.equal(StateTree.verify('c',fork.prove('c'),fork.root),undefined);
    assert.throws(()=>StateTree.verify('b',fork.prove('b'),first.root),/STATE_PROOF/);
  });
});
