'use strict';

const { ACCOUNT, canonical, digest, exactKeys, requireRule, uint } = require('./format.cjs');
const { importedId } = require('./editions.cjs');

const CORE = ['network','locked','balances','nonces','contracts'];
const VERSIONS = new Map([
  ['1', { domain: 'KasturiChain/सूत्र/state/v1', sections: [] }],
  ['2', { domain: 'Mantra/state/v2', sections: ['satyaEditions','satyaRecords'] }],
  ['3', { domain: 'Mantra/state/v3', sections: ['satyaEditions','satyaRecords','satyaNfts','satyaPublisher','validatorEscrow','legacyPending','rta'] }],
  ['4', { domain: 'Mantra/state/v4', sections: ['satyaEditions','satyaRecords','satyaNfts','satyaPublisher','validatorEscrow','legacyPending','rta','nftListings','dexTokens','dexPools'] }],
  ['5', { domain: 'Mantra/state/v5', sections: ['satyaEditions','satyaRecords','satyaNfts','satyaPublisher','validatorEscrow','legacyPending','rta','nftListings','dexTokens','dexPools','vrAnchors'] }],
]);

function stateCodec(version) {
  const codec = VERSIONS.get(version);
  requireRule(codec, 'STATE_VERSION');
  return codec;
}

function snapshotFields(snapshot) {
  const version = snapshot?.version ?? '1';
  const codec = stateCodec(version);
  if (version === '1') {
    exactKeys(snapshot, CORE);
    return { version, core: snapshot, sections: {} };
  }
  exactKeys(snapshot, ['version','core','sections']);
  exactKeys(snapshot.core, CORE);
  exactKeys(snapshot.sections, codec.sections);
  return { version, core: snapshot.core, sections: snapshot.sections };
}

function stateCommitment(version, core, sections, accountRoots) {
  const codec = stateCodec(version);
  const state = version === '1' ? core : { version, core, sections };
  if (version !== '5') return { state, root: digest(codec.domain, state) };
  requireRule(accountRoots, 'STATE_ACCOUNT_ROOTS');
  const { balances, nonces, ...headerCore } = core;
  return { state, root: digest(codec.domain, { version, core: headerCore, sections, accountRoots }) };
}

function satyaRecords(rows) {
  requireRule(Array.isArray(rows) && rows.length <= 2_000 && Buffer.byteLength(canonical(rows)) <= 2_000_000, 'SATYA_RECORDS');
  const ids = new Set();
  for (const row of rows) {
    requireRule(row && typeof row === 'object' && !Array.isArray(row) &&
      /^0x[0-9a-f]{64}$/.test(row.id) && !ids.has(row.id) &&
      /^0x[0-9a-f]{64}$/.test(row.contentSha256) && /^0x[0-9a-f]{64}$/.test(row.metadataSha256) &&
      typeof row.title === 'string' && Buffer.byteLength(row.title) <= 240, 'SATYA_RECORD');
    ids.add(row.id);
  }
  return rows.map(row => ({ ...row }));
}

function activationUpgrades(upgrades, firstHeight) {
  requireRule(Array.isArray(upgrades) && upgrades.length < VERSIONS.size, 'PROTOCOL_UPGRADES');
  const supported = [...VERSIONS.keys()];
  let previous = firstHeight - 1n;
  return upgrades.map((upgrade, index) => {
    const fields = ['version','height','satyaRecords'];
    if (upgrade && Object.hasOwn(upgrade, 'importedEditions')) fields.push('importedEditions', 'satyaPublisher');
    exactKeys(upgrade, fields);
    requireRule(upgrade.version === supported[index + 1], 'PROTOCOL_UPGRADE_VERSION');
    const height = uint(upgrade.height, (1n << 64n) - 1n);
    requireRule(height > previous, 'PROTOCOL_UPGRADE_HEIGHT');
    previous = height;
    const records = satyaRecords(upgrade.satyaRecords);
    if (fields.includes('importedEditions')) {
      requireRule(typeof upgrade.satyaPublisher === 'string' && ACCOUNT.test(upgrade.satyaPublisher), 'SATYA_PUBLISHER');
      const legacy = new Set();
      const books = new Map(records.filter(row => row.kind === '0').map(row => [row.id, row]));
      const imports = upgrade.importedEditions;
      requireRule(Array.isArray(imports) && imports.length === books.size && imports.length > 0, 'SATYA_IMPORT_COUNT');
      for (const item of imports) {
        exactKeys(item, ['id','manifest']);
        const record = books.get(item.manifest.legacyId);
        requireRule(item.id === importedId(item.manifest) && !legacy.has(item.manifest.legacyId) && record?.title === item.manifest.title,
          'SATYA_IMPORT_RECORD');
        legacy.add(item.manifest.legacyId);
      }
    }
    return upgrade;
  });
}

module.exports = { stateCodec, snapshotFields, stateCommitment, satyaRecords, activationUpgrades };
