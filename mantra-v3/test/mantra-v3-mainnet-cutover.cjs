'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { AbiCoder, Wallet, keccak256 } = require('ethers');

const { Ledger } = require('../panini/ledger.cjs');
const { mainnetActivationPlan, activationId, makePolicy, verifyJournal } = require('../panini/continuation.cjs');
const { approve, createWallet, seal } = require('../panini/wallet.cjs');
const { prepareEdition } = require('../panini/editions.cjs');
const { restoreRtaState } = require('../panini/rta-native.cjs');
const { BIND_TYPES, restoreLegacyPending, restoreSatyaNfts } = require('../panini/legacy-cutover.cjs');
const { startNode } = require('../panini/node.cjs');
const { digest, MAX_VALUE } = require('../panini/format.cjs');
const { buildMainnetCutoverState } = require('../migration/cutover.cjs');
const { miningWindow, nativeChallenge, sampleIndices } = require('../migration/rta.cjs');
const { CHUNK_BYTES, hex, leaf, parent, sequential } = require('../scripts/corpus-data.cjs');
const { CAP, YEAR_BLOCKS } = require('../scripts/chain.cjs');

const ABI = AbiCoder.defaultAbiCoder();

async function waitFor(fn, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) { lastErr = e; }
    await new Promise(r => setTimeout(r, 80));
  }
  throw lastErr || new Error('Timed out waiting for condition');
}

async function getJson(url) {
  const res = await fetch(url);
  assert.equal(res.ok, true, 'GET ' + url + ' failed: ' + res.status);
  return res.json();
}

async function submitTx(url, bytes) {
  const res = await fetch(url + '/v1/transactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  const body = await res.json();
  assert.ok(res.status === 200 || res.status === 202, 'POST tx failed: ' + JSON.stringify(body));
  return body;
}

function buildTestCorpus(count = 8) {
  const chunks = Array.from({ length: count }, (_, i) => {
    const buf = Buffer.alloc(CHUNK_BYTES);
    buf.write(`KasturiChain Akshara chunk ${i}\n`, 'utf8');
    return buf;
  });
  let level = chunks.map((c, i) => leaf(i, c));
  const levels = [level];
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(parent(level[i], level[i + 1]));
    level = next;
    levels.push(level);
  }
  const root = hex(level[0]);
  const proofFor = idx => {
    const siblings = [];
    let cur = idx;
    for (let d = 0; d < levels.length - 1; d++) {
      siblings.push(hex(levels[d][cur ^ 1]));
      cur >>>= 1;
    }
    return { chunk: hex(chunks[idx]), siblings };
  };
  return { root, chunks: String(count), depth: String(Math.log2(count)), manifestHash: '0x' + '22'.repeat(32), proofFor };
}

function solveWork(task, corpus) {
  const indices = sampleIndices(task.seed, BigInt(corpus.chunks));
  const samples = indices.map(i => corpus.proofFor(i));
  const result = sequential(task.seed, Number(task.rounds));
  const target = BigInt(task.target);
  for (let nonce = 0n; nonce < 1_000_000n; nonce++) {
    const h = BigInt(keccak256(ABI.encode(['bytes32', 'bytes32', 'uint64'], [task.seed, result, nonce])));
    if (h <= target) return { nonce: nonce.toString(), result, samples };
  }
  throw new Error('Could not find PoW nonce');
}

async function launchFourValidators(dir, journal, policy, members, editionSeed) {
  const basePort = 21100 + Math.floor(Math.random() * 1500);
  const urls = members.map((_, i) => `http://127.0.0.1:${basePort + i}`);
  const nodes = [];
  try {
    for (let i = 0; i < members.length; i++) {
      const peers = urls.filter((_, j) => j !== i);
      const node = await startNode({
        database: join(dir, `member-${i}.sqlite`),
        journal,
        policy,
        validator: members[i],
        peers,
        editionSeed,
        port: basePort + i,
        period: 120,
        roundTimeout: 600,
      });
      nodes.push(node);
    }
    return nodes;
  } catch (err) {
    await Promise.all(nodes.map(n => n.close()));
    throw err;
  }
}

describe('Mantra v3 real mainnet 108108 cutover, legacy claim cutoff, native Proof of Rta, and Satya v3', function () {
  this.timeout(90000);

  it('activates a 4-validator BFT v3 chain directly from the real 108108 block 281402 opening plan and serves full books', async function () {
    const planPath = join(__dirname, '..', 'out', 'mantra-mainnet-opening-plan.json');
    const invPath = join(__dirname, '..', 'out', 'mantra-mainnet-inventory-verified.json');
    const seedDir = join(__dirname, '..', 'out', 'mantra-shastra-seed');
    if (!existsSync(planPath) || !existsSync(invPath) || !existsSync(seedDir)) this.skip();

    const plan = JSON.parse(readFileSync(planPath, 'utf8'));
    const inventory = JSON.parse(readFileSync(invPath, 'utf8'));
    const members = Array.from({ length: 4 }, () => createWallet()).sort((a, b) => (a.address < b.address ? -1 : 1));
    const { journal, policy, activation, importedEditions } = buildMainnetCutoverState({
      plan, inventory, seedDir, validatorMembers: members, claimCutoffBlocks: 10000n,
    });

    assert.equal(activation.chainId, '108108');
    assert.equal(activation.height, '281403');
    assert.equal(activation.parent, '0xa321a20d9adc6ef036f86828b0cb2ff31d8fa33c804cd2c5e6951b9ee6cf92ce');
    assert.equal(importedEditions.length, 12);

    const dir = mkdtempSync(join(tmpdir(), 'mantra-v3-mainnet-'));
    let nodes = [];
    try {
      nodes = await launchFourValidators(dir, journal, policy, members, join(seedDir, 'edition-seed.sqlite'));
      await waitFor(async () => {
        const st = await getJson(nodes[0].url + '/v1/status');
        return BigInt(st.height) >= 281403n ? st : null;
      });
      const st = await getJson(nodes[0].url + '/v1/status');
      assert.equal(st.version, '3');
      assert.equal(st.mode, 'quorum');
      assert.ok(BigInt(st.height) >= 281403n);

      const blocks = await getJson(nodes[0].url + '/v1/blocks?after=281402&limit=1');
      assert.equal(blocks[0].block.header.height, '281403');
      assert.equal(blocks[0].block.header.parent, '0xa321a20d9adc6ef036f86828b0cb2ff31d8fa33c804cd2c5e6951b9ee6cf92ce');
      assert.equal(blocks[0].certificate.votes.length, 3);

      const { records } = await getJson(nodes[0].url + '/v1/satya/records');
      assert.equal(records.length, 23);
      const { nfts } = await getJson(nodes[0].url + '/v1/nfts');
      assert.equal(nfts.length, 12);
      const { rta } = await getJson(nodes[0].url + '/v1/rta');
      assert.equal(rta.forkBlock, '160000');
      assert.equal(rta.successfulEpochs, '1');
      const { legacyPending } = await getJson(nodes[0].url + '/v1/legacy-pending');
      assert.equal(legacyPending.entries.length, 6);

      // Verify full text retrieval of an imported book (Ananga-Manjari-Samputika) byte-for-byte
      const ananga = records.find(r => r.title.includes('Anaṅga-Mañjarī'));
      assert.ok(ananga && ananga.nativeEditionId);
      const textRes = await fetch(`${nodes[0].url}/v1/editions/${ananga.nativeEditionId}/text`);
      assert.equal(textRes.status, 200);
      const buf = Buffer.from(await textRes.arrayBuffer());
      assert.equal('0x' + createHash('sha256').update(buf).digest('hex'), ananga.contentSha256);
    } finally {
      await Promise.all(nodes.map(n => n.close()));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('executes on-chain legacy-claim with cutoff, native Proof of Rta mining/settlement, and native Satya book publishing + NFT transfer', async function () {
    const members = Array.from({ length: 4 }, () => createWallet()).sort((a, b) => (a.address < b.address ? -1 : 1));
    const policy = members.map(w => w.keys);
    const legacyFounder = Wallet.createRandom();
    const legacyLate = Wallet.createRandom();
    const nativeFounder = createWallet();
    const nativeLate = createWallet();
    const nativeRecipient = createWallet();

    const corpus = buildTestCorpus(8);
    const allocationRoot = digest('Mantra/test/v3-plan', { f: legacyFounder.address, l: legacyLate.address });
    const legacyGenesis = '0x1a6c9aeaf0ed49a61609d6fb0f5cc9f1128f254d7415c4848a82c6e77e746985';
    const checkpointHash = '0x' + 'ab'.repeat(32);
    const checkpointHeight = 160000n;
    const claimCutoffHeight = checkpointHeight + 2n; // blocks 160001..160002 allow claims; >=160003 rejects!

    const ledger = new Ledger(allocationRoot);
    ledger.version = '3';
    const founderWei = 500n * 10n ** 18n;
    const bondWei = 100n * 10n ** 18n;
    const lateWei = 25n * 10n ** 18n;
    ledger.locked = founderWei + bondWei + lateWei;
    const tokenId = '108';
    ledger.satyaNfts = restoreSatyaNfts([
      [tokenId, { owner: null, legacyOwner: legacyFounder.address.toLowerCase(), recordId: '0x' + '33'.repeat(32), tokenUri: 'ipfs://test-meta' }],
    ]);
    ledger.legacyPending = restoreLegacyPending({
      allocationRoot,
      chainId: '108108',
      legacyGenesis,
      checkpointHeight: checkpointHeight.toString(),
      checkpointHash,
      claimCutoffHeight: claimCutoffHeight.toString(),
      entries: [
        [legacyFounder.address.toLowerCase(), {
          wei: founderWei.toString(), miningBondWei: bondWei.toString(), validatorBondWei: '0',
          nfts: [tokenId], roles: ['satya-publisher', 'akshara-governor'],
        }],
        [legacyLate.address.toLowerCase(), {
          wei: lateWei.toString(), miningBondWei: '0', validatorBondWei: '0', nfts: [], roles: [],
        }],
      ],
    });
    // Easy target (MAX_VALUE >> 2n) so test mines in milliseconds, real epoch window 160000..160108
    const easyTarget = (MAX_VALUE >> 2n).toString();
    ledger.rta = restoreRtaState({
      forkBlock: '160000',
      yearBlocks: String(YEAR_BLOCKS),
      endBlock: String(160000n + 500n * BigInt(YEAR_BLOCKS)),
      maxMined: CAP.toString(),
      bondWei: bondWei.toString(),
      mintRequested: '0',
      mintFulfilled: '0',
      minedPaid: '0',
      postedBonds: '0',
      successfulEpochs: '0',
      governor: null,
      anchor: { epoch: '0', start: '160000', nextStart: '160108', target: easyTarget },
      corpora: [{ startEpoch: '0', root: corpus.root, chunks: corpus.chunks, depth: corpus.depth, manifestHash: corpus.manifestHash }],
      miners: [],
      epochs: [],
    });

    const { state, root: stateRoot } = ledger.commitment();
    const mainnetCutover = {
      version: '3', chainId: '108108', legacyGenesis, height: checkpointHeight.toString(),
      hash: checkpointHash, allocationRoot, stateRoot, importedEditions: [],
    };
    const activation = mainnetActivationPlan(mainnetCutover, makePolicy(policy), 'bft-v1');
    const certificate = members.slice(0, 3).map(w => approve(w, 'ACTIVATE', activationId(activation)));
    const journal = { activation: { mainnetCutover, state, certificate, consensus: 'bft-v1' }, blocks: [] };
    const { chain } = require('../panini/continuation.cjs').openJournal(journal, policy);
    const network = chain.plan.network;

    const commitBlock = txs => {
      const block = chain.propose(txs.map(b => b.toString('base64')));
      const id = require('../panini/continuation.cjs').blockId(block.header);
      const { voteSubject } = require('../panini/votes.cjs');
      const subject = voteSubject(network, block.header.height, '0', id);
      const votes = members.slice(0, 3).map(w => approve(w, 'BFT_PRECOMMIT', subject));
      return chain.append(block, { round: '0', votes });
    };

    // 1. Block 160001: legacy-claim succeeds for founder (balance + 100 NILA mining bond + NFT + roles!)
    const domain = { name: 'KasturiChain Mantra Wallet Migration', version: '1', chainId: '108108', salt: legacyGenesis };
    const founderSig = await legacyFounder.signTypedData(domain, BIND_TYPES, {
      legacyOwner: legacyFounder.address, checkpointHeight: checkpointHeight.toString(),
      checkpointHash, allocationRoot: '0x' + allocationRoot,
      nativeNetwork: '0x' + network, nativeAccount: nativeFounder.address,
    });
    const claimTx = seal(nativeFounder, {
      version: '1', network, sender: nativeFounder.address, nonce: '1', validThrough: '160200',
      operation: { kind: 'legacy-claim', legacyAddress: legacyFounder.address.toLowerCase(), legacySignature: founderSig },
    });
    const r1 = commitBlock([claimTx]);
    assert.equal(r1.receipts[0].ok, true);
    assert.equal(chain.ledger.balance(nativeFounder.address), founderWei);
    assert.equal(chain.ledger.rta.miners.get(nativeFounder.address).bond, bondWei.toString());
    assert.equal(chain.ledger.satyaNfts.get(tokenId).owner, nativeFounder.address);
    assert.equal(chain.ledger.satyaPublisher, nativeFounder.address);
    assert.equal(chain.ledger.rta.governor, nativeFounder.address);

    // 2. Block 160002: Native Proof of Rta mining proof submission!
    const win = miningWindow(chain.ledger.rta, 160002n);
    assert.equal(win.activeNow, true);
    const task = nativeChallenge(network, nativeFounder.address, chain.parent, win, corpus, 0);
    const work = solveWork(task, corpus);
    const submitMiningTx = seal(nativeFounder, {
      version: '1', network, sender: nativeFounder.address, nonce: '2', validThrough: '160200',
      operation: { kind: 'rta-submit', epoch: '0', work },
    });
    const r2 = commitBlock([submitMiningTx]);
    assert.equal(r2.receipts[0].ok, true);
    assert.equal(r2.receipts[0].rtaEpoch, '0');

    // 3. Block 160003 (> claimCutoffHeight 160002): late legacy-claim MUST FAIL permanently!
    const lateSig = await legacyLate.signTypedData(domain, BIND_TYPES, {
      legacyOwner: legacyLate.address, checkpointHeight: checkpointHeight.toString(),
      checkpointHash, allocationRoot: '0x' + allocationRoot,
      nativeNetwork: '0x' + network, nativeAccount: nativeLate.address,
    });
    const lateTx = seal(nativeLate, {
      version: '1', network, sender: nativeLate.address, nonce: '1', validThrough: '160200',
      operation: { kind: 'legacy-claim', legacyAddress: legacyLate.address.toLowerCase(), legacySignature: lateSig },
    });
    const r3 = commitBlock([lateTx]);
    assert.equal(r3.receipts[0].ok, false);
    assert.equal(r3.receipts[0].code, 'LEGACY_CLAIM_EXPIRED');

    // 4. Native Satya full-text publishing of Kalisantaranopanisad + NFT mint + NFT transfer!
    const kaliPath = join(__dirname, '..', '..', 'satya-kasturi', 'public', 'editions', 'kalisantaranopanisad.sanskrit.json');
    const kaliBytes = existsSync(kaliPath) ? readFileSync(kaliPath) : Buffer.from('श्रीकलिसन्तरणोपनिषत्\n', 'utf8');
    const prepared = prepareEdition(kaliBytes, {
      title: 'Śrī Kalisantaraṇopaniṣad', author: 'Kṛṣṇa-Yajurveda', coverSha256: null, legacyId: null,
    });
    const openTx = seal(nativeFounder, {
      version: '1', network, sender: nativeFounder.address, nonce: '3', validThrough: '160200',
      operation: { kind: 'edition-open', manifest: prepared.manifest },
    });
    const r4 = commitBlock([openTx]);
    assert.equal(r4.receipts[0].ok, true);
    const edId = r4.receipts[0].edition;
    let nonce = 4n;
    const chunkTxs = prepared.chunks.map((chunk, i) => seal(nativeFounder, {
      version: '1', network, sender: nativeFounder.address, nonce: (nonce++).toString(), validThrough: '160200',
      operation: { kind: 'edition-chunk', edition: edId, index: String(i), data: chunk.toString('base64') },
    }));
    const sealTx = seal(nativeFounder, {
      version: '1', network, sender: nativeFounder.address, nonce: (nonce++).toString(), validThrough: '160200',
      operation: { kind: 'edition-seal', edition: edId },
    });
    const pubTx = seal(nativeFounder, {
      version: '1', network, sender: nativeFounder.address, nonce: (nonce++).toString(), validThrough: '160200',
      operation: {
        kind: 'satya-publish', edition: edId,
        metadataSha256: '0x' + '44'.repeat(32),
        sourceUri: 'mantra://' + edId, metadataUri: 'ipfs://kalisantarana-meta', mintNft: true,
      },
    });
    const r5 = commitBlock([...chunkTxs, sealTx, pubTx]);
    assert.ok(r5.receipts.every(r => r.ok));
    const mintedTokenId = r5.receipts[r5.receipts.length - 1].tokenId;
    assert.equal(chain.ledger.satyaNfts.get(mintedTokenId).owner, nativeFounder.address);

    const xferTx = seal(nativeFounder, {
      version: '1', network, sender: nativeFounder.address, nonce: (nonce++).toString(), validThrough: '160200',
      operation: { kind: 'nft-transfer', tokenId: mintedTokenId, to: nativeRecipient.address },
    });
    const r6 = commitBlock([xferTx]);
    assert.equal(r6.receipts[0].ok, true);
    assert.equal(chain.ledger.satyaNfts.get(mintedTokenId).owner, nativeRecipient.address);

    // 5. Advance to activeEnd (160108) and claim Proof of Rta mining reward!
    while (chain.height < 160107n) commitBlock([]);
    const claimRewardTx = seal(nativeFounder, {
      version: '1', network, sender: nativeFounder.address, nonce: (nonce++).toString(), validThrough: '160200',
      operation: { kind: 'rta-claim', epoch: '0' },
    });
    const balBefore = chain.ledger.balance(nativeFounder.address);
    const rClaim = commitBlock([claimRewardTx]);
    assert.equal(rClaim.height, '160108');
    assert.equal(rClaim.receipts[0].ok, true);
    const payout = BigInt(rClaim.receipts[0].rtaClaimed);
    assert.ok(payout > 0n);
    assert.equal(chain.ledger.balance(nativeFounder.address), balBefore + payout);
    assert.equal(chain.ledger.rta.successfulEpochs, '1');
    assert.equal(chain.ledger.rta.mintRequested, payout.toString());
    assert.equal(chain.ledger.rta.minedPaid, payout.toString());
  });
});
