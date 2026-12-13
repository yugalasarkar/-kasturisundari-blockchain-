import { getAddress, verifyTypedData } from 'ethers';
import { ACCOUNT_RE, DEFAULT_RPC, buildLegacyClaimTypedData, parseNilaToWei } from './crypto.js';

export const MAINNET = '5267c175f6a2e73b6a0d4c8eb5e16e2d09e0d8831ba120ec7aa8a03c62f320b5';
export const LEGACY_GENESIS = '0x1a6c9aeaf0ed49a61609d6fb0f5cc9f1128f254d7415c4848a82c6e77e746985';
export const AUTO_LOCK_MS = 24 * 60 * 60 * 1000;
const networkId = /^[0-9a-f]{64}$/;
const uint = /^(0|[1-9][0-9]{0,77})$/;

export function normalizeRpc(raw) {
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' &&
      (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw new Error('Use an HTTPS node URL or a local HTTP endpoint.');
  }
  return url.href.replace(/\/+$/, '');
}

export function assertNetwork(status, rpc, customPin) {
  const expected = rpc === DEFAULT_RPC ? MAINNET : customPin;
  if (status?.name !== 'Mantra' || !networkId.test(status.network ?? '') || !uint.test(status.height ?? '')) {
    throw new Error('The node did not return a Mantra network identity.');
  }
  if (!expected || status.network !== expected) throw new Error('The node does not match the trusted network fingerprint.');
  return status;
}

export function prepareTransfer({ recipient, amount, sender, balance }) {
  const to = recipient.trim();
  if (!ACCOUNT_RE.test(sender) || !ACCOUNT_RE.test(to)) throw new Error('Enter a complete Mantra address starting with निल१.');
  if (to === sender) throw new Error('Choose a recipient other than the sending account.');
  if (!/^(?:\d+)(?:\.\d{1,18})?$/.test(amount.trim())) throw new Error('Enter a NILA amount with up to 18 decimals.');
  const wei = parseNilaToWei(amount);
  if (!uint.test(wei) || BigInt(wei) === 0n) throw new Error('Enter a positive NILA amount.');
  if (!uint.test(balance ?? '')) throw new Error('The sender balance is unavailable. Refresh the account.');
  if (BigInt(wei) > BigInt(balance)) throw new Error('The amount exceeds the confirmed balance.');
  return { kind: 'send', to, amount: wei };
}

export function restoreProfiles(stored) {
  const profiles = new Map();
  for (const profile of Array.isArray(stored.accounts) ? stored.accounts : []) {
    if (ACCOUNT_RE.test(profile?.address) && profile.keystore?.version === '1') profiles.set(profile.address, profile);
  }
  if (ACCOUNT_RE.test(stored.activeAddress ?? '') && stored.keystore?.version === '1' && !profiles.has(stored.activeAddress)) {
    profiles.set(stored.activeAddress, { address: stored.activeAddress, label: 'Account 1', keystore: stored.keystore });
  }
  return [...profiles.values()];
}

export async function requestLegacyProof(provider, pending, status, nativeAddress) {
  if (!provider?.request) throw new Error('Open the full-page wallet in a browser with an Ethereum wallet installed.');
  if (status.network !== MAINNET || String(pending?.chainId) !== '108108' || pending.legacyGenesis !== LEGACY_GENESIS ||
      !/^0x[0-9a-f]{64}$/.test(pending.checkpointHash ?? '') || !networkId.test(pending.allocationRoot ?? '') ||
      !uint.test(pending.checkpointHeight ?? '') || !uint.test(pending.claimCutoffHeight ?? '') ||
      !ACCOUNT_RE.test(nativeAddress)) throw new Error('The migration checkpoint is unavailable or invalid.');
  if (BigInt(status.height) >= BigInt(pending.claimCutoffHeight)) throw new Error('The migration signing window has ended.');
  const [selected] = await provider.request({ method: 'eth_requestAccounts' });
  const legacyAddress = getAddress(selected);
  const [chain, genesis] = await Promise.all([
    provider.request({ method: 'eth_chainId' }),
    provider.request({ method: 'eth_getBlockByNumber', params: ['0x0', false] }),
  ]);
  if (BigInt(chain) !== 108108n || genesis?.hash?.toLowerCase() !== LEGACY_GENESIS) {
    throw new Error('Select the original KasturiChain network (108108) in your Ethereum wallet.');
  }
  const match = (pending.entries ?? []).find(([address]) => address.toLowerCase() === legacyAddress.toLowerCase());
  if (!match) throw new Error('This address has no unclaimed entry at the migration checkpoint.');
  const typed = await buildLegacyClaimTypedData(pending, status.network, nativeAddress);
  const message = typed.messageBuilder(legacyAddress);
  const params = [legacyAddress, JSON.stringify({ domain: { ...typed.domain, chainId: '108108' },
    types: { ...typed.types, EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' }, { name: 'salt', type: 'bytes32' }] }, primaryType: typed.primaryType, message })];
  const legacySignature = await provider.request({ method: 'eth_signTypedData_v4', params });
  if (verifyTypedData(typed.domain, typed.types, message, legacySignature) !== legacyAddress) {
    throw new Error('The signature does not match the legacy account and destination.');
  }
  return { legacyAddress: legacyAddress.toLowerCase(), legacySignature, rights: match[1], checkpoint: pending.checkpointHash };
}
