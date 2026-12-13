import { ACCOUNT_RE } from './crypto.js';

export const SOCIAL_DOMAIN = 'Vrindarashtra/session/v1';

export function isSocialOrigin(origin) {
  return origin === 'https://vrindarashtra.yugala.org' || /^http:\/\/(?:localhost|127\.0\.0\.1):[0-9]{1,5}$/.test(origin);
}

export function socialMessage(challenge, origin, address) {
  if (!isSocialOrigin(origin) || challenge?.origin !== origin ||
      !ACCOUNT_RE.test(address) || challenge.address !== address ||
      !['link', 'sign-in'].includes(challenge.purpose) ||
      (challenge.purpose === 'link' ? !/^0x[0-9a-fA-F]{40}$/.test(challenge.account) : challenge.account !== '') ||
      !/^[0-9a-f]{48}$/.test(challenge.nonce) ||
      !Number.isSafeInteger(challenge.expiresAt) || challenge.expiresAt <= Date.now() ||
      challenge.expiresAt > Date.now() + 6 * 60_000) {
    throw new Error('Invalid or expired Vrindarashtra request.');
  }
  return [
    'Vrindarashtra wallet authorization',
    `Purpose: ${challenge.purpose}`,
    `Site: ${origin}`,
    `Dhana account: ${address}`,
    `Social account: ${challenge.account || 'linked account'}`,
    `Nonce: ${challenge.nonce}`,
    `Expires: ${new Date(challenge.expiresAt).toISOString()}`,
    'This authorization is free and does not send a transaction.',
  ].join('\n');
}
