'use strict';

const { getAddress, verifyTypedData } = require('ethers');
const { ACCOUNT, HASH, MAX_LOCKED, checked, digest, exactKeys, requireRule, uint } = require('./format.cjs');

const UINT64 = (1n << 64n) - 1n;
const ETH_ADDR = /^0x[0-9a-f]{40}$/;
const HEX32 = /^0x[0-9a-f]{64}$/;
const ETH_SIG = /^0x[0-9a-f]{130}$/;

const BIND_TYPES = Object.freeze({
  BindLegacyWallet: Object.freeze([
    { name: 'legacyOwner', type: 'address' },
    { name: 'checkpointHeight', type: 'uint256' },
    { name: 'checkpointHash', type: 'bytes32' },
    { name: 'allocationRoot', type: 'bytes32' },
    { name: 'nativeNetwork', type: 'bytes32' },
    { name: 'nativeAccount', type: 'string' },
  ]),
});

function validateCutoverOperation(op) {
  if (op.kind === 'legacy-claim') {
    exactKeys(op, ['kind', 'legacyAddress', 'legacySignature']);
    requireRule(typeof op.legacyAddress === 'string' && ETH_ADDR.test(op.legacyAddress), 'LEGACY_ADDRESS');
    requireRule(typeof op.legacySignature === 'string' && ETH_SIG.test(op.legacySignature.toLowerCase()), 'LEGACY_SIGNATURE');
    return;
  }
  if (op.kind === 'satya-publish') {
    exactKeys(op, ['kind', 'edition', 'metadataSha256', 'sourceUri', 'metadataUri', 'mintNft']);
    requireRule(typeof op.edition === 'string' && HASH.test(op.edition), 'EDITION_ID');
    requireRule(typeof op.metadataSha256 === 'string' && HEX32.test(op.metadataSha256), 'SATYA_METADATA');
    requireRule(typeof op.sourceUri === 'string' && op.sourceUri.length <= 256, 'SATYA_URI');
    requireRule(typeof op.metadataUri === 'string' && op.metadataUri.length <= 256, 'SATYA_URI');
    requireRule(typeof op.mintNft === 'boolean', 'SATYA_MINT');
    return;
  }
  if (op.kind === 'nft-transfer') {
    exactKeys(op, ['kind', 'tokenId', 'to']);
    requireRule(typeof op.tokenId === 'string' && op.tokenId.length >= 1 && op.tokenId.length <= 80, 'NFT_TOKEN');
    requireRule(typeof op.to === 'string' && ACCOUNT.test(op.to), 'RECIPIENT');
    return;
  }
  requireRule(false, 'OPERATION');
}

function restoreLegacyPending(raw) {
  if (raw === null) return null;
  exactKeys(raw, ['allocationRoot', 'chainId', 'legacyGenesis', 'checkpointHeight', 'checkpointHash', 'claimCutoffHeight', 'entries']);
  requireRule(HASH.test(raw.allocationRoot), 'LEGACY_PENDING');
  uint(raw.chainId, UINT64);
  requireRule(HEX32.test(raw.legacyGenesis), 'LEGACY_PENDING');
  uint(raw.checkpointHeight, UINT64);
  requireRule(HEX32.test(raw.checkpointHash), 'LEGACY_PENDING');
  uint(raw.claimCutoffHeight, UINT64);
  requireRule(Array.isArray(raw.entries), 'LEGACY_PENDING');

  const entries = new Map();
  for (const row of raw.entries) {
    requireRule(Array.isArray(row) && row.length === 2 && ETH_ADDR.test(row[0]) && !entries.has(row[0]), 'LEGACY_PENDING');
    const item = row[1];
    exactKeys(item, ['wei', 'miningBondWei', 'validatorBondWei', 'nfts', 'roles']);
    uint(item.wei, MAX_LOCKED);
    uint(item.miningBondWei, MAX_LOCKED);
    uint(item.validatorBondWei, MAX_LOCKED);
    requireRule(Array.isArray(item.nfts) && item.nfts.every(id => typeof id === 'string' && id.length >= 1 && id.length <= 80), 'LEGACY_PENDING');
    requireRule(Array.isArray(item.roles) && item.roles.every(r => ['satya-publisher', 'akshara-governor'].includes(r)), 'LEGACY_PENDING');
    entries.set(row[0], {
      wei: item.wei,
      miningBondWei: item.miningBondWei,
      validatorBondWei: item.validatorBondWei,
      nfts: [...item.nfts],
      roles: [...item.roles],
    });
  }
  return {
    allocationRoot: raw.allocationRoot,
    chainId: raw.chainId,
    legacyGenesis: raw.legacyGenesis,
    checkpointHeight: raw.checkpointHeight,
    checkpointHash: raw.checkpointHash,
    claimCutoffHeight: raw.claimCutoffHeight,
    entries,
  };
}

function serializeLegacyPending(pending) {
  if (!pending) return null;
  const entries = Array.from(pending.entries.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => [k, { ...v, nfts: [...v.nfts], roles: [...v.roles] }]);
  return {
    allocationRoot: pending.allocationRoot,
    chainId: pending.chainId,
    legacyGenesis: pending.legacyGenesis,
    checkpointHeight: pending.checkpointHeight,
    checkpointHash: pending.checkpointHash,
    claimCutoffHeight: pending.claimCutoffHeight,
    entries,
  };
}

function restoreSatyaNfts(raw) {
  requireRule(Array.isArray(raw), 'SATYA_NFTS');
  const map = new Map();
  for (const row of raw) {
    requireRule(Array.isArray(row) && row.length === 2 && typeof row[0] === 'string' && !map.has(row[0]), 'SATYA_NFTS');
    const item = row[1];
    exactKeys(item, ['owner', 'legacyOwner', 'recordId', 'tokenUri']);
    requireRule(item.owner === null || ACCOUNT.test(item.owner), 'SATYA_NFTS');
    requireRule(item.legacyOwner === null || ETH_ADDR.test(item.legacyOwner), 'SATYA_NFTS');
    requireRule(item.owner !== null || item.legacyOwner !== null, 'SATYA_NFTS');
    requireRule(typeof item.recordId === 'string' && HEX32.test(item.recordId), 'SATYA_NFTS');
    requireRule(typeof item.tokenUri === 'string' && item.tokenUri.length <= 256, 'SATYA_NFTS');
    map.set(row[0], { ...item });
  }
  return map;
}

function serializeSatyaNfts(nfts) {
  return Array.from(nfts.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => [k, { ...v }]);
}

function legacyPendingWeiTotal(pending) {
  if (!pending) return 0n;
  let total = 0n;
  for (const item of pending.entries.values()) {
    total += BigInt(item.wei) + BigInt(item.miningBondWei) + BigInt(item.validatorBondWei);
  }
  return total;
}

function applyLegacyClaim(ledger, sender, op, height) {
  const pending = ledger.legacyPending;
  requireRule(pending !== null, 'NO_LEGACY_PENDING');
  requireRule(BigInt(height) <= BigInt(pending.claimCutoffHeight), 'LEGACY_CLAIM_EXPIRED');
  const legacyAddr = op.legacyAddress.toLowerCase();
  const entry = pending.entries.get(legacyAddr);
  requireRule(entry !== undefined, 'LEGACY_NOT_FOUND');

  const domain = {
    name: 'KasturiChain Mantra Wallet Migration',
    version: '1',
    chainId: pending.chainId,
    salt: pending.legacyGenesis,
  };
  const message = {
    legacyOwner: getAddress(legacyAddr),
    checkpointHeight: pending.checkpointHeight,
    checkpointHash: pending.checkpointHash,
    allocationRoot: '0x' + pending.allocationRoot,
    nativeNetwork: '0x' + ledger.network,
    nativeAccount: sender,
  };
  let signer;
  try {
    signer = verifyTypedData(domain, BIND_TYPES, message, op.legacySignature).toLowerCase();
  } catch {
    requireRule(false, 'LEGACY_SIGNATURE');
  }
  requireRule(signer === legacyAddr, 'LEGACY_SIGNATURE');

  const directWei = BigInt(entry.wei);
  if (directWei > 0n) {
    ledger.balances.set(sender, checked(ledger.balance(sender) + directWei, MAX_LOCKED));
  }
  const miningBond = BigInt(entry.miningBondWei);
  if (miningBond > 0n) {
    requireRule(ledger.rta !== null, 'RTA_NOT_ACTIVE');
    const prev = ledger.rta.miners.get(sender);
    const nextBond = (prev ? BigInt(prev.bond) : 0n) + miningBond;
    ledger.rta.miners.set(sender, { bond: nextBond.toString(), lockUntil: prev?.lockUntil ?? '0', frozen: prev?.frozen ?? false });
    ledger.rta.postedBonds = (BigInt(ledger.rta.postedBonds) + miningBond).toString();
  }
  const validatorBond = BigInt(entry.validatorBondWei);
  if (validatorBond > 0n) {
    ledger.validatorEscrow = checked(ledger.validatorEscrow + validatorBond, MAX_LOCKED);
  }
  for (const tokenId of entry.nfts) {
    const nft = ledger.satyaNfts.get(tokenId);
    if (nft && nft.legacyOwner === legacyAddr) {
      ledger.satyaNfts.set(tokenId, { ...nft, owner: sender, legacyOwner: null });
    }
  }
  for (const role of entry.roles) {
    if (role === 'satya-publisher') ledger.satyaPublisher = sender;
    if (role === 'akshara-governor' && ledger.rta) ledger.rta.governor = sender;
  }
  pending.entries.delete(legacyAddr);
  return {
    legacyClaimed: legacyAddr,
    wei: entry.wei,
    miningBondWei: entry.miningBondWei,
    validatorBondWei: entry.validatorBondWei,
    nfts: String(entry.nfts.length),
  };
}

function applySatyaPublish(ledger, sender, op) {
  requireRule(!ledger.satyaPublisher || sender === ledger.satyaPublisher, 'SATYA_PUBLISHER_ONLY');
  const edition = ledger.editions.get(op.edition);
  requireRule(edition && edition.owner === sender && edition.sealed, 'EDITION_NOT_SEALED');
  const recordId = '0x' + digest('Mantra/Satya/record/v3', { network: ledger.network, edition: op.edition, textRoot: edition.manifest.textRoot });
  requireRule(!ledger.satyaRecords.some(r => r.id === recordId), 'SATYA_RECORD_EXISTS');
  const record = {
    id: recordId,
    kind: '0',
    title: edition.manifest.title,
    contentSha256: '0x' + edition.manifest.textRoot,
    metadataSha256: op.metadataSha256,
    sourceUri: op.sourceUri,
    metadataUri: op.metadataUri,
    previousId: '0x' + '0'.repeat(64),
    hasNft: op.mintNft,
    nativeEditionId: op.edition,
  };
  ledger.satyaRecords.push(record);
  if (op.mintNft) {
    const tokenId = BigInt(recordId).toString();
    requireRule(!ledger.satyaNfts.has(tokenId), 'NFT_EXISTS');
    ledger.satyaNfts.set(tokenId, { owner: sender, legacyOwner: null, recordId, tokenUri: op.metadataUri });
    return { satyaRecord: recordId, tokenId };
  }
  return { satyaRecord: recordId };
}

function applyNftTransfer(ledger, sender, op) {
  const nft = ledger.satyaNfts.get(op.tokenId);
  requireRule(nft && nft.owner === sender, 'NFT_NOT_OWNER');
  if (ledger.nftListings) ledger.nftListings.delete(op.tokenId);
  ledger.satyaNfts.set(op.tokenId, { ...nft, owner: op.to });
  return { nftTransferred: op.tokenId, to: op.to };
}

module.exports = {
  BIND_TYPES,
  validateCutoverOperation,
  restoreLegacyPending,
  serializeLegacyPending,
  restoreSatyaNfts,
  serializeSatyaNfts,
  legacyPendingWeiTotal,
  applyLegacyClaim,
  applySatyaPublish,
  applyNftTransfer,
};
