'use strict';

const {
  ACCOUNT, HASH, MAX_LOCKED, checked, digest, exactKeys, requireRule, uint,
} = require('./format.cjs');

const MAX_TOKEN_SUPPLY = (1n << 120n) - 1n;
const MAX_TOKENS = 1_000;
const MAX_POOLS = 1_000;
const MAX_LISTINGS = 5_000;
const DEX_FEE_BPS = 30n;
const DEX_MIN_LIQUIDITY = 1_000n;
const TOKEN_SYMBOL = /^[A-Z0-9]{1,12}$/;

const MARKET_KINDS = new Set(['nft-list', 'nft-cancel', 'nft-buy']);
const DEX_KINDS = new Set([
  'dex-token-create',
  'dex-token-transfer',
  'dex-pool-create',
  'dex-liquidity-add',
  'dex-liquidity-remove',
  'dex-swap',
]);

function isTokenIdStr(v) {
  return typeof v === 'string' && v.length >= 1 && v.length <= 80;
}

function isAssetId(v) {
  return v === 'NILA' || (typeof v === 'string' && HASH.test(v));
}

function checkTokenName(name) {
  requireRule(
    typeof name === 'string' &&
      Buffer.byteLength(name) >= 1 &&
      Buffer.byteLength(name) <= 48 &&
      Buffer.from(name).toString('utf8') === name &&
      !/[\u0000-\u001f\u007f]/u.test(name),
    'DEX_TOKEN_NAME'
  );
}

function validateMarketDexOperation(op) {
  if (op.kind === 'nft-list') {
    exactKeys(op, ['kind', 'tokenId', 'price']);
    requireRule(isTokenIdStr(op.tokenId), 'NFT_TOKEN');
    requireRule(uint(op.price, MAX_LOCKED) > 0n, 'NFT_PRICE');
    return;
  }
  if (op.kind === 'nft-cancel') {
    exactKeys(op, ['kind', 'tokenId']);
    requireRule(isTokenIdStr(op.tokenId), 'NFT_TOKEN');
    return;
  }
  if (op.kind === 'nft-buy') {
    exactKeys(op, ['kind', 'tokenId', 'maxPrice']);
    requireRule(isTokenIdStr(op.tokenId), 'NFT_TOKEN');
    requireRule(uint(op.maxPrice, MAX_LOCKED) > 0n, 'NFT_PRICE');
    return;
  }
  if (op.kind === 'dex-token-create') {
    exactKeys(op, ['kind', 'symbol', 'name', 'decimals', 'initialSupply']);
    requireRule(typeof op.symbol === 'string' && op.symbol !== 'NILA' && TOKEN_SYMBOL.test(op.symbol), 'DEX_SYMBOL');
    checkTokenName(op.name);
    uint(op.decimals, 18n);
    requireRule(uint(op.initialSupply, MAX_TOKEN_SUPPLY) > 0n, 'DEX_SUPPLY');
    return;
  }
  if (op.kind === 'dex-token-transfer') {
    exactKeys(op, ['kind', 'token', 'to', 'amount']);
    requireRule(typeof op.token === 'string' && HASH.test(op.token), 'DEX_TOKEN');
    requireRule(typeof op.to === 'string' && ACCOUNT.test(op.to), 'RECIPIENT');
    requireRule(uint(op.amount, MAX_TOKEN_SUPPLY) > 0n, 'DEX_AMOUNT');
    return;
  }
  if (op.kind === 'dex-pool-create') {
    exactKeys(op, ['kind', 'assetA', 'assetB', 'amountA', 'amountB']);
    requireRule(isAssetId(op.assetA) && isAssetId(op.assetB) && op.assetA !== op.assetB, 'DEX_PAIR');
    requireRule(uint(op.amountA, MAX_TOKEN_SUPPLY) > 0n && uint(op.amountB, MAX_TOKEN_SUPPLY) > 0n, 'DEX_AMOUNT');
    return;
  }
  if (op.kind === 'dex-liquidity-add') {
    exactKeys(op, ['kind', 'poolId', 'amountADesired', 'amountBDesired', 'amountAMin', 'amountBMin']);
    requireRule(typeof op.poolId === 'string' && HASH.test(op.poolId), 'DEX_POOL');
    requireRule(uint(op.amountADesired, MAX_TOKEN_SUPPLY) > 0n && uint(op.amountBDesired, MAX_TOKEN_SUPPLY) > 0n, 'DEX_AMOUNT');
    uint(op.amountAMin, MAX_TOKEN_SUPPLY);
    uint(op.amountBMin, MAX_TOKEN_SUPPLY);
    return;
  }
  if (op.kind === 'dex-liquidity-remove') {
    exactKeys(op, ['kind', 'poolId', 'lpAmount', 'amountAMin', 'amountBMin']);
    requireRule(typeof op.poolId === 'string' && HASH.test(op.poolId), 'DEX_POOL');
    requireRule(uint(op.lpAmount, MAX_TOKEN_SUPPLY) > 0n, 'DEX_AMOUNT');
    uint(op.amountAMin, MAX_TOKEN_SUPPLY);
    uint(op.amountBMin, MAX_TOKEN_SUPPLY);
    return;
  }
  if (op.kind === 'dex-swap') {
    exactKeys(op, ['kind', 'poolId', 'assetIn', 'amountIn', 'minAmountOut']);
    requireRule(typeof op.poolId === 'string' && HASH.test(op.poolId), 'DEX_POOL');
    requireRule(isAssetId(op.assetIn), 'DEX_ASSET');
    requireRule(uint(op.amountIn, MAX_TOKEN_SUPPLY) > 0n, 'DEX_AMOUNT');
    uint(op.minAmountOut, MAX_TOKEN_SUPPLY);
    return;
  }
  requireRule(false, 'OPERATION');
}

function isqrt(n) {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) >> 1n;
  while (y < x) {
    x = y;
    y = (x + n / x) >> 1n;
  }
  return x;
}

function sortedEntries(map, mapVal = v => v) {
  return Array.from(map.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => [k, mapVal(v)]);
}

function restoreNftListings(raw, satyaNfts) {
  requireRule(Array.isArray(raw) && raw.length <= MAX_LISTINGS, 'NFT_LISTINGS');
  const map = new Map();
  for (const row of raw) {
    requireRule(Array.isArray(row) && row.length === 2 && isTokenIdStr(row[0]) && !map.has(row[0]), 'NFT_LISTINGS');
    const item = row[1];
    exactKeys(item, ['seller', 'price', 'listedAt']);
    requireRule(ACCOUNT.test(item.seller), 'NFT_LISTINGS');
    requireRule(uint(item.price, MAX_LOCKED) > 0n, 'NFT_LISTINGS');
    uint(item.listedAt);
    const nft = satyaNfts.get(row[0]);
    requireRule(nft && nft.owner === item.seller, 'NFT_LISTINGS');
    map.set(row[0], { ...item });
  }
  return map;
}

function serializeNftListings(listings) {
  return sortedEntries(listings, v => ({ ...v }));
}

function restoreDexTokens(raw) {
  requireRule(Array.isArray(raw) && raw.length <= MAX_TOKENS, 'DEX_TOKENS');
  const map = new Map();
  for (const row of raw) {
    requireRule(Array.isArray(row) && row.length === 2 && HASH.test(row[0]) && !map.has(row[0]), 'DEX_TOKENS');
    const t = row[1];
    exactKeys(t, ['creator', 'symbol', 'name', 'decimals', 'totalSupply', 'balances']);
    requireRule(ACCOUNT.test(t.creator) && t.symbol !== 'NILA' && TOKEN_SYMBOL.test(t.symbol), 'DEX_TOKENS');
    checkTokenName(t.name);
    uint(t.decimals, 18n);
    const total = uint(t.totalSupply, MAX_TOKEN_SUPPLY);
    requireRule(total > 0n && Array.isArray(t.balances), 'DEX_TOKENS');
    const balances = new Map();
    for (const entry of t.balances) {
      requireRule(Array.isArray(entry) && entry.length === 2 && ACCOUNT.test(entry[0]) && !balances.has(entry[0]), 'DEX_TOKENS');
      const amt = uint(entry[1], MAX_TOKEN_SUPPLY);
      requireRule(amt > 0n, 'DEX_TOKENS');
      balances.set(entry[0], amt);
    }
    map.set(row[0], { creator: t.creator, symbol: t.symbol, name: t.name, decimals: t.decimals, totalSupply: t.totalSupply, balances });
  }
  return map;
}

function serializeDexTokens(tokens) {
  return sortedEntries(tokens, t => ({
    creator: t.creator,
    symbol: t.symbol,
    name: t.name,
    decimals: t.decimals,
    totalSupply: t.totalSupply,
    balances: sortedEntries(t.balances, v => v.toString()),
  }));
}

function restoreDexPools(raw, dexTokens) {
  requireRule(Array.isArray(raw) && raw.length <= MAX_POOLS, 'DEX_POOLS');
  const map = new Map();
  for (const row of raw) {
    requireRule(Array.isArray(row) && row.length === 2 && HASH.test(row[0]) && !map.has(row[0]), 'DEX_POOLS');
    const p = row[1];
    exactKeys(p, ['assetA', 'assetB', 'reserveA', 'reserveB', 'totalLp', 'feeBps', 'lpBalances']);
    requireRule(isAssetId(p.assetA) && isAssetId(p.assetB) && p.assetA < p.assetB, 'DEX_POOLS');
    if (p.assetA !== 'NILA') requireRule(dexTokens.has(p.assetA), 'DEX_POOLS');
    if (p.assetB !== 'NILA') requireRule(dexTokens.has(p.assetB), 'DEX_POOLS');
    const maxA = p.assetA === 'NILA' ? MAX_LOCKED : MAX_TOKEN_SUPPLY;
    const maxB = p.assetB === 'NILA' ? MAX_LOCKED : MAX_TOKEN_SUPPLY;
    requireRule(uint(p.reserveA, maxA) > 0n && uint(p.reserveB, maxB) > 0n, 'DEX_POOLS');
    const totalLp = uint(p.totalLp, MAX_TOKEN_SUPPLY);
    requireRule(totalLp > DEX_MIN_LIQUIDITY && p.feeBps === DEX_FEE_BPS.toString() && Array.isArray(p.lpBalances), 'DEX_POOLS');
    const lpBalances = new Map();
    let lpSum = 0n;
    for (const entry of p.lpBalances) {
      requireRule(Array.isArray(entry) && entry.length === 2 && ACCOUNT.test(entry[0]) && !lpBalances.has(entry[0]), 'DEX_POOLS');
      const amt = uint(entry[1], MAX_TOKEN_SUPPLY);
      requireRule(amt > 0n, 'DEX_POOLS');
      lpSum += amt;
      lpBalances.set(entry[0], amt);
    }
    requireRule(lpSum + DEX_MIN_LIQUIDITY === totalLp, 'DEX_POOLS');
    map.set(row[0], {
      assetA: p.assetA,
      assetB: p.assetB,
      reserveA: p.reserveA,
      reserveB: p.reserveB,
      totalLp: p.totalLp,
      feeBps: p.feeBps,
      lpBalances,
    });
  }
  const pooledByToken = new Map();
  for (const p of map.values()) {
    if (p.assetA !== 'NILA') pooledByToken.set(p.assetA, (pooledByToken.get(p.assetA) ?? 0n) + BigInt(p.reserveA));
    if (p.assetB !== 'NILA') pooledByToken.set(p.assetB, (pooledByToken.get(p.assetB) ?? 0n) + BigInt(p.reserveB));
  }
  for (const [tokenId, tok] of dexTokens.entries()) {
    let userSum = 0n;
    for (const v of tok.balances.values()) userSum += v;
    requireRule(userSum + (pooledByToken.get(tokenId) ?? 0n) === BigInt(tok.totalSupply), 'DEX_SUPPLY');
  }
  return map;
}

function serializeDexPools(pools) {
  return sortedEntries(pools, p => ({
    assetA: p.assetA,
    assetB: p.assetB,
    reserveA: p.reserveA,
    reserveB: p.reserveB,
    totalLp: p.totalLp,
    feeBps: p.feeBps,
    lpBalances: sortedEntries(p.lpBalances, v => v.toString()),
  }));
}

function dexNilaEscrow(pools) {
  if (!pools) return 0n;
  let total = 0n;
  for (const p of pools.values()) {
    if (p.assetA === 'NILA') total += BigInt(p.reserveA);
    if (p.assetB === 'NILA') total += BigInt(p.reserveB);
  }
  return total;
}

function applyMarketOperation(ledger, sender, op, height) {
  if (op.kind === 'nft-list') {
    const nft = ledger.satyaNfts.get(op.tokenId);
    requireRule(nft && nft.owner === sender, 'NFT_NOT_OWNER');
    if (!ledger.nftListings.has(op.tokenId)) {
      requireRule(ledger.nftListings.size < MAX_LISTINGS, 'NFT_LISTINGS_FULL');
    }
    ledger.nftListings.set(op.tokenId, { seller: sender, price: op.price, listedAt: height.toString() });
    return { nftListed: op.tokenId, price: op.price };
  }
  if (op.kind === 'nft-cancel') {
    const listing = ledger.nftListings.get(op.tokenId);
    requireRule(listing && listing.seller === sender, 'NFT_LISTING_AUTHORITY');
    ledger.nftListings.delete(op.tokenId);
    return { nftCanceled: op.tokenId };
  }
  if (op.kind === 'nft-buy') {
    const listing = ledger.nftListings.get(op.tokenId);
    requireRule(listing, 'NFT_NOT_LISTED');
    const nft = ledger.satyaNfts.get(op.tokenId);
    requireRule(nft && nft.owner === listing.seller, 'NFT_LISTING_STALE');
    requireRule(sender !== listing.seller, 'NFT_SELF_BUY');
    const price = BigInt(listing.price);
    requireRule(price <= uint(op.maxPrice, MAX_LOCKED), 'NFT_PRICE_SLIPPAGE');
    requireRule(ledger.balance(sender) >= price, 'FUNDS');

    const buyerNext = ledger.balance(sender) - price;
    if (buyerNext === 0n) ledger.balances.delete(sender);
    else ledger.balances.set(sender, buyerNext);
    ledger.balances.set(listing.seller, checked(ledger.balance(listing.seller) + price, MAX_LOCKED));
    ledger.satyaNfts.set(op.tokenId, { ...nft, owner: sender });
    ledger.nftListings.delete(op.tokenId);
    return { nftSold: op.tokenId, seller: listing.seller, buyer: sender, price: listing.price };
  }
  requireRule(false, 'OPERATION');
}

function assetBalance(ledger, asset, addr) {
  if (asset === 'NILA') return ledger.balance(addr);
  const tok = ledger.dexTokens.get(asset);
  requireRule(tok, 'DEX_TOKEN');
  return tok.balances.get(addr) ?? 0n;
}

function debitAsset(ledger, asset, addr, amt) {
  if (asset === 'NILA') {
    const cur = ledger.balance(addr);
    requireRule(cur >= amt, 'FUNDS');
    const next = cur - amt;
    if (next === 0n) ledger.balances.delete(addr);
    else ledger.balances.set(addr, next);
    return;
  }
  const tok = ledger.dexTokens.get(asset);
  requireRule(tok, 'DEX_TOKEN');
  const cur = tok.balances.get(addr) ?? 0n;
  requireRule(cur >= amt, 'DEX_BALANCE');
  const next = cur - amt;
  if (next === 0n) tok.balances.delete(addr);
  else tok.balances.set(addr, next);
}

function creditAsset(ledger, asset, addr, amt) {
  if (amt === 0n) return;
  if (asset === 'NILA') {
    ledger.balances.set(addr, checked(ledger.balance(addr) + amt, MAX_LOCKED));
    return;
  }
  const tok = ledger.dexTokens.get(asset);
  requireRule(tok, 'DEX_TOKEN');
  const cur = tok.balances.get(addr) ?? 0n;
  tok.balances.set(addr, checked(cur + amt, MAX_TOKEN_SUPPLY));
}

function applyDexOperation(ledger, sender, txId, op) {
  if (op.kind === 'dex-token-create') {
    requireRule(ledger.dexTokens.size < MAX_TOKENS, 'DEX_TOKENS_FULL');
    const tokenId = digest('Mantra/DEX/token/v1', { network: ledger.network, transactionId: txId });
    requireRule(!ledger.dexTokens.has(tokenId), 'DEX_TOKEN_EXISTS');
    const balances = new Map([[sender, uint(op.initialSupply, MAX_TOKEN_SUPPLY)]]);
    ledger.dexTokens.set(tokenId, {
      creator: sender,
      symbol: op.symbol,
      name: op.name,
      decimals: op.decimals,
      totalSupply: op.initialSupply,
      balances,
    });
    return { dexToken: tokenId, symbol: op.symbol, initialSupply: op.initialSupply };
  }

  if (op.kind === 'dex-token-transfer') {
    const amt = uint(op.amount, MAX_TOKEN_SUPPLY);
    debitAsset(ledger, op.token, sender, amt);
    creditAsset(ledger, op.token, op.to, amt);
    return { dexToken: op.token, to: op.to, amount: op.amount };
  }

  if (op.kind === 'dex-pool-create') {
    requireRule(ledger.dexPools.size < MAX_POOLS, 'DEX_POOLS_FULL');
    const flip = op.assetA > op.assetB;
    const assetA = flip ? op.assetB : op.assetA;
    const assetB = flip ? op.assetA : op.assetB;
    const amtA = uint(flip ? op.amountB : op.amountA, assetA === 'NILA' ? MAX_LOCKED : MAX_TOKEN_SUPPLY);
    const amtB = uint(flip ? op.amountA : op.amountB, assetB === 'NILA' ? MAX_LOCKED : MAX_TOKEN_SUPPLY);
    if (assetA !== 'NILA') requireRule(ledger.dexTokens.has(assetA), 'DEX_TOKEN');
    if (assetB !== 'NILA') requireRule(ledger.dexTokens.has(assetB), 'DEX_TOKEN');

    const poolId = digest('Mantra/DEX/pool/v1', { network: ledger.network, assetA, assetB });
    requireRule(!ledger.dexPools.has(poolId), 'DEX_POOL_EXISTS');

    const totalLp = isqrt(amtA * amtB);
    requireRule(totalLp > DEX_MIN_LIQUIDITY && totalLp <= MAX_TOKEN_SUPPLY, 'DEX_LIQUIDITY_LOW');
    const senderLp = totalLp - DEX_MIN_LIQUIDITY;

    // Verify both balances before any state mutation
    requireRule(assetBalance(ledger, assetA, sender) >= amtA, assetA === 'NILA' ? 'FUNDS' : 'DEX_BALANCE');
    requireRule(assetBalance(ledger, assetB, sender) >= amtB, assetB === 'NILA' ? 'FUNDS' : 'DEX_BALANCE');
    debitAsset(ledger, assetA, sender, amtA);
    debitAsset(ledger, assetB, sender, amtB);

    ledger.dexPools.set(poolId, {
      assetA,
      assetB,
      reserveA: amtA.toString(),
      reserveB: amtB.toString(),
      totalLp: totalLp.toString(),
      feeBps: DEX_FEE_BPS.toString(),
      lpBalances: new Map([[sender, senderLp]]),
    });
    return { poolId, assetA, assetB, reserveA: amtA.toString(), reserveB: amtB.toString(), lpMinted: senderLp.toString() };
  }

  if (op.kind === 'dex-liquidity-add') {
    const pool = ledger.dexPools.get(op.poolId);
    requireRule(pool, 'DEX_POOL');
    const rA = BigInt(pool.reserveA);
    const rB = BigInt(pool.reserveB);
    const totalLp = BigInt(pool.totalLp);
    const dA = uint(op.amountADesired, pool.assetA === 'NILA' ? MAX_LOCKED : MAX_TOKEN_SUPPLY);
    const dB = uint(op.amountBDesired, pool.assetB === 'NILA' ? MAX_LOCKED : MAX_TOKEN_SUPPLY);
    const minA = uint(op.amountAMin, MAX_TOKEN_SUPPLY);
    const minB = uint(op.amountBMin, MAX_TOKEN_SUPPLY);

    let amtA;
    let amtB;
    const bOptimal = (dA * rB) / rA;
    if (bOptimal <= dB) {
      requireRule(bOptimal >= minB && bOptimal > 0n, 'DEX_SLIPPAGE');
      amtA = dA;
      amtB = bOptimal;
    } else {
      const aOptimal = (dB * rA) / rB;
      requireRule(aOptimal <= dA && aOptimal >= minA && aOptimal > 0n, 'DEX_SLIPPAGE');
      amtA = aOptimal;
      amtB = dB;
    }
    const maxA = pool.assetA === 'NILA' ? MAX_LOCKED : MAX_TOKEN_SUPPLY;
    const maxB = pool.assetB === 'NILA' ? MAX_LOCKED : MAX_TOKEN_SUPPLY;
    const nextRA = checked(rA + amtA, maxA);
    const nextRB = checked(rB + amtB, maxB);
    const lpA = (amtA * totalLp) / rA;
    const lpB = (amtB * totalLp) / rB;
    const minted = lpA < lpB ? lpA : lpB;
    requireRule(minted > 0n, 'DEX_LIQUIDITY_LOW');
    const nextTotalLp = checked(totalLp + minted, MAX_TOKEN_SUPPLY);

    requireRule(assetBalance(ledger, pool.assetA, sender) >= amtA, pool.assetA === 'NILA' ? 'FUNDS' : 'DEX_BALANCE');
    requireRule(assetBalance(ledger, pool.assetB, sender) >= amtB, pool.assetB === 'NILA' ? 'FUNDS' : 'DEX_BALANCE');
    debitAsset(ledger, pool.assetA, sender, amtA);
    debitAsset(ledger, pool.assetB, sender, amtB);

    pool.reserveA = nextRA.toString();
    pool.reserveB = nextRB.toString();
    pool.totalLp = nextTotalLp.toString();
    pool.lpBalances.set(sender, (pool.lpBalances.get(sender) ?? 0n) + minted);
    return { poolId: op.poolId, amountA: amtA.toString(), amountB: amtB.toString(), lpMinted: minted.toString() };
  }

  if (op.kind === 'dex-liquidity-remove') {
    const pool = ledger.dexPools.get(op.poolId);
    requireRule(pool, 'DEX_POOL');
    const lpAmt = uint(op.lpAmount, MAX_TOKEN_SUPPLY);
    const curLp = pool.lpBalances.get(sender) ?? 0n;
    requireRule(curLp >= lpAmt, 'DEX_LP_BALANCE');
    const rA = BigInt(pool.reserveA);
    const rB = BigInt(pool.reserveB);
    const totalLp = BigInt(pool.totalLp);
    const amtA = (lpAmt * rA) / totalLp;
    const amtB = (lpAmt * rB) / totalLp;
    requireRule(amtA > 0n && amtB > 0n && amtA >= uint(op.amountAMin, MAX_TOKEN_SUPPLY) && amtB >= uint(op.amountBMin, MAX_TOKEN_SUPPLY), 'DEX_SLIPPAGE');

    const nextLp = curLp - lpAmt;
    if (nextLp === 0n) pool.lpBalances.delete(sender);
    else pool.lpBalances.set(sender, nextLp);
    pool.totalLp = (totalLp - lpAmt).toString();
    pool.reserveA = (rA - amtA).toString();
    pool.reserveB = (rB - amtB).toString();
    creditAsset(ledger, pool.assetA, sender, amtA);
    creditAsset(ledger, pool.assetB, sender, amtB);
    return { poolId: op.poolId, amountA: amtA.toString(), amountB: amtB.toString(), lpBurned: lpAmt.toString() };
  }

  if (op.kind === 'dex-swap') {
    const pool = ledger.dexPools.get(op.poolId);
    requireRule(pool && (op.assetIn === pool.assetA || op.assetIn === pool.assetB), 'DEX_POOL');
    const inIsA = op.assetIn === pool.assetA;
    const assetOut = inIsA ? pool.assetB : pool.assetA;
    const rIn = BigInt(inIsA ? pool.reserveA : pool.reserveB);
    const rOut = BigInt(inIsA ? pool.reserveB : pool.reserveA);
    const amtIn = uint(op.amountIn, op.assetIn === 'NILA' ? MAX_LOCKED : MAX_TOKEN_SUPPLY);
    const minOut = uint(op.minAmountOut, MAX_TOKEN_SUPPLY);

    const amtInWithFee = amtIn * (10_000n - DEX_FEE_BPS);
    const amtOut = (amtInWithFee * rOut) / (rIn * 10_000n + amtInWithFee);
    requireRule(amtOut > 0n && amtOut >= minOut && amtOut < rOut, 'DEX_SLIPPAGE');
    const maxIn = op.assetIn === 'NILA' ? MAX_LOCKED : MAX_TOKEN_SUPPLY;
    const nextRIn = checked(rIn + amtIn, maxIn);
    const nextROut = rOut - amtOut;

    requireRule(assetBalance(ledger, op.assetIn, sender) >= amtIn, op.assetIn === 'NILA' ? 'FUNDS' : 'DEX_BALANCE');
    debitAsset(ledger, op.assetIn, sender, amtIn);
    creditAsset(ledger, assetOut, sender, amtOut);

    if (inIsA) {
      pool.reserveA = nextRIn.toString();
      pool.reserveB = nextROut.toString();
    } else {
      pool.reserveB = nextRIn.toString();
      pool.reserveA = nextROut.toString();
    }
    return { poolId: op.poolId, assetIn: op.assetIn, assetOut, amountIn: amtIn.toString(), amountOut: amtOut.toString() };
  }

  requireRule(false, 'OPERATION');
}

module.exports = {
  MARKET_KINDS,
  DEX_KINDS,
  DEX_FEE_BPS,
  DEX_MIN_LIQUIDITY,
  validateMarketDexOperation,
  restoreNftListings,
  serializeNftListings,
  restoreDexTokens,
  serializeDexTokens,
  restoreDexPools,
  serializeDexPools,
  dexNilaEscrow,
  applyMarketOperation,
  applyDexOperation,
};
