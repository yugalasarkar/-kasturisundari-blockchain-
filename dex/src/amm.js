import { formatUnits, parseUnits } from 'ethers';

export const native = { id: 'NILA', symbol: 'NILA', name: 'Native NILA', decimals: 18 };
export const standardFeeBps = 30n;
export const minLiquidity = 1000n;

export const same = (a, b) => a === b;
export const less = (value, bps) => (value * BigInt(10000 - bps)) / 10000n;

export function readAmount(input, token) {
  if (!token || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(input) || input.length > 78) {
    throw Error('Enter a valid positive amount.');
  }
  try {
    const value = parseUnits(input, token.decimals);
    if (value > 0n) return value;
  } catch {}
  throw Error('Enter a positive amount within the asset decimals.');
}

export function displayAmount(amount, token, places = 6) {
  const [whole, fraction = ''] = formatUnits(BigInt(amount), token?.decimals ?? 18).split('.');
  const short = fraction.slice(0, places).replace(/0+$/, '');
  if (BigInt(amount) > 0n && whole === '0' && !short && places) return '<0.' + '0'.repeat(places - 1) + '1';
  return short ? `${whole}.${short}` : whole;
}

export function isqrt(n) {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) >> 1n;
  while (y < x) {
    x = y;
    y = (x + n / x) >> 1n;
  }
  return x;
}

export async function mantraGet(path) {
  const res = await fetch('/mantra-api/v1' + path, {
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(data.error || `Mantra node HTTP ${res.status}`);
  return data;
}

export function quoteSwapOut(amountIn, reserveIn, reserveOut) {
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return 0n;
  const withFee = amountIn * (10000n - standardFeeBps);
  const out = (withFee * reserveOut) / (reserveIn * 10000n + withFee);
  return out >= reserveOut ? 0n : out;
}

export function findPool(pools, asset1, asset2) {
  if (!asset1 || !asset2 || asset1 === asset2) return null;
  const [assetA, assetB] = asset1 < asset2 ? [asset1, asset2] : [asset2, asset1];
  const entry = pools.find(([, p]) => p.assetA === assetA && p.assetB === assetB);
  if (!entry) return null;
  const [poolId, p] = entry;
  return { poolId, ...p };
}

export function assetBalanceFor(token, accountData, rawTokens) {
  if (!accountData?.address || !token) return 0n;
  if (token.id === 'NILA') return BigInt(accountData.balance || '0');
  const found = rawTokens.find(([id]) => id === token.id)?.[1];
  if (!found) return 0n;
  const row = (found.balances || []).find(([addr]) => addr === accountData.address);
  return row ? BigInt(row[1]) : 0n;
}

export function poolLpBalanceFor(pool, address) {
  if (!pool || !address) return 0n;
  const row = (pool.lpBalances || []).find(([addr]) => addr === address);
  return row ? BigInt(row[1]) : 0n;
}
