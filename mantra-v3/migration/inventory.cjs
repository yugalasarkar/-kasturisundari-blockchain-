'use strict';

const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { AbiCoder, Interface, Transaction, ZeroAddress, ZeroHash, getAddress, getCreateAddress, getBytes,
  keccak256, toQuantity, toUtf8Bytes } = require('ethers');
const { artifact, CHAIN_ID, GENESIS_HASH, LIVE_RTA, stringify } = require('../scripts/chain.cjs');
const { authenticateBlock, check, checkpoint, rpcAt } = require('./legacy.cjs');
const { verifyRecord } = require('./archive.cjs');
const { accountProof, EMPTY_CODE } = require('./trie.cjs');
const { emissionSchedule, miningWindow, EPOCH_BLOCKS } = require('./rta.cjs');

const CATALOG = new Interface([
  'function publisher() view returns (address)', 'function recordAt(uint8,uint256) view returns (bytes32)',
  'function recordCount(uint8) view returns (uint256)',
  'function getRecord(bytes32) view returns (tuple(uint8 kind,bytes32 contentSha256,bytes32 metadataSha256,bytes32 previousId,uint64 publishedAt,string title,string contentUri,string metadataUri,bool hasNft))',
  'event RecordPublished(bytes32 indexed id,uint8 indexed kind,address indexed publisher,bytes32 contentSha256,bytes32 metadataSha256,bytes32 previousId,bool hasNft)',
]);
const MARKET = new Interface([
  'function listingCount() view returns (uint256)', 'function proceeds(address) view returns (uint256)',
  'function listings(uint256) view returns (address collection,uint256 tokenId,address seller,uint256 price,uint8 status)',
  'event Listed(uint256 indexed id,address indexed collection,uint256 indexed tokenId,address seller,uint256 price)',
  'event Sold(uint256 indexed id,address indexed buyer,address indexed seller,uint256 price)',
]);
const NFT = new Interface([
  'function ownerOf(uint256) view returns (address)', 'function tokenURI(uint256) view returns (string)',
  'event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)',
  'function totalMinted() view returns (uint256)', 'function creator(uint256) view returns (address)',
]);
const EDITION = new Interface([
  ...['editionSha256','archiveSha256','coverSha256'].map(name => `function ${name}() view returns (bytes32)`),
  ...['archiveLength','chunkCount'].map(name => `function ${name}() view returns (uint256)`),
  'function chunks(uint256) view returns (address)',
  'function publisher() view returns (address)', 'function market() view returns (address)',
]);
const COMMERCE = new Interface([
  'function payments(bytes32) view returns (address payer,uint64 blockNumber)',
  'event InvoicePaid(bytes32 indexed invoiceId,address indexed recipient,address indexed payer,uint256 amount)',
]);

const json = file => JSON.parse(readFileSync(file, 'utf8'));
const address = value => getAddress(value).toLowerCase();
const counters = ['requested', 'fulfilled'].map(k => keccak256(toUtf8Bytes('kasturichain.rta.mint.' + k + '.v1')));
const anchors = ['epoch','start','nextStart','target'];
const slots = counters.concat(anchors.map((_, i) => toQuantity(5 + i)));
const groups = async (input, action) => {
  const all = [];
  for (let i = 0; i < input.length; i += 25) all.push(...await action(input.slice(i, i + 25)));
  return all;
};

function callReader(rpc, peer, height) {
  const tag = toQuantity(height);
  return async items => groups(items, async batch => {
    const queries = batch.map(([to, abi, name, args = []]) => ['eth_call', [{ to, data: abi.encodeFunctionData(name, args) }, tag]]);
    const [one, two] = await Promise.all([rpc(queries), peer(queries)]);
    return one.map((result, i) => {
      check(result === two[i], 'Nodes disagree on ' + batch[i][2]);
      const [, abi, name] = batch[i];
      return abi.decodeFunctionResult(name, result);
    });
  });
}

async function historyFromIndex(index, pin, rpc) {
  check(index.genesis === GENESIS_HASH && index.height >= pin.height, 'Index does not cover the checkpoint');
  const byHeight = new Map();
  const all = index.transactions.filter(([height]) => height <= pin.height);
  for (const [height, hash] of all) {
    if (!byHeight.has(height)) byHeight.set(height, []);
    byHeight.get(height).push(hash);
  }
  const heights = [...byHeight.keys()].sort((a, b) => a - b);
  const blocks = await groups(heights, batch => rpc(batch.map(h => ['eth_getBlockByNumber', [toQuantity(h), false]])));
  const blockReceipts = await groups(heights, batch => rpc(batch.map(h => ['eth_getBlockReceipts', [toQuantity(h)]])));
  const raws = new Map(all.map(([, hash], i) => [hash, i]));
  const signed = await groups(all, batch => rpc(batch.map(([, hash]) => ['eth_getRawTransactionByHash', [hash]])));
  const candidates = new Set(pin.validators.map(address));
  const deployments = [];
  const logs = [];
  const feeBeneficiaries = new Set();
  for (let i = 0; i < heights.length; i++) {
    const block = blocks[i];
    const height = heights[i];
    const listed = byHeight.get(height);
    check(block?.transactions.join() === listed.join(), 'Incomplete index at ' + height);
    authenticateBlock(block);
    const rawTransactions = listed.map(hash => signed[raws.get(hash)]);
    const receipts = blockReceipts[i];
    verifyRecord({ block, rawTransactions, receipts }, height, block.parentHash);
    feeBeneficiaries.add(address(block.miner));
    for (let j = 0; j < receipts.length; j++) {
      const transaction = Transaction.from(rawTransactions[j]);
      const receipt = receipts[j];
      candidates.add(address(transaction.from));
      if (transaction.to) candidates.add(address(transaction.to));
      if (transaction.to === null && BigInt(receipt.status) === 1n) {
        const deployed = address(getCreateAddress({ from: transaction.from, nonce: transaction.nonce }));
        check(deployed === address(receipt.contractAddress), 'Created contract address does not match the signed transaction');
        deployments.push({ address: deployed, transaction: transaction.hash, height });
        candidates.add(deployed);
      }
      for (const log of receipt.logs) {
        candidates.add(address(log.address));
        for (const topic of log.topics.slice(1)) {
          if (/^0x0{24}[a-fA-F0-9]{40}$/.test(topic) && BigInt(topic) > 0xffffffffffffffffn) {
            candidates.add(address('0x' + topic.slice(-40)));
          }
        }
        logs.push(log);
      }
    }
  }
  for (const beneficiary of feeBeneficiaries) candidates.add(beneficiary);
  return { candidates, deployments, logs, transactionCount: all.length, transactionBlockCount: heights.length };
}

function events(logs, contract, abi, name) {
  const topic = abi.getEvent(name).topicHash;
  return logs.filter(log => address(log.address) === contract && log.topics[0] === topic)
    .map(log => ({ log, args: abi.parseLog(log).args }));
}

async function catalogSnapshot(rpc, read, history, contracts, tag) {
  const { satya, edition, collectibles, market, checkout } = contracts;
  const [[publisher], ...sizes] = await read([[satya, CATALOG, 'publisher'],
    ...Array.from({ length: 5 }, (_, kind) => [satya, CATALOG, 'recordCount', [kind]])]);
  const ids = await read(sizes.flatMap(([n], kind) => Array.from({ length: Number(n) }, (_, i) => [satya, CATALOG, 'recordAt', [kind, i]])));
  const published = new Map(events(history.logs, satya, CATALOG, 'RecordPublished').map(item => [item.args.id, item]));
  const contents = await read(ids.map(([id]) => [satya, CATALOG, 'getRecord', [id]]));
  const records = contents.map(([result], i) => {
    const id = ids[i][0];
    const record = result.toObject();
    const witness = published.get(id);
    check(keccak256(AbiCoder.defaultAbiCoder().encode(['uint8','bytes32'], [record.kind, record.contentSha256])) === id && witness &&
      witness.args.kind === record.kind && witness.args.contentSha256 === record.contentSha256 &&
      witness.args.metadataSha256 === record.metadataSha256 && witness.args.previousId === record.previousId &&
      witness.args.hasNft === record.hasNft && address(witness.args.publisher) === address(publisher), 'Satya record proof mismatch');
    return { id, ...record, transaction: witness.log.transactionHash, block: Number(BigInt(witness.log.blockNumber)) };
  });
  check(published.size === records.length, 'Unexpected Satya publication count');
  const nfts = [];
  const knownCollections = [satya, edition, collectibles];
  for (const collection of knownCollections) {
    const owners = new Map();
    for (const { args } of events(history.logs, collection, NFT, 'Transfer')) owners.set(args.tokenId, address(args.to));
    const active = [...owners].filter(([, owner]) => owner !== ZeroAddress);
    const details = await read(active.flatMap(([id]) => [[collection, NFT, 'ownerOf', [id]], [collection, NFT, 'tokenURI', [id]]]));
    for (let i = 0; i < active.length; i++) {
      const [tokenId, owner] = active[i];
      check(address(details[i * 2][0]) === owner, 'NFT owner and verified transfer history disagree');
      history.candidates.add(owner);
      nfts.push({ collection, tokenId, owner, tokenUri: details[i * 2 + 1][0] });
    }
  }
  const [[editionSha256], [archiveSha256], [coverSha256], [archiveLength], [chunkCount], [editionPublisher], [editionMarket]] = await read(
    ['editionSha256','archiveSha256','coverSha256','archiveLength','chunkCount','publisher','market'].map(name => [edition, EDITION, name]));
  check(chunkCount > 0n && chunkCount <= 3n, 'Unexpected edition chunk count');
  const chunkAddresses = (await read(Array.from({ length: Number(chunkCount) }, (_, i) => [edition, EDITION, 'chunks', [i]])))
    .map(([value]) => address(value));
  const chunkCode = await rpc(chunkAddresses.map(addr => ['eth_getCode', [addr, tag]]));
  const editionBytes = Buffer.concat(chunkCode.map(code => {
    check(code?.startsWith('0x00'), 'Invalid on-chain edition chunk');
    return Buffer.from(getBytes(code).subarray(1));
  }));
  check(BigInt(editionBytes.length) === archiveLength && '0x' + createHash('sha256').update(editionBytes).digest('hex') === archiveSha256,
    'Bhagavad Gita archive bytes do not match the committed digest');
  for (const addr of chunkAddresses) history.candidates.add(addr);
  const [[listingCount]] = await read([[market, MARKET, 'listingCount']]);
  const listings = (await read(Array.from({ length: Number(listingCount) }, (_, i) => [market, MARKET, 'listings', [i + 1]])))
    .map((item, i) => ({ id: i + 1, ...item.toObject() }));
  const sellers = [...new Set(listings.map(row => address(row.seller)))];
  const proceeds = (await read(sellers.map(seller => [market, MARKET, 'proceeds', [seller]]))).map(([amount], i) => [sellers[i], amount]);
  for (const row of listings) { history.candidates.add(address(row.collection)); history.candidates.add(address(row.seller)); }
  const invoices = events(history.logs, checkout, COMMERCE, 'InvoicePaid').map(({ args, log }) => ({ ...args.toObject(), transaction: log.transactionHash, block: log.blockNumber }));
  const invoiceState = await read(invoices.map(row => [checkout, COMMERCE, 'payments', [row.invoiceId]]));
  for (let i = 0; i < invoices.length; i++) {
    check(address(invoiceState[i].payer) === address(invoices[i].payer) && invoiceState[i].blockNumber === BigInt(invoices[i].block),
      'Payment and verified invoice event disagree');
  }
  return { publisher, records, nfts, edition: { editionSha256, archiveSha256, coverSha256, archiveLength,
    publisher: editionPublisher, market: editionMarket, chunkAddresses, archiveBase64: editionBytes.toString('base64') }, listings, proceeds, invoices };
}

async function protocolSnapshot(read, history, contracts, height) {
  const { mining, validators, corpora } = contracts;
  const engine = new Interface(artifact('NilaRtaMiningEngine').abi);
  const val = new Interface(artifact('KasturiValidatorContract').abi);
  const corpus = new Interface(artifact('AksharaCorpusRegistry').abi);
  const names = ['registry','forkBlock','endBlock','yearBlocks','postedBonds','minedPaid','mintRequested','mintFulfilled','successfulEpochs','successfulMinings','MAX_MINED'];
  const summary = Object.fromEntries((await read(names.map(name => [mining, engine, name]))).map(([value], i) => [names[i], value]));
  const [currentWindow] = await read([[mining, engine, 'currentWindow']]);
  summary.window = currentWindow.toObject();
  check(address(summary.registry) === corpora, 'Mining references a different corpus registry');
  const submissions = events(history.logs, mining, engine, 'ProofAccepted');
  const miners = [...new Set([...events(history.logs, mining, engine, 'Bonded'), ...submissions].map(({ args }) => address(args.miner)))];
  const positions = await read(miners.flatMap(miner => [[mining, engine, 'bonds', [miner]], [mining, engine, 'rewardCredits', [miner]]]));
  const minersState = miners.map((miner, i) => ({ miner, bond: positions[2 * i].toObject(), reward: positions[2 * i + 1].toObject() }));
  for (const miner of miners) history.candidates.add(miner);
  const maybeDue = new Map(submissions.map(({ args }) => [args.epoch + '|' + address(args.miner), [args.epoch, address(args.miner)]]));
  const pairs = [...maybeDue.values()];
  const pending = await read(pairs.map(args => [mining, engine, 'weights', args]));
  const epochs = [...new Set(pairs.map(([epoch]) => epoch))];
  const windows = await read(epochs.flatMap(epoch => [[mining, engine, 'epochs', [epoch]], [mining, engine, 'budget', [epoch]]]));
  const byEpoch = new Map(epochs.map((epoch, i) => [epoch, { ...windows[i * 2].toObject(), budget: windows[i * 2 + 1][0] }]));
  const claims = pairs.flatMap(([epoch, miner], i) => {
    const weight = pending[i][0];
    if (!weight) return [];
    const window = byEpoch.get(epoch);
    const expiryHeight = window.end + EPOCH_BLOCKS * 8n;
    const status = BigInt(height) < window.end ? 'not-open' : BigInt(height) < expiryHeight ? 'claimable' : 'expired';
    return [{ epoch, miner, weight, amount: window.budget * weight / window.totalWeight, claimFrom: window.end, expiryHeight, status }];
  });
  const [[roster], [rosterVersion], rotation] = await read([[validators, val, 'getValidators'], [validators, val, 'rosterVersion'], [validators, val, 'rotation']]);
  const bonded = [...new Set([...roster.map(address), ...events(history.logs, validators, val, 'ValidatorBonded').map(({ args }) => address(args.validator))])];
  const validatorRows = await read(bonded.flatMap(addr => [[validators, val, 'positions', [addr]], [validators, val, 'active', [addr]],
    [validators, val, 'votingSuspendedUntil', [addr]]]));
  const validatorPositions = bonded.map((addr, i) => ({ address: addr, ...validatorRows[i * 3].toObject(), active: validatorRows[i * 3 + 1][0],
    votingSuspendedUntil: validatorRows[i * 3 + 2][0] }));
  const schedules = events(history.logs, corpora, corpus, 'CorpusScheduled');
  const corpusRows = await read(schedules.map(({ args }) => [corpora, corpus, 'corpusAt', [args.startEpoch]]));
  const corpusHistory = corpusRows.map(([row], i) => {
    const saved = row.toObject();
    const { args, log } = schedules[i];
    check(saved.startEpoch === args.startEpoch && saved.root === args.root && saved.manifestHash === args.manifestHash &&
      saved.chunks === args.chunks, 'Corpus storage and scheduled event disagree');
    return { ...saved, transaction: log.transactionHash };
  });
  const [[corpusOwner], [pendingCorpusOwner]] = await read([[corpora, corpus, 'owner'], [corpora, corpus, 'pendingOwner']]);
  return { mining: { ...summary, miners: minersState, claims, epochs: [...byEpoch] },
    validators: { roster, rosterVersion, rotation: rotation.toObject(), positions: validatorPositions }, corpora: { owner: corpusOwner, pendingOwner: pendingCorpusOwner, schedules: corpusHistory } };
}

async function main() {
  const { values } = parseArgs({ options: Object.fromEntries(['rpc','peer','height','satya','index','checkout','out'].map(key => [key,{ type: 'string' }])) });
  for (const key of ['rpc','peer','satya','index','checkout','out']) check(values[key], 'Missing --' + key);
  const rpc = rpcAt(values.rpc);
  const peer = rpcAt(values.peer);
  const index = json(values.index);
  const pin = await checkpoint(rpc, peer, values.height ? Number(values.height) : index.height);
  const tag = pin.block.number;
  const satya = json(values.satya);
  check(BigInt(satya.chainId) === CHAIN_ID && satya.genesisHash === GENESIS_HASH, 'Wrong Satya manifest');
  const contracts = Object.fromEntries(Object.entries({ mining: LIVE_RTA.engine, validators: LIVE_RTA.validators, corpora: LIVE_RTA.registry,
    satya: satya.registry, edition: satya.edition, collectibles: satya.collectibles, market: satya.market, checkout: values.checkout }).map(([name, value]) => [name, address(value)]));
  const history = await historyFromIndex(index, pin, rpc);
  const read = callReader(rpc, peer, pin.height);
  const catalog = await catalogSnapshot(rpc, read, history, contracts, tag);
  const protocol = await protocolSnapshot(read, history, contracts, pin.height);
  const genesis = require('../config/mainnet.genesis.original.json');
  for (const addr of Object.keys(genesis.alloc)) history.candidates.add(address('0x' + addr.replace(/^0x/, '')));
  for (const addr of Object.values(contracts)) history.candidates.add(addr);
  for (const addr of [protocol.corpora.owner, protocol.corpora.pendingOwner, catalog.publisher]) {
    if (address(addr) !== ZeroAddress) history.candidates.add(address(addr));
  }
  const targets = [...history.candidates].sort();
  const proofs = await groups(targets, batch => rpc(batch.map(addr => ['eth_getProof', [addr, addr === contracts.mining ? slots : [], tag]])));
  const accounts = targets.map((addr, i) => {
    const proof = proofs[i];
    check(proof && address(proof.address) === addr, 'Missing proof at the pinned block for ' + addr);
    const exists = accountProof(pin.block.stateRoot, proof);
    return { address: addr, exists, balanceWei: BigInt(proof.balance), nonce: BigInt(proof.nonce), codeHash: proof.codeHash,
      storageRoot: proof.storageHash, proof };
  });
  const forAddress = new Map(accounts.map(account => [account.address, account]));
  const engine = forAddress.get(contracts.mining);
  const satyaAccount = forAddress.get(contracts.satya);
  check(engine.codeHash === LIVE_RTA.engineCodeHash && satyaAccount.codeHash === satya.registryCodeHash, 'Pinned core runtime changed');
  check(engine.proof.storageProof.length === slots.length && slots.every((slot, i) =>
    BigInt(engine.proof.storageProof[i].key) === BigInt(slot)), 'RPC omitted mining issuance storage proofs');
  check(BigInt(engine.proof.storageProof[0].value) === protocol.mining.mintRequested &&
    BigInt(engine.proof.storageProof[1].value) === protocol.mining.mintFulfilled, 'Mining counters differ from proven slots');
  protocol.mining.anchor = Object.fromEntries(anchors.map((name, i) => [name, BigInt(engine.proof.storageProof[i + 2].value).toString()]));
  const nativeWindow = miningWindow(JSON.parse(stringify(protocol.mining)), pin.height);
  check(Object.entries(nativeWindow).every(([key, value]) => protocol.mining.window[key] === value), 'Native clock differs from the legacy mining window');
  const cumulative = emissionSchedule(protocol.mining.forkBlock, protocol.mining.yearBlocks);
  check(protocol.mining.epochs.every(([, epoch]) => epoch.budget === cumulative(epoch.budgetEnd) - cumulative(epoch.start)),
    'Native emission schedule differs from a recorded epoch budget');
  protocol.mining.firstNativeWindow = miningWindow(JSON.parse(stringify(protocol.mining)), pin.height + 1);
  const captured = accounts.reduce((total, account) => total + account.balanceWei, 0n);
  const opening = Object.values(genesis.alloc).reduce((total, item) => total + BigInt(item.balance), 0n);
  const currentMax = opening + protocol.mining.mintFulfilled;
  check(captured <= currentMax, 'Proven balances exceed expected genesis plus fulfilled issuance');
  const known = new Set([...Object.values(contracts), ...catalog.edition.chunkAddresses]);
  const deployedState = accounts.filter(item => item.codeHash !== EMPTY_CODE);
  const code = await groups(deployedState, batch => rpc(batch.map(item => ['eth_getCode', [item.address, tag]])));
  const runtime = deployedState.map(({ address: addr, codeHash, storageRoot, balanceWei }, i) => {
    check(code[i] && keccak256(code[i]) === codeHash, 'Runtime bytes do not match the account proof');
    return { address: addr, codeHash, storageRoot, balanceWei, bytecode: code[i] };
  });
  const retiredRta = '0x3d2107cf89da0d7da2af5e9bbc47c78fd6f2345f';
  const otherContracts = runtime.filter(item => !known.has(item.address)).map(({ address: addr, balanceWei, codeHash, storageRoot }) => ({
    address: addr, balanceWei, codeHash, storageRoot, disposition: addr === retiredRta ? 'earlier-rta-deployment-review-required' : 'unclassified',
  }));
  const report = { checkpoint: pin, supply: { genesisWei: opening, fulfilledIssuanceWei: protocol.mining.mintFulfilled,
    expectedUpperBoundWei: currentMax, provedWei: captured, differenceWei: currentMax - captured,
    positiveAccounts: accounts.filter(account => account.balanceWei > 0n).length, proofCount: accounts.length }, contracts, otherContracts, runtime,
    discovery: { indexedTransactions: history.transactionCount, indexedTransactionBlocks: history.transactionBlockCount,
      verifiedLogCount: history.logs.length, deployments: history.deployments }, accounts, protocol, catalog };
  process.umask(0o077);
  writeFileSync(values.out, stringify(report), { flag: 'wx', mode: 0o600 });
  console.log(stringify({ checkpoint: pin.height, hash: pin.block.hash, supply: report.supply, otherContracts,
    transactions: history.transactionCount, records: catalog.records.length, nfts: catalog.nfts.length,
    miners: protocol.mining.miners.length, corpusSchedules: protocol.corpora.schedules.length }));
}

if (require.main === module) main().catch(error => { console.error(error.stack); process.exitCode = 1; });
