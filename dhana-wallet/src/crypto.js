import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha3_256 } from '@noble/hashes/sha3.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { gcm } from '@noble/ciphers/aes.js';
import { HDNodeWallet, Mnemonic, Wallet, formatUnits, parseUnits } from 'ethers';

export const ACCOUNT_RE = /^निल१[0-9a-f]{64}$/u;
export const KEYSTORE_DOMAIN = 'KasturiChain/सूत्र/keystore/v1';
export const SIGNING_DOMAIN = 'KasturiChain/सूत्र/transaction/v1';
export const ACCOUNT_DOMAIN = 'KasturiChain/सूत्र/account/v1';
export const DEFAULT_RPC = 'https://satya.yugala.org/mantra-api';

const ED_SPKI_PREFIX = hexToBytes('302a300506032b6570032100');
const ED_PKCS8_PREFIX = hexToBytes('302e020100300506032b657004220420');
const ML_SPKI_PREFIX = hexToBytes('308207b2300b0609608648016503040312038207a100');
const ML_PKCS8_PREFIX = hexToBytes('3034020100300b060960864801650304031204228020');

export const LEGACY_BIND_TYPES = {
  BindLegacyWallet: [
    { name: 'legacyOwner', type: 'address' },
    { name: 'checkpointHeight', type: 'uint256' },
    { name: 'checkpointHash', type: 'bytes32' },
    { name: 'allocationRoot', type: 'bytes32' },
    { name: 'nativeNetwork', type: 'bytes32' },
    { name: 'nativeAccount', type: 'string' },
  ],
};

function hexToBytes(hex) {
  const clean = hex.replace(/^0x/, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToBytes(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function concatBytes(...arrays) {
  const total = arrays.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

function encodeUtf8(str) {
  return new TextEncoder().encode(str);
}

function decodeUtf8(bytes) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function canonical(value, depth = 0) {
  if (depth > 20) throw new Error('CANONICAL_DEPTH');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value !== 'object') throw new Error('CANONICAL_TYPE');
  if (Array.isArray(value)) return '[' + value.map(item => canonical(item, depth + 1)).join(',') + ']';
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key], depth + 1)).join(',') + '}';
}

export function digest(domain, value) {
  const input = concatBytes(encodeUtf8(domain + '\0'), encodeUtf8(canonical(value)));
  return bytesToHex(sha3_256(input));
}

export function deriveAddress(keys) {
  return 'निल१' + digest(ACCOUNT_DOMAIN, keys);
}

export function generateWallet() {
  const edSeed = crypto.getRandomValues(new Uint8Array(32));
  const mlSeed = crypto.getRandomValues(new Uint8Array(32));
  const edPub = ed25519.getPublicKey(edSeed);
  const mlKp = ml_dsa65.keygen(mlSeed);

  const keys = {
    ed25519: bytesToBase64(concatBytes(ED_SPKI_PREFIX, edPub)),
    'ml-dsa-65': bytesToBase64(concatBytes(ML_SPKI_PREFIX, mlKp.publicKey)),
  };
  const secret = {
    ed25519: bytesToBase64(concatBytes(ED_PKCS8_PREFIX, edSeed)),
    'ml-dsa-65': bytesToBase64(concatBytes(ML_PKCS8_PREFIX, mlSeed)),
  };
  return { address: deriveAddress(keys), keys, secret };
}

export function validateWalletObject(wallet) {
  if (!wallet || typeof wallet !== 'object' || !wallet.keys || !wallet.secret) {
    throw new Error('Invalid wallet object');
  }
  const edDer = base64ToBytes(wallet.secret.ed25519);
  const mlDer = base64ToBytes(wallet.secret['ml-dsa-65']);
  const edSeed = edDer.subarray(edDer.length - 32);
  const mlSeed = mlDer.subarray(mlDer.length - 32);

  const edPub = ed25519.getPublicKey(edSeed);
  const mlKp = ml_dsa65.keygen(mlSeed);
  const expectedEd = bytesToBase64(concatBytes(ED_SPKI_PREFIX, edPub));
  const expectedMl = bytesToBase64(concatBytes(ML_SPKI_PREFIX, mlKp.publicKey));
  if (expectedEd !== wallet.keys.ed25519 || expectedMl !== wallet.keys['ml-dsa-65']) {
    throw new Error('Wallet secret keys do not match public keys');
  }
  if (deriveAddress(wallet.keys) !== wallet.address) {
    throw new Error('Wallet address checksum mismatch');
  }
  return { edSeed, mlSecretKey: mlKp.secretKey };
}

export async function encryptKeystore(wallet, passphrase) {
  validateWalletObject(wallet);
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await scryptAsync(passphrase, salt, { N: 65536, r: 8, p: 2, dkLen: 32 });
  try {
    const aad = encodeUtf8(KEYSTORE_DOMAIN);
    const plain = encodeUtf8(canonical(wallet));
    const sealed = gcm(key, iv, aad).encrypt(plain);
    const encrypted = sealed.subarray(0, sealed.length - 16);
    const tag = sealed.subarray(sealed.length - 16);
    return {
      version: '1',
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
      tag: bytesToBase64(tag),
      encrypted: bytesToBase64(encrypted),
    };
  } finally {
    key.fill(0);
  }
}

export async function decryptKeystore(entry, passphrase) {
  if (!entry || entry.version !== '1') throw new Error('Unsupported keystore version');
  const salt = base64ToBytes(entry.salt);
  const iv = base64ToBytes(entry.iv);
  const tag = base64ToBytes(entry.tag);
  const enc = base64ToBytes(entry.encrypted);
  const key = await scryptAsync(passphrase, salt, { N: 65536, r: 8, p: 2, dkLen: 32 });
  try {
    const aad = encodeUtf8(KEYSTORE_DOMAIN);
    const cipher = concatBytes(enc, tag);
    const plain = gcm(key, iv, aad).decrypt(cipher);
    const wallet = JSON.parse(decodeUtf8(plain));
    validateWalletObject(wallet);
    return wallet;
  } finally {
    key.fill(0);
  }
}

export function sealTransaction(wallet, body) {
  const { edSeed, mlSecretKey } = validateWalletObject(wallet);
  const msg = concatBytes(encodeUtf8(SIGNING_DOMAIN + '\0'), encodeUtf8(canonical(body)));
  const edSig = ed25519.sign(msg, edSeed);
  const mlSig = ml_dsa65.sign(msg, mlSecretKey);
  const envelope = canonical({
    body,
    keys: wallet.keys,
    signatures: {
      ed25519: bytesToBase64(edSig),
      'ml-dsa-65': bytesToBase64(mlSig),
    },
  });
  return encodeUtf8(envelope);
}

export async function buildLegacyClaimTypedData(pending, network, nativeAddress) {
  const legacyChecksum = new Wallet('0x' + '1'.repeat(64)).address; // unused; normalize via ethers if needed
  void legacyChecksum;
  const domain = {
    name: 'KasturiChain Mantra Wallet Migration',
    version: '1',
    chainId: pending.chainId,
    salt: pending.legacyGenesis,
  };
  return {
    domain,
    types: LEGACY_BIND_TYPES,
    primaryType: 'BindLegacyWallet',
    messageBuilder: checksumOwner => ({
      legacyOwner: checksumOwner,
      checkpointHeight: pending.checkpointHeight,
      checkpointHash: pending.checkpointHash,
      allocationRoot: '0x' + pending.allocationRoot,
      nativeNetwork: '0x' + network,
      nativeAccount: nativeAddress,
    }),
  };
}

export async function signLegacyClaimWithPrivateKey(legacySecret, pending, network, nativeAddress) {
  const clean = String(legacySecret || '').trim().replace(/^["']|["']$/g, '').replace(/[\s,;]+/g, ' ').trim();
  if (!clean) throw new Error('Enter a 64-char private key (0x...) or 12/24-word recovery phrase.');
  if (/^(0x)?[0-9a-f]{40}$/i.test(clean)) {
    throw new Error('That is a public 0x address (40 hex chars), not a private key. Export "Show private key" (64 hex chars) from MetaMask or enter your 12-word phrase.');
  }
  const pendingSet = new Set((pending?.entries || []).map(([a]) => a.toLowerCase()));

  let signer = null;
  if (clean.includes(' ')) {
    const mnemonic = Mnemonic.fromPhrase(clean.toLowerCase());
    const acctNode = HDNodeWallet.fromMnemonic(mnemonic, "m/44'/60'/0'/0");
    for (let i = 0; i < 20; i++) {
      const candidate = acctNode.deriveChild(i);
      if (!pendingSet.size || pendingSet.has(candidate.address.toLowerCase())) {
        signer = candidate;
        break;
      }
    }
    if (!signer) {
      const first = acctNode.deriveChild(0).address;
      throw new Error(`Phrase derived ${first} (indices 0–19), which is not in Pending Accounts.`);
    }
  } else {
    const hexKey = clean.startsWith('0x') || clean.startsWith('0X') ? '0x' + clean.slice(2) : clean;
    if (!/^(0x)?[0-9a-f]{64}$/i.test(hexKey)) {
      throw new Error('Invalid format: paste a 64-character hex private key (from MetaMask → Account details → Show private key) or a 12/24-word phrase separated by spaces.');
    }
    signer = new Wallet(hexKey);
    if (pendingSet.size && !pendingSet.has(signer.address.toLowerCase())) {
      throw new Error(`Key address ${signer.address} is not in Pending Accounts.`);
    }
  }

  const typed = await buildLegacyClaimTypedData(pending, network, nativeAddress);
  const message = typed.messageBuilder(signer.address);
  const legacySignature = await signer.signTypedData(typed.domain, typed.types, message);
  return { legacyAddress: signer.address.toLowerCase(), legacySignature };
}

export function formatNila(weiStr) {
  try {
    const raw = formatUnits(BigInt(weiStr || '0'), 18);
    const [whole, frac = ''] = raw.split('.');
    const trimFrac = frac.replace(/0+$/, '').slice(0, 6);
    return trimFrac ? `${Number(whole).toLocaleString('en-US')}.${trimFrac}` : Number(whole).toLocaleString('en-US');
  } catch {
    return '0';
  }
}

export function parseNilaToWei(amountStr) {
  return parseUnits(String(amountStr).trim(), 18).toString();
}

export const MAX_EDITION_CHUNK_BYTES = 7 * 1024;

/** Split UTF-8 file bytes along valid character boundaries matching panini/editions.cjs. */
export function splitEditionUtf8(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!u8.length) throw new Error('Edition source file cannot be empty.');
  new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(u8);
  const chunks = [];
  for (let start = 0; start < u8.length;) {
    let end = Math.min(start + MAX_EDITION_CHUNK_BYTES, u8.length);
    while (end < u8.length && end > start && (u8[end] & 0xc0) === 0x80) --end;
    if (end <= start) throw new Error('EDITION_UTF8');
    chunks.push(u8.subarray(start, end));
    start = end;
  }
  return chunks;
}

/** Build a deterministic Mantra v3 Satya edition manifest and chunk list matching panini/editions.cjs. */
export function prepareEdition(bytes, { title, author = '', coverSha256 = null, legacyId = null }) {
  const chunks = splitEditionUtf8(bytes);
  let progress = { bytes: '0', chunks: '0', peaks: [] };
  for (const chunk of chunks) {
    const peaks = [...progress.peaks];
    let peak = digest('Mantra/Satya/text-chunk/v1', { index: progress.chunks, data: bytesToBase64(chunk) });
    let level = 0;
    while (peaks[level]) {
      peak = digest('Mantra/Satya/text-node/v1', [peaks[level], peak]);
      peaks[level++] = null;
    }
    peaks[level] = peak;
    progress = {
      bytes: String(BigInt(progress.bytes) + BigInt(chunk.length)),
      chunks: String(BigInt(progress.chunks) + 1n),
      peaks,
    };
  }
  const cleanCover = coverSha256 ? coverSha256.replace(/^0x/, '').toLowerCase() : null;
  const manifest = {
    title: String(title || '').trim(),
    author: String(author || '').trim(),
    coverSha256: cleanCover || null,
    legacyId: legacyId || null,
    textRoot: digest('Mantra/Satya/text-root/v1', progress),
    totalBytes: progress.bytes,
    totalChunks: progress.chunks,
  };
  return { manifest, chunks };
}
