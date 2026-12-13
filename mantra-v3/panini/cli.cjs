'use strict';

const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { Contract, ContractFactory, JsonRpcProvider, keccak256 } = require('ethers');
const { artifact } = require('../scripts/chain.cjs');
const { ACCOUNT, canonical, digest, uint } = require('./format.cjs');
const { compile } = require('./language.cjs');
const { approve, createWallet, loadWallet, passphrase, saveWallet, seal } = require('./wallet.cjs');
const { verifyJournal } = require('./continuation.cjs');
const { checkRelease, releaseHashes } = require('./upgrade-release.cjs');
const { createConfig, configShape, labIdentity, networkId, replay } = require('./anchor.cjs');

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const output = value => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
const save = (path, value) => writeFileSync(path, canonical(value) + '\n', { flag: 'wx' });

function labProvider(value) {
  const url = new URL(value || 'http://127.0.0.1:8545');
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) {
    throw new Error('the rehearsal CLI requires a loopback lab RPC');
  }
  return new JsonRpcProvider(url.href, undefined, { cacheTimeout: -1, pollingInterval: 500 });
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  const { values } = parseArgs({ args, options: {
    key: { type: 'string' }, 'passphrase-file': { type: 'string' }, source: { type: 'string' },
    config: { type: 'string' }, rpc: { type: 'string' }, out: { type: 'string' }, op: { type: 'string' },
    nonce: { type: 'string' }, 'valid-through': { type: 'string' }, envelope: { type: 'string' }, journal: { type: 'string' }, policy: { type: 'string' }, through: { type: 'string' },
    recipient: { type: 'string' }, amount: { type: 'string' }, sender: { type: 'string', default: '0' },
    manifest: { type: 'string' }, 'upgrade-release': { type: 'string' },
    'language-version': { type: 'string', default: '1' },
  } });
  const need = (...names) => {
    for (const name of names) if (!values[name]) throw new Error('missing --' + name);
  };
  if (action === 'compile') {
    need('source');
    const languageVersion = values['language-version'];
    if (!['1','2'].includes(languageVersion)) throw Error('LANGUAGE_VERSION');
    const source = readFileSync(values.source, 'utf8');
    const compiled = compile(source, { vrBuiltins: languageVersion === '2' });
    output({ contract: compiled.name, languageVersion, sourceHash: digest('KasturiChain/सूत्र/source/v1', source),
      entries: Array.from(compiled.rules, ([name, rule]) => ({ name, params: Array.from(rule.params), statements: rule.statements.length })) });
    return;
  }
  if (action === 'release-hashes') {
    output(releaseHashes());
    return;
  }
  if (action === 'release-approve') {
    need('manifest', 'key', 'passphrase-file', 'out');
    const manifest = json(values.manifest);
    const checked = checkRelease({ manifest, certificate: [] }, manifest.network, 0n);
    const wallet = loadWallet(values.key, passphrase(values['passphrase-file']));
    save(values.out, approve(wallet, 'PROTOCOL_RELEASE', checked.id));
    output({ release: checked.id, member: wallet.address });
    return;
  }
  if (action === 'wallet') {
    need('key', 'passphrase-file');
    const phrase = passphrase(values['passphrase-file']);
    const wallet = createWallet();
    saveWallet(values.key, wallet, phrase);
    output({ address: wallet.address, keys: wallet.keys });
    return;
  }
  if (action === 'native-verify') {
    need('journal', 'policy');
    const result = verifyJournal(json(values.journal), json(values.policy), values['upgrade-release'] && json(values['upgrade-release']));
    if (values.out) save(values.out, result);
    output(result);
    return;
  }
  if (action === 'sign') {
    need('key', 'passphrase-file', 'op', 'nonce', 'valid-through', 'out');
    if (Boolean(values.journal) === Boolean(values.config)) throw new Error('choose --config or --journal');
    if (values.journal) need('policy');
    const wallet = loadWallet(values.key, passphrase(values['passphrase-file']));
    const network = values.journal
      ? verifyJournal(json(values.journal), json(values.policy), values['upgrade-release'] && json(values['upgrade-release'])).activation.network
      : networkId(json(values.config));
    const body = { version: '1', network, sender: wallet.address,
      nonce: values.nonce, validThrough: values['valid-through'], operation: json(values.op) };
    writeFileSync(values.out, seal(wallet, body), { flag: 'wx' });
    output({ sender: wallet.address, nonce: body.nonce });
    return;
  }
  if (!['provision', 'lock', 'relay', 'sync', 'close'].includes(action)) {
    throw new Error('commands: compile, wallet, sign, provision, lock, relay, close, sync, native-verify, release-hashes, release-approve');
  }

  const rpc = labProvider(values.rpc);
  try {
    await labIdentity(rpc);
    const inboxArtifact = artifact('PaniniInboxLab');
    const expectedHash = keccak256(inboxArtifact.deployedBytecode);
    if (action === 'provision') {
      need('out');
      if (existsSync(values.out)) throw new Error('output already exists');
      const baseline = await rpc.getBlockNumber();
      const signer = await rpc.getSigner(Number(uint(values.sender, 19n)));
      const factory = new ContractFactory(inboxArtifact.abi, inboxArtifact.bytecode, signer);
      const instance = await factory.deploy();
      await instance.waitForDeployment();
      const config = await createConfig(rpc, BigInt(baseline), await instance.getAddress(), expectedHash);
      save(values.out, config);
      output({ config, network: networkId(config) });
      return;
    }
    need('config');
    const config = configShape(json(values.config));
    if (config.inboxCodeHash !== expectedHash) throw new Error('inbox does not match the local audited build');
    if (action === 'sync') {
      const through = values.through === undefined ? undefined : uint(values.through);
      const result = await replay(rpc, config, { through });
      if (values.out) save(values.out, result);
      output(result);
      return;
    }
    const actual = await createConfig(rpc, BigInt(config.baselineHeight), config.inbox, expectedHash);
    if (canonical(actual) !== canonical(config)) throw new Error('incorrect rehearsal network or checkpoint');
    const signer = await rpc.getSigner(Number(uint(values.sender, 19n)));
    const inbox = new Contract(config.inbox, inboxArtifact.abi, signer);
    let transaction;
    if (action === 'lock') {
      need('recipient', 'amount');
      if (!ACCOUNT.test(values.recipient)) throw new Error('recipient must be a native address');
      transaction = await inbox.lock('0x' + values.recipient.slice('निल१'.length), { value: uint(values.amount) });
    } else if (action === 'close') {
      transaction = await inbox.close();
    } else {
      need('envelope');
      transaction = await inbox.submit(readFileSync(values.envelope));
    }
    const receipt = await transaction.wait();
    output({ hash: receipt.hash, block: String(receipt.blockNumber), status: String(receipt.status) });
  } finally {
    rpc.destroy();
  }
}

main().catch(error => { console.error(error.code || 'ERROR', error.shortMessage || error.message); process.exitCode = 1; });
