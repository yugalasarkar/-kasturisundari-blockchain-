'use strict';

const assert = require('node:assert/strict');
const { digest } = require('../panini/format.cjs');
const { Ledger } = require('../panini/ledger.cjs');
const { createWallet, seal } = require('../panini/wallet.cjs');
const { prepareEdition } = require('../panini/editions.cjs');

function makeV3Ledger(network, seller, buyer) {
  const ledger = new Ledger(network);
  ledger.version = '3';
  ledger.satyaPublisher = seller.address;
  ledger.lock(seller.address, (1000n * 10n ** 18n).toString());
  ledger.lock(buyer.address, (1000n * 10n ** 18n).toString());
  const { state, root } = ledger.commitment();
  return Ledger.restore(state, root);
}

function submitOp(ledger, wallet, nonce, height, operation) {
  const env = seal(wallet, {
    version: '1',
    network: ledger.network,
    sender: wallet.address,
    nonce: String(nonce),
    validThrough: String(height + 50n),
    operation,
  });
  return ledger.submit(env, height);
}

describe('Mantra v4 Native Satya Market & AMM DEX', function () {
  it('blocks market/dex ops in v3 and executes full atomic NFT listing, buying, canceling, and transfer cleanup in v4', function () {
    const network = 'a'.repeat(64);
    const seller = createWallet();
    const buyer = createWallet();
    const ledger = makeV3Ledger(network, seller, buyer);

    const prep = prepareEdition(Buffer.from('ॐ नमो भगवते वासुदेवाय', 'utf8'), {
      title: 'Test Gītā',
      author: 'Vyāsa',
      coverSha256: null,
      legacyId: null,
    });
    const open = submitOp(ledger, seller, 1, 10n, { kind: 'edition-open', manifest: prep.manifest });
    assert.equal(open.ok, true);
    const edId = open.edition;
    assert.equal(submitOp(ledger, seller, 2, 11n, { kind: 'edition-chunk', edition: edId, index: '0', data: prep.chunks[0].toString('base64') }).ok, true);
    assert.equal(submitOp(ledger, seller, 3, 12n, { kind: 'edition-seal', edition: edId }).ok, true);
    const pub = submitOp(ledger, seller, 4, 13n, {
      kind: 'satya-publish',
      edition: edId,
      metadataSha256: '0x' + 'b'.repeat(64),
      sourceUri: 'https://satya.yugala.org/source.json',
      metadataUri: 'https://satya.yugala.org/meta.json',
      mintNft: true,
    });
    assert.equal(pub.ok, true);
    const tokenId = pub.tokenId;

    // Must fail before v4 upgrade
    const earlyList = submitOp(ledger, seller, 5, 14n, { kind: 'nft-list', tokenId, price: (50n * 10n ** 18n).toString() });
    assert.equal(earlyList.ok, false);
    assert.equal(earlyList.code, 'MARKET_V4_ONLY');

    // Upgrade to v4
    ledger.upgradeToV4();
    const restoredInit = Ledger.restore(ledger.commitment().state, ledger.commitment().root);
    assert.equal(restoredInit.version, '4');

    // List NFT for 50 NILA
    const price = (50n * 10n ** 18n).toString();
    const listed = submitOp(restoredInit, seller, 6, 15n, { kind: 'nft-list', tokenId, price });
    assert.equal(listed.ok, true);
    assert.equal(restoredInit.nftListings.get(tokenId).price, price);

    // Non-owner cannot cancel
    const badCancel = submitOp(restoredInit, buyer, 1, 16n, { kind: 'nft-cancel', tokenId });
    assert.equal(badCancel.ok, false);
    assert.equal(badCancel.code, 'NFT_LISTING_AUTHORITY');

    // Buyer slippage rejection if maxPrice < price
    const badBuy = submitOp(restoredInit, buyer, 2, 17n, { kind: 'nft-buy', tokenId, maxPrice: (40n * 10n ** 18n).toString() });
    assert.equal(badBuy.ok, false);
    assert.equal(badBuy.code, 'NFT_PRICE_SLIPPAGE');

    // Valid atomic buy transfers NFT and pays seller immediately
    const sellerBefore = restoredInit.balance(seller.address);
    const buyerBefore = restoredInit.balance(buyer.address);
    const bought = submitOp(restoredInit, buyer, 3, 18n, { kind: 'nft-buy', tokenId, maxPrice: price });
    assert.equal(bought.ok, true);
    assert.equal(restoredInit.satyaNfts.get(tokenId).owner, buyer.address);
    assert.equal(restoredInit.nftListings.has(tokenId), false);
    assert.equal(restoredInit.balance(seller.address), sellerBefore + BigInt(price));
    assert.equal(restoredInit.balance(buyer.address), buyerBefore - BigInt(price));

    // Re-list by buyer then transfer directly -> stale listing must auto-clear
    assert.equal(submitOp(restoredInit, buyer, 4, 19n, { kind: 'nft-list', tokenId, price: (80n * 10n ** 18n).toString() }).ok, true);
    assert.equal(restoredInit.nftListings.has(tokenId), true);
    assert.equal(submitOp(restoredInit, buyer, 5, 20n, { kind: 'nft-transfer', tokenId, to: seller.address }).ok, true);
    assert.equal(restoredInit.satyaNfts.get(tokenId).owner, seller.address);
    assert.equal(restoredInit.nftListings.has(tokenId), false);

    // Snapshot roundtrip after market activity
    const snap = restoredInit.commitment();
    const reopened = Ledger.restore(snap.state, snap.root);
    assert.equal(reopened.version, '4');
  });

  it('creates tokens, creates NILA AMM pool, swaps with 0.30% fee, adds/removes LP while conserving NILA locked escrow', function () {
    const network = 'c'.repeat(64);
    const maker = createWallet();
    const trader = createWallet();
    const ledger = makeV3Ledger(network, maker, trader);
    ledger.upgradeToV4();

    // Create native USD token
    const supply = (1_000_000n * 10n ** 18n).toString();
    const tokRes = submitOp(ledger, maker, 1, 20n, {
      kind: 'dex-token-create',
      symbol: 'KUSD',
      name: 'Kasturi Dollar',
      decimals: '18',
      initialSupply: supply,
    });
    assert.equal(tokRes.ok, true);
    const tokenId = tokRes.dexToken;

    // Transfer 50,000 KUSD to trader
    const trTransfer = submitOp(ledger, maker, 2, 21n, {
      kind: 'dex-token-transfer',
      token: tokenId,
      to: trader.address,
      amount: (50_000n * 10n ** 18n).toString(),
    });
    assert.equal(trTransfer.ok, true);

    // Create pool: 100 NILA + 1,000 KUSD (1 NILA = 10 KUSD)
    const poolNila = (100n * 10n ** 18n).toString();
    const poolKusd = (1_000n * 10n ** 18n).toString();
    const poolRes = submitOp(ledger, maker, 3, 22n, {
      kind: 'dex-pool-create',
      assetA: 'NILA',
      assetB: tokenId,
      amountA: poolNila,
      amountB: poolKusd,
    });
    assert.equal(poolRes.ok, true);
    const poolId = poolRes.poolId;

    // Trader swaps 100 KUSD for NILA
    const traderNilaBefore = ledger.balance(trader.address);
    const swapRes = submitOp(ledger, trader, 1, 23n, {
      kind: 'dex-swap',
      poolId,
      assetIn: tokenId,
      amountIn: (100n * 10n ** 18n).toString(),
      minAmountOut: (8n * 10n ** 18n).toString(),
    });
    assert.equal(swapRes.ok, true);
    assert.ok(ledger.balance(trader.address) > traderNilaBefore + 8n * 10n ** 18n);

    // Trader adds liquidity proportionally
    const addRes = submitOp(ledger, trader, 2, 24n, {
      kind: 'dex-liquidity-add',
      poolId,
      amountADesired: (10n * 10n ** 18n).toString(),
      amountBDesired: (200n * 10n ** 18n).toString(),
      amountAMin: '1',
      amountBMin: '1',
    });
    assert.equal(addRes.ok, true);
    const pool = ledger.dexPools.get(poolId);
    const traderLp = pool.lpBalances.get(trader.address);
    assert.ok(traderLp > 0n);

    // Trader removes LP
    const remRes = submitOp(ledger, trader, 3, 25n, {
      kind: 'dex-liquidity-remove',
      poolId,
      lpAmount: traderLp.toString(),
      amountAMin: '1',
      amountBMin: '1',
    });
    assert.equal(remRes.ok, true);

    // Full Ledger commitment + restore verification (checks exact NILA locked invariant)
    const snap = ledger.commitment();
    const restored = Ledger.restore(snap.state, snap.root);
    assert.equal(restored.dexPools.size, 1);
    assert.equal(restored.dexTokens.get(tokenId).symbol, 'KUSD');
  });
});
