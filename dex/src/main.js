import './style.css';
import {
  assetBalanceFor, displayAmount, findPool, isqrt, less, mantraGet,
  minLiquidity, native, poolLpBalanceFor, quoteSwapOut, readAmount, same,
} from './amm.js';

const $ = id => document.getElementById(id);
const el = (tag, content, className) => {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
};
const trimAddr = v => (v ? `${v.slice(0, 10)}…${v.slice(-6)}` : '');
const paths = { swap: '/', liquidity: '/liquidity', create: '/create' };
const sections = {
  swap: ['Swap on Mantra', 'Trade native NILA and Mantra v4 tokens using Ed25519 + ML-DSA-65 signatures.', 'Swap tokens'],
  liquidity: ['Manage Liquidity', 'Add to an existing AMM pair, launch a new pool, or redeem LP shares.', 'Pool position'],
  create: ['Create Native Token', 'Deploy a native Mantra v4 token directly into post-quantum consensus.', 'New Mantra Token'],
};

const modeFromPath = () => {
  const p = location.pathname.replace(/\/$/, '') || '/';
  if (p === '/liquidity') return 'liquidity';
  if (p === '/create' || p === '/wrap') return 'create';
  return 'swap';
};

const readStore = (k, fallback) => {
  try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; }
};
const writeStore = (k, v) => {
  try { localStorage.setItem(k, JSON.stringify(v)); } catch {}
};

const state = {
  mode: modeFromPath(),
  removing: false,
  first: native,
  second: null,
  settings: { slippage: 50 },
  account: null,
  status: null,
  dex: { version: '3', tokens: [], pools: [] },
  assets: [native],
  activeDialogTarget: 'first',
  action: null,
  busy: false,
};

const savedSettings = readStore('yugala-dex-settings', {});
if (Number.isInteger(savedSettings.slippage) && savedSettings.slippage >= 1 && savedSettings.slippage <= 9999) {
  state.settings.slippage = savedSettings.slippage;
}

function details(node, entries) {
  node.replaceChildren(...entries.map(([label, value]) => {
    const item = el('div');
    const dd = el('dd');
    dd.append(value);
    item.append(el('dt', label), dd);
    return item;
  }));
  node.hidden = !entries.length;
}

function showMessage(content, error = false) {
  $('form-message').textContent = content;
  $('form-message').hidden = !content;
  $('form-message').classList.toggle('error', error);
}

function activity(message, href = null, linkLabel = '') {
  $('transaction').replaceChildren(document.createTextNode(message));
  if (href) {
    const a = el('a', linkLabel || 'Inspect ↗');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener';
    $('transaction').append(' ', a);
  }
  $('transaction').hidden = !message;
}

function tokenSymbol(token) {
  const sym = el('span', token.id !== 'NILA' ? token.symbol[0] : undefined, 'token-symbol');
  if (token.id === 'NILA') {
    const img = el('img');
    Object.assign(img, { src: '/nila.jpeg', alt: '', width: 24, height: 24 });
    sym.append(img);
  }
  return sym;
}

function renderTokenButton(which, token) {
  const btn = $(which + '-token');
  btn.replaceChildren();
  if (token) btn.append(tokenSymbol(token));
  btn.append(el('strong', token?.symbol ?? 'Select asset'), el('span', '⌄', 'chevron'));
  btn.disabled = false;
}

function assetById(id) {
  return state.assets.find(a => a.id === id) || { id, symbol: id.slice(0, 6).toUpperCase(), name: id, decimals: 18 };
}

function renderMode() {
  const isLiq = state.mode === 'liquidity';
  const isCreate = state.mode === 'create';
  const isRem = isLiq && state.removing;
  const [title, desc, formTitle] = sections[state.mode];
  $('page-title').textContent = title;
  $('page-description').textContent = desc;
  $('form-title').textContent = formTitle;

  for (const navLink of document.querySelectorAll('nav [data-mode]')) {
    if (navLink.dataset.mode === state.mode) navLink.setAttribute('aria-current', 'page');
    else navLink.removeAttribute('aria-current');
  }

  $('liquidity-tabs').hidden = !isLiq;
  $('deposit-tab').setAttribute('aria-pressed', String(!state.removing));
  $('remove-tab').setAttribute('aria-pressed', String(state.removing));
  $('swap-liq-panel').hidden = isCreate;
  $('create-panel').hidden = !isCreate;
  $('first-box').hidden = isRem;
  $('flip').hidden = isLiq || isCreate;
  $('plus').hidden = !isLiq || isRem;
  $('second-box').hidden = isRem;
  $('redemption').hidden = !isRem;
  $('second-amount').readOnly = state.mode === 'swap';

  $('first-label').textContent = isLiq ? 'Asset A deposit' : 'You sell';
  $('second-label').textContent = isLiq ? 'Asset B deposit' : 'You receive';

  renderTokenButton('first', state.first);
  renderTokenButton('second', state.second);
  updateFormState();
}

function renderSidebar() {
  $('block-height').textContent = state.status ? '#' + BigInt(state.status.height).toLocaleString('en-US') : '—';
  $('pair-count').textContent = String(state.dex.pools.length);

  const poolsBox = $('pools');
  if (!state.dex.pools.length) {
    poolsBox.replaceChildren(el('p', state.dex.version === '4'
      ? 'No liquidity pools yet. Switch to Liquidity → Add / Create Pool to launch the first pair!'
      : `Mantra node v${state.dex.version} waiting for v4 activation.`));
  } else {
    poolsBox.replaceChildren(...state.dex.pools.map(([poolId, pool]) => {
      const a = assetById(pool.assetA);
      const b = assetById(pool.assetB);
      const btn = el('button', undefined, 'pool-row');
      btn.type = 'button';
      btn.title = poolId;
      btn.append(
        el('strong', `${a.symbol} / ${b.symbol}`),
        el('small', `${displayAmount(pool.reserveA, a, 3)} ${a.symbol} · ${displayAmount(pool.reserveB, b, 3)} ${b.symbol}`)
      );
      btn.addEventListener('click', () => {
        state.first = a;
        state.second = b;
        state.mode = 'swap';
        history.replaceState(null, '', '/');
        renderMode();
      });
      return btn;
    }));
  }

  $('contract-list').replaceChildren(
    el('li', `Protocol: Mantra v${state.status?.version || state.dex.version} (Ed25519 + ML-DSA-65)`),
    el('li', 'RPC Bridge: https://satya.yugala.org/mantra-api'),
    el('li', 'AMM Fee: 0.30% · Min Liquidity: 1000 wei'),
    el('li', 'Signer: Dhana Wallet (window.dhana)')
  );
}

function renderAccount() {
  const btn = $('wallet');
  btn.textContent = state.account ? trimAddr(state.account.address) : 'Connect Dhana';
  $('first-max').hidden = !state.account || !state.first;
  if (state.account && state.first) {
    const bal = assetBalanceFor(state.first, state.account, state.dex.tokens);
    $('first-balance').textContent = `Balance: ${displayAmount(bal, state.first)} ${state.first.symbol}`;
  } else {
    $('first-balance').textContent = '';
  }
  if (state.account && state.second) {
    const bal = assetBalanceFor(state.second, state.account, state.dex.tokens);
    $('second-balance').textContent = `Balance: ${displayAmount(bal, state.second)} ${state.second.symbol}`;
  } else {
    $('second-balance').textContent = '';
  }
  const pool = findPool(state.dex.pools, state.first?.id, state.second?.id);
  if (state.account && pool) {
    const lp = poolLpBalanceFor(pool, state.account.address);
    $('lp-balance').textContent = `Your LP shares: ${lp.toString()}`;
    $('lp-max').hidden = lp === 0n;
  } else {
    $('lp-balance').textContent = pool ? `Pool total LP: ${pool.totalLp}` : '';
    $('lp-max').hidden = true;
  }
}

function updateFormState() {
  showMessage('');
  state.action = null;
  const submit = $('trade-button');
  const detailsBox = $('trade-details');
  detailsBox.hidden = true;

  renderAccount();

  if (state.dex.version !== '4') {
    submit.disabled = true;
    submit.textContent = `Waiting for Mantra v4 activation (now v${state.dex.version})`;
    return;
  }

  if (state.mode === 'create') {
    const sym = $('tok-symbol').value.trim().toUpperCase();
    const name = $('tok-name').value.trim();
    const supRaw = $('tok-supply').value.trim();
    if (!sym || !name || !supRaw) {
      submit.disabled = true;
      submit.textContent = state.account ? 'Enter symbol, name, and supply' : 'Connect Dhana Wallet to deploy token';
      return;
    }
    if (sym === 'NILA' || !/^[A-Z0-9]{1,12}$/.test(sym)) {
      showMessage('Symbol must be 1–12 uppercase letters/digits and not NILA.', true);
      submit.disabled = true;
      return;
    }
    let supWei;
    try {
      supWei = readAmount(supRaw, { decimals: 18 });
    } catch (err) {
      showMessage(err.message, true);
      submit.disabled = true;
      return;
    }
    state.action = {
      title: `Create Token ${sym}`,
      rows: [
        ['Symbol', sym],
        ['Name', name],
        ['Decimals', '18'],
        ['Initial Supply', `${supRaw} ${sym}`],
      ],
      op: {
        kind: 'dex-token-create',
        symbol: sym,
        name,
        decimals: '18',
        initialSupply: supWei.toString(),
      },
    };
    details(detailsBox, state.action.rows);
    submit.disabled = false;
    submit.textContent = state.account ? `Create ${sym} Token` : 'Connect Dhana to Create';
    return;
  }

  if (!state.first || !state.second || same(state.first.id, state.second.id)) {
    submit.disabled = true;
    submit.textContent = 'Select two different assets';
    if (state.mode === 'swap') $('second-amount').value = '';
    return;
  }

  const pool = findPool(state.dex.pools, state.first.id, state.second.id);

  if (state.mode === 'swap') {
    if (!pool) {
      $('second-amount').value = '';
      showMessage(`No ${state.first.symbol}/${state.second.symbol} pool exists yet. Create it under Liquidity.`, true);
      submit.disabled = true;
      submit.textContent = 'Pool unavailable';
      return;
    }
    const rawIn = $('first-amount').value.trim();
    if (!rawIn) {
      $('second-amount').value = '';
      submit.disabled = true;
      submit.textContent = 'Enter amount';
      return;
    }
    let amtIn;
    try {
      amtIn = readAmount(rawIn, state.first);
    } catch (err) {
      $('second-amount').value = '';
      showMessage(err.message, true);
      submit.disabled = true;
      return;
    }
    const inIsA = pool.assetA === state.first.id;
    const rIn = BigInt(inIsA ? pool.reserveA : pool.reserveB);
    const rOut = BigInt(inIsA ? pool.reserveB : pool.reserveA);
    const out = quoteSwapOut(amtIn, rIn, rOut);
    if (out <= 0n) {
      $('second-amount').value = '0';
      showMessage('Insufficient pool liquidity for this input amount.', true);
      submit.disabled = true;
      return;
    }
    $('second-amount').value = displayAmount(out, state.second, 6);
    const minOut = less(out, state.settings.slippage);
    if (minOut <= 0n) {
      showMessage('Output too small after slippage.', true);
      submit.disabled = true;
      return;
    }
    if (state.account && assetBalanceFor(state.first, state.account, state.dex.tokens) < amtIn) {
      showMessage(`Insufficient ${state.first.symbol} balance.`, true);
      submit.disabled = true;
      return;
    }
    state.action = {
      title: `Swap ${state.first.symbol} → ${state.second.symbol}`,
      rows: [
        ['Sell', `${displayAmount(amtIn, state.first)} ${state.first.symbol}`],
        ['Expected Output', `${displayAmount(out, state.second)} ${state.second.symbol}`],
        [`Minimum (${state.settings.slippage / 100}% slippage)`, `${displayAmount(minOut, state.second)} ${state.second.symbol}`],
        ['Pool Fee', '0.30%'],
      ],
      op: {
        kind: 'dex-swap',
        poolId: pool.poolId,
        assetIn: state.first.id,
        amountIn: amtIn.toString(),
        minAmountOut: minOut.toString(),
      },
    };
    details(detailsBox, state.action.rows);
    submit.disabled = false;
    submit.textContent = state.account ? `Swap ${state.first.symbol} for ${state.second.symbol}` : 'Connect Dhana to Swap';
    return;
  }

  // Liquidity mode
  if (!state.removing) {
    const raw1 = $('first-amount').value.trim();
    const raw2 = $('second-amount').value.trim();
    if (!raw1 || !raw2) {
      submit.disabled = true;
      submit.textContent = pool ? 'Enter both deposit amounts' : 'Enter initial pool amounts';
      return;
    }
    let amt1, amt2;
    try {
      amt1 = readAmount(raw1, state.first);
      amt2 = readAmount(raw2, state.second);
    } catch (err) {
      showMessage(err.message, true);
      submit.disabled = true;
      return;
    }
    if (state.account) {
      if (assetBalanceFor(state.first, state.account, state.dex.tokens) < amt1) {
        showMessage(`Insufficient ${state.first.symbol} balance.`, true);
        submit.disabled = true;
        return;
      }
      if (assetBalanceFor(state.second, state.account, state.dex.tokens) < amt2) {
        showMessage(`Insufficient ${state.second.symbol} balance.`, true);
        submit.disabled = true;
        return;
      }
    }
    if (!pool) {
      const lp = isqrt(amt1 * amt2);
      if (lp <= minLiquidity) {
        showMessage('Initial liquidity product too small (must exceed 1000 wei LP).', true);
        submit.disabled = true;
        return;
      }
      state.action = {
        title: `Create ${state.first.symbol}/${state.second.symbol} Pool`,
        rows: [
          ['Deposit A', `${displayAmount(amt1, state.first)} ${state.first.symbol}`],
          ['Deposit B', `${displayAmount(amt2, state.second)} ${state.second.symbol}`],
          ['Initial LP Shares', (lp - minLiquidity).toString()],
        ],
        op: {
          kind: 'dex-pool-create',
          assetA: state.first.id,
          assetB: state.second.id,
          amountA: amt1.toString(),
          amountB: amt2.toString(),
        },
      };
      details(detailsBox, state.action.rows);
      submit.disabled = false;
      submit.textContent = state.account ? 'Create Liquidity Pool' : 'Connect Dhana to Create Pool';
      return;
    }

    const flip = state.first.id > state.second.id;
    const dA = flip ? amt2 : amt1;
    const dB = flip ? amt1 : amt2;
    const minA = less(dA, state.settings.slippage) || 1n;
    const minB = less(dB, state.settings.slippage) || 1n;
    state.action = {
      title: `Add Liquidity to ${state.first.symbol}/${state.second.symbol}`,
      rows: [
        ['Desired ' + state.first.symbol, displayAmount(amt1, state.first)],
        ['Desired ' + state.second.symbol, displayAmount(amt2, state.second)],
        ['Slippage Guard', `${state.settings.slippage / 100}%`],
      ],
      op: {
        kind: 'dex-liquidity-add',
        poolId: pool.poolId,
        amountADesired: dA.toString(),
        amountBDesired: dB.toString(),
        amountAMin: minA.toString(),
        amountBMin: minB.toString(),
      },
    };
    details(detailsBox, state.action.rows);
    submit.disabled = false;
    submit.textContent = state.account ? 'Add Liquidity' : 'Connect Dhana to Add Liquidity';
    return;
  }

  // Remove liquidity
  if (!pool) {
    showMessage(`No ${state.first.symbol}/${state.second.symbol} pool exists.`, true);
    submit.disabled = true;
    return;
  }
  const lpStr = $('lp-amount').value.trim();
  if (!/^[1-9]\d{0,70}$/.test(lpStr)) {
    submit.disabled = true;
    submit.textContent = 'Enter LP shares (integer wei)';
    return;
  }
  const lpAmt = BigInt(lpStr);
  if (state.account && poolLpBalanceFor(pool, state.account.address) < lpAmt) {
    showMessage('Insufficient LP shares in connected wallet.', true);
    submit.disabled = true;
    return;
  }
  const totalLp = BigInt(pool.totalLp);
  const estA = (lpAmt * BigInt(pool.reserveA)) / totalLp;
  const estB = (lpAmt * BigInt(pool.reserveB)) / totalLp;
  const aInfo = assetById(pool.assetA);
  const bInfo = assetById(pool.assetB);
  state.action = {
    title: 'Remove Pool Liquidity',
    rows: [
      ['Burn LP Shares', lpStr],
      [`Est. ${aInfo.symbol}`, displayAmount(estA, aInfo)],
      [`Est. ${bInfo.symbol}`, displayAmount(estB, bInfo)],
    ],
    op: {
      kind: 'dex-liquidity-remove',
      poolId: pool.poolId,
      lpAmount: lpStr,
      amountAMin: (less(estA, state.settings.slippage) || 1n).toString(),
      amountBMin: (less(estB, state.settings.slippage) || 1n).toString(),
    },
  };
  details(detailsBox, state.action.rows);
  submit.disabled = false;
  submit.textContent = state.account ? 'Remove Liquidity' : 'Connect Dhana to Remove';
}

function openTokenModal(which) {
  state.activeDialogTarget = which;
  $('token-filter').value = '';
  renderTokenList();
  $('token-dialog').showModal();
}

function renderTokenList() {
  const q = $('token-filter').value.trim().toLowerCase();
  const list = state.assets.filter(a => !q || a.symbol.toLowerCase().includes(q) || a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q));
  const box = $('token-list');
  box.replaceChildren(...list.map(asset => {
    const btn = el('button', undefined, 'token-option');
    btn.type = 'button';
    const meta = el('div');
    meta.append(el('strong', asset.symbol), el('small', asset.name));
    const bal = state.account ? el('span', displayAmount(assetBalanceFor(asset, state.account, state.dex.tokens), asset, 4)) : el('span', '');
    btn.append(tokenSymbol(asset), meta, bal);
    btn.addEventListener('click', () => {
      const otherKey = state.activeDialogTarget === 'first' ? 'second' : 'first';
      if (state[otherKey]?.id === asset.id) {
        state[otherKey] = state[state.activeDialogTarget];
      }
      state[state.activeDialogTarget] = asset;
      $('token-dialog').close();
      renderMode();
    });
    return btn;
  }));
}

async function connectDhana() {
  if (!window.dhana?.submitOperation) {
    activity('Install or update Dhana Wallet to v1.1.0+ first ·', 'https://satya.yugala.org/wallet', 'Open Dhana Wallet ↗');
    throw Error('Dhana Wallet extension not detected.');
  }
  const acc = await window.dhana.connect();
  state.account = acc;
  renderAccount();
  updateFormState();
  return acc;
}

async function refreshDexState() {
  try {
    const [status, dex] = await Promise.all([mantraGet('/status'), mantraGet('/dex')]);
    state.status = status;
    state.dex = dex;
    state.assets = [
      native,
      ...(dex.tokens || []).map(([id, t]) => ({ id, symbol: t.symbol, name: t.name, decimals: Number(t.decimals || 18) })),
    ];
    if (!state.second && state.assets.length > 1) {
      state.second = state.assets[1];
    } else if (state.second && state.second.id !== 'NILA') {
      state.second = state.assets.find(a => a.id === state.second.id) || state.assets[1] || null;
    }
    if (state.account?.address) {
      state.account = await mantraGet(`/account?address=${encodeURIComponent(state.account.address)}`).catch(() => state.account);
    }
    $('network-state').textContent = `Connected · Mantra v${status.version} (#${BigInt(status.height).toLocaleString('en-US')})`;
    $('network-dot').style.background = '#2f8f63';
    renderSidebar();
    renderMode();
  } catch (err) {
    $('network-state').textContent = err.message || 'Mantra node unavailable';
    $('network-dot').style.background = '#b84234';
  }
}

function wireEvents() {
  for (const link of document.querySelectorAll('nav [data-mode], a.wordmark[data-mode]')) {
    link.addEventListener('click', ev => {
      ev.preventDefault();
      state.mode = link.dataset.mode;
      history.pushState(null, '', paths[state.mode]);
      renderMode();
    });
  }
  window.addEventListener('popstate', () => {
    state.mode = modeFromPath();
    renderMode();
  });
  $('deposit-tab').addEventListener('click', () => { state.removing = false; renderMode(); });
  $('remove-tab').addEventListener('click', () => { state.removing = true; renderMode(); });
  $('first-token').addEventListener('click', () => openTokenModal('first'));
  $('second-token').addEventListener('click', () => openTokenModal('second'));
  $('token-filter').addEventListener('input', renderTokenList);
  $('flip').addEventListener('click', () => {
    const tmp = state.first;
    state.first = state.second;
    state.second = tmp;
    renderMode();
  });
  $('first-max').addEventListener('click', () => {
    if (!state.account || !state.first) return;
    $('first-amount').value = displayAmount(assetBalanceFor(state.first, state.account, state.dex.tokens), state.first, 18);
    updateFormState();
  });
  $('lp-max').addEventListener('click', () => {
    const pool = findPool(state.dex.pools, state.first?.id, state.second?.id);
    if (!state.account || !pool) return;
    $('lp-amount').value = poolLpBalanceFor(pool, state.account.address).toString();
    updateFormState();
  });
  for (const id of ['first-amount', 'second-amount', 'lp-amount', 'tok-symbol', 'tok-name', 'tok-supply']) {
    $(id).addEventListener('input', updateFormState);
  }
  $('wallet').addEventListener('click', async () => {
    if (state.account) {
      $('account-address').textContent = state.account.address;
      $('account-dialog').showModal();
    } else {
      await connectDhana().catch(err => showMessage(err.message, true));
    }
  });
  $('disconnect').addEventListener('click', () => {
    state.account = null;
    $('account-dialog').close();
    updateFormState();
  });
  $('settings').addEventListener('click', () => {
    $('slippage').value = String(state.settings.slippage / 100);
    $('settings-dialog').showModal();
  });
  for (const preset of document.querySelectorAll('[data-slippage]')) {
    preset.addEventListener('click', () => { $('slippage').value = preset.dataset.slippage; });
  }
  $('settings-form').addEventListener('submit', ev => {
    ev.preventDefault();
    const bps = Math.round(Number($('slippage').value) * 100);
    if (Number.isInteger(bps) && bps >= 1 && bps <= 9999) {
      state.settings.slippage = bps;
      writeStore('yugala-dex-settings', state.settings);
    }
    $('settings-dialog').close();
    updateFormState();
  });
  for (const closeBtn of document.querySelectorAll('dialog .close')) {
    closeBtn.addEventListener('click', () => closeBtn.closest('dialog').close());
  }
  $('trade').addEventListener('submit', async ev => {
    ev.preventDefault();
    if (!state.account) {
      await connectDhana().catch(err => showMessage(err.message, true));
      return;
    }
    if (!state.action) return;
    details($('review-details'), state.action.rows);
    $('review-title').textContent = state.action.title;
    $('review-dialog').showModal();
  });
  $('submit-wallet').addEventListener('click', async () => {
    if (!state.action || state.busy) return;
    const btn = $('submit-wallet');
    state.busy = true;
    btn.disabled = true;
    btn.textContent = 'Approve in Dhana Wallet…';
    try {
      const receipt = await window.dhana.submitOperation(state.action.op);
      $('review-dialog').close();
      activity(
        `Finalized at Mantra block #${receipt.height}!`,
        `https://satya.yugala.org/mantra?q=${encodeURIComponent(receipt.id)}`,
        'View Tx in Explorer ↗'
      );
      if (state.mode === 'create') {
        $('tok-symbol').value = '';
        $('tok-name').value = '';
        $('tok-supply').value = '';
      } else {
        $('first-amount').value = '';
        if (state.mode !== 'swap') $('second-amount').value = '';
        $('lp-amount').value = '';
      }
      await refreshDexState();
    } catch (err) {
      showMessage(err.message || 'Transaction failed', true);
      $('review-dialog').close();
    } finally {
      state.busy = false;
      btn.disabled = false;
      btn.textContent = 'Approve in Dhana Wallet';
    }
  });
}

wireEvents();
renderMode();
refreshDexState();
setInterval(refreshDexState, 8000);
