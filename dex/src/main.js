import './style.css';
import { Amm, assertNetwork, depositAmounts, displayAmount, formatUnits, getAddress, isAddress, less, localDeadline, native, prepare, readAmount, rpc, same, standardFeeBps } from './amm.js';

const $ = id => document.getElementById(id);
const el = (tag, content, className) => {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
};
const trimHash = value => value.slice(0, 7) + '…' + value.slice(-5);
const paths = { swap: '/', liquidity: '/liquidity', wrap: '/wrap' };
const sections = {
  swap: ['Swap on KasturiChain', 'Trade NILA and tokens directly from your wallet.', 'Swap tokens'],
  liquidity: ['Manage liquidity', 'Deposit two assets into a trading pair or redeem your pool position.', 'Liquidity position'],
  wrap: ['Wrap native NILA', 'Convert native NILA and WNILA at a one-to-one ratio.', 'Wrap or unwrap'],
};
const modeFromPath = () => Object.keys(paths).find(mode => paths[mode] === location.pathname.replace(/\/$/, '') || paths[mode] === location.pathname) || 'swap';
const readStore = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
const writeStore = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
};
const validSettings = ({ slippage, minutes }) => Number.isInteger(slippage) && slippage >= 1 && slippage <= 9999 && Number.isInteger(minutes) && minutes >= 1 && minutes <= 120;
const state = {
  mode: modeFromPath(), removing: false, unwrapping: false, first: native, second: null, ready: false,
  settings: { slippage: 50, minutes: 10 }, account: null, assets: [], wallet: null,
  networkOk: false, busy: false, action: null, model: null, generation: 0, timer: null, storageKey: null,
};
const savedSettings = readStore('yugala-dex-settings', {});
if (validSettings(savedSettings)) state.settings = savedSettings;
const wallets = new Map();
window.addEventListener('eip6963:announceProvider', ({ detail }) => {
  if (typeof detail?.provider?.request === 'function') wallets.set(detail.info.uuid, detail);
});
window.dispatchEvent(new Event('eip6963:requestProvider'));

function textLink(text, path) {
  const anchor = el('a', text);
  anchor.href = state.amm.config.explorer + path;
  anchor.target = '_blank';
  anchor.rel = 'noopener';
  return anchor;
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
function activity(message, hash) {
  $('transaction').replaceChildren(document.createTextNode(message));
  if (hash) $('transaction').append(textLink(trimHash(hash) + ' ↗', '/tx/' + hash));
  $('transaction').hidden = !message;
}
function tokenSymbol(token) {
  const symbol = el('span', token.custom ? token.symbol[0] : undefined, 'token-symbol');
  if (!token.custom) {
    const img = el('img');
    Object.assign(img, { src: '/nila.jpeg', alt: '', width: 24, height: 24 });
    symbol.append(img);
  }
  return symbol;
}
function tokenButton(which, token, locked) {
  const node = $(which + '-token');
  node.replaceChildren();
  if (token) node.append(tokenSymbol(token));
  node.append(el('strong', token?.symbol ?? 'Select token'));
  if (!locked) node.append(el('span', '⌄', 'chevron'));
  node.disabled = locked || !state.ready;
  node.setAttribute('aria-label', (which === 'first' ? 'First token' : 'Second token') + ' · ' + (token?.symbol ?? 'select token'));
}
function resetAmounts() {
  $('first-amount').value = '';
  $('second-amount').value = '';
  $('lp-amount').value = '';
}
function renderMode() {
  const wrap = state.mode === 'wrap';
  const liquidity = state.mode === 'liquidity';
  const removal = liquidity && state.removing;
  const [title, description, formTitle] = sections[state.mode];
  $('page-title').textContent = title;
  $('page-description').textContent = description;
  $('form-title').textContent = formTitle;
  for (const link of document.querySelectorAll('nav [data-mode]')) {
    if (link.dataset.mode === state.mode) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  $('liquidity-tabs').hidden = !liquidity;
  $('deposit-tab').setAttribute('aria-pressed', String(!removal));
  $('remove-tab').setAttribute('aria-pressed', String(removal));
  $('redemption').hidden = !removal;
  $('flip').hidden = liquidity;
  $('plus').hidden = !liquidity;
  $('flip').setAttribute('aria-label', wrap ? 'Switch wrap direction' : 'Reverse tokens');
  $('first-label').textContent = liquidity ? (removal ? 'First asset' : 'First asset to deposit') : wrap ? 'You convert' : 'You sell';
  $('second-label').textContent = liquidity ? (removal ? 'Second asset' : 'Second asset to deposit') : 'You receive';
  $('first-amount').readOnly = removal;
  $('second-amount').readOnly = !liquidity || removal;
  $('first-amount').hidden = $('second-amount').hidden = removal;
  const [first, second] = currentAssets();
  tokenButton('first', first, wrap);
  tokenButton('second', second, wrap);
}
function currentAssets() {
  if (state.mode !== 'wrap' || !state.amm) return [state.first, state.second];
  return state.unwrapping ? [state.amm.wrapped, native] : [native, state.amm.wrapped];
}
function setMode(mode, navigate = true) {
  if (mode !== state.mode) {
    state.mode = mode;
    if (navigate && location.pathname !== paths[mode]) history.pushState(null, '', paths[mode]);
    resetAmounts();
  }
  renderMode();
  schedule();
}
function setAction(label, handler) {
  state.action = handler;
  $('trade-button').textContent = label;
  $('trade-button').disabled = !handler || state.busy;
}
function pairLabel(first, second) {
  return first.symbol + ' / ' + second.symbol;
}
function modelDetails(model) {
  const { first, second, pool, x, y, quote, output, minimum, isWrap, isSwap, removing, isDeposit } = model;
  if (isWrap) return [['Conversion rate', '1 NILA = 1 WNILA']];
  if (isSwap) {
    if (!quote) return [];
    return [
      ['Minimum received', displayAmount(minimum, second) + ' ' + second.symbol],
      ['Price impact incl. fees', (Number(quote.impactBps) / 100).toFixed(2) + '%'],
      ['Pool fee per hop', (standardFeeBps / 100).toFixed(2) + '%'],
      ['Route', quote.tokens.map(token => token.symbol).join(' → ')],
      ['Quote block', textLink(Number(quote.block).toLocaleString(), '/block/' + Number(quote.block))],
    ];
  }
  const entries = [];
  if (pool) {
    entries.push(['Pool', textLink(pairLabel(first, second) + ' ↗', '/address/' + pool.address)]);
    entries.push(['Reserves', displayAmount(pool.reserveA, first) + ' ' + first.symbol + ' / ' + displayAmount(pool.reserveB, second) + ' ' + second.symbol]);
  }
  if (isDeposit && x && y) entries.push([pool?.totalSupply ? 'Estimated deposit' : 'Initial pool ratio', displayAmount(x, first) + ' ' + first.symbol + ' / ' + displayAmount(y, second) + ' ' + second.symbol]);
  if (removing && output) entries.push(['Estimated withdrawal', displayAmount(output[0], first) + ' ' + first.symbol + ' / ' + displayAmount(output[1], second) + ' ' + second.symbol]);
  return entries;
}
function renderBalances(model = {}) {
  const { first, second, balances, pool, removing } = model;
  for (const [i, which] of ['first', 'second'].entries()) {
    const token = i ? second : first;
    $(which + '-balance').textContent = token && balances?.[i] !== null && balances?.[i] !== undefined ? 'Balance ' + displayAmount(balances[i], token) + ' ' + token.symbol : '';
  }
  $('first-max').hidden = removing || !first || first.address === 'native' || !balances || balances[0] === null || balances[0] <= 0n;
  $('lp-max').hidden = !pool?.lpBalance;
  $('lp-balance').textContent = pool?.lpBalance === null || pool?.lpBalance === undefined ? '' : 'Balance ' + displayAmount(pool.lpBalance, native) + ' LP';
}
function tryAmount(input, token) {
  try { return input ? readAmount(input, token) : null; } catch { return null; }
}

async function evaluate() {
  const [first, second] = currentAssets();
  const { mode, account, removing, unwrapping, settings, amm } = state;
  const isWrap = mode === 'wrap';
  const isSwap = mode === 'swap';
  const isDeposit = mode === 'liquidity' && !removing;
  const poolNeeded = mode === 'liquidity' && first && second;
  const firstInput = $('first-amount').value.trim();
  const secondInput = $('second-amount').value.trim();
  const lpInput = $('lp-amount').value.trim();
  const amount = tryAmount(firstInput, first);
  const desiredY = tryAmount(secondInput, second);
  const shares = tryAmount(lpInput, native);
  const balancesPromise = account ? Promise.all([first, second].map(token => token ? amm.balance(token, account) : null)) : null;
  const isSame = first && second && same(amm.address(first), amm.address(second));
  const [balances, pool, quote] = await Promise.all([
    balancesPromise,
    poolNeeded ? amm.pool(first, second, account) : null,
    isSwap && first && second && amount && !isSame ? amm.quote(first, second, amount) : null,
  ]);
  const model = { first, second, isWrap, isSwap, isDeposit, removing: mode === 'liquidity' && removing, unwrapping, balances, pool, quote, account, amount, shares, settings };
  if (!first || !second) return { ...model, label: 'Select tokens' };
  if (isSame && !isWrap) return { ...model, label: 'Use Wrap NILA', message: 'Native NILA and WNILA are convertible one-to-one.', switchToWrap: true };
  if (isSwap && amount && !quote) return { ...model, label: 'Insufficient liquidity', message: 'No funded route is available for this amount.' };
  if (model.removing && !pool?.totalSupply) return { ...model, label: 'No liquidity to remove', message: 'This pair has no active liquidity.' };
  if (model.removing && pool?.lpBalance === 0n) return { ...model, label: 'No LP position', message: 'This wallet has no liquidity in the selected pair.' };
  const missingAmount = model.removing ? !shares : isDeposit ? !amount || !desiredY : !amount;
  if (missingAmount) return { ...model, label: 'Enter an amount', message: (model.removing ? lpInput : firstInput || (isDeposit && secondInput)) ? 'Check your amount and the token’s decimal precision.' : '' };
  if (isSwap) Object.assign(model, { output: quote.output, minimum: less(quote.output, settings.slippage) });
  if (isWrap) model.output = amount;
  if (isDeposit) {
    const [x, y] = depositAmounts(pool, amount, desiredY);
    Object.assign(model, { x, y, desiredY, minimum: [less(x, settings.slippage), less(y, settings.slippage)] });
    if (!x || !y) return { ...model, label: 'Increase the deposit', message: 'The calculated deposit rounds down to zero.' };
  }
  if (model.removing) {
    if (shares > pool.totalSupply || (account && shares > pool.lpBalance)) return { ...model, label: 'Insufficient LP balance' };
    const output = [shares * pool.reserveA / pool.totalSupply, shares * pool.reserveB / pool.totalSupply];
    Object.assign(model, { output, minimum: output.map(value => less(value, settings.slippage)) });
  }
  if (!isWrap && (Array.isArray(model.minimum) ? model.minimum.some(value => !value) : !model.minimum)) {
    return { ...model, label: 'Amount too small', message: 'This amount does not leave a positive minimum at the current tolerance.' };
  }
  if (!account) return { ...model, label: 'Connect wallet', connect: true };
  if (!model.removing && (balances[0] < (isDeposit ? model.x : amount) || (isDeposit && balances[1] < model.y))) {
    return { ...model, label: 'Insufficient balance' };
  }
  const approvals = [];
  if (model.removing) approvals.push([{ address: pool.address, symbol: 'LP' }, shares]);
  else if (!isWrap && first.address !== 'native') approvals.push([first, isDeposit ? amount : model.amount]);
  if (isDeposit && second.address !== 'native') approvals.push([second, desiredY]);
  if (isDeposit && (balances[0] < amount || balances[1] < desiredY)) {
    return { ...model, label: 'Reduce deposit amounts', message: 'The specified maximum deposit exceeds your balance.' };
  }
  const allowances = await Promise.all(approvals.map(([token]) => amm.allowance(token.address, account)));
  const missing = approvals.findIndex(([, value], i) => allowances[i] < value);
  if (missing !== -1) {
    const [token, value] = approvals[missing];
    if (allowances[missing] !== 0n) {
      return { ...model, label: 'Reset ' + token.symbol + ' approval', executable: true, approval: [token, 0n] };
    }
    return { ...model, label: 'Approve ' + token.symbol, executable: true, approval: [token, value] };
  }
  return { ...model, label: isWrap ? (unwrapping ? 'Review unwrap' : 'Review wrap') : isSwap ? 'Review swap' : model.removing ? 'Review withdrawal' : 'Review deposit', executable: true };
}

async function refresh(generation) {
  if (!state.ready || !state.networkOk) return;
  try {
    const model = await evaluate();
    if (state.generation !== generation) return;
    state.model = model;
    renderBalances(model);
    if (model.isSwap || model.isWrap) $('second-amount').value = model.output === undefined ? '' : displayAmount(model.output, model.second, 9);
    details($('trade-details'), modelDetails(model));
    showMessage(model.message ?? '');
    if (model.switchToWrap) setAction(model.label, () => setMode('wrap'));
    else if (model.executable) setAction(model.label, () => review(model));
    else if (model.connect || (!state.account && !state.walletError)) setAction('Connect wallet', connect);
    else if (state.walletError) setAction('Switch to KasturiChain', connect);
    else setAction(model.label, null);
  } catch (error) {
    if (state.generation !== generation) return;
    state.model = null;
    showMessage(error.message || 'Could not read the selected assets.', true);
    setAction('Try again', () => schedule());
  }
}
function schedule(reset = true) {
  clearTimeout(state.timer);
  if (!state.ready || !state.networkOk) return;
  if (reset) {
    state.model = null;
    if (state.mode !== 'liquidity') $('second-amount').value = '';
    renderBalances();
    details($('trade-details'), []);
    showMessage('');
    setAction('Checking on-chain data…', null);
  }
  const generation = ++state.generation;
  state.timer = setTimeout(() => refresh(generation), reset ? 130 : 0);
}

function findWallet() {
  return state.wallet ?? wallets.values().next().value?.provider ?? window.ethereum?.providers?.[0] ?? window.ethereum;
}
function walletRequest(method, params = []) {
  const provider = findWallet();
  if (!provider) throw Error('Open Yugala Exchange in a wallet browser or install an Ethereum-compatible wallet extension.');
  return provider.request({ method, params });
}
function renderWallet() {
  $('wallet').textContent = state.account ? trimHash(state.account) : state.walletError ? 'Switch network' : 'Connect wallet';
}
async function selectChain() {
  const config = state.amm.config;
  const chainId = '0x' + config.chainId.toString(16);
  try {
    await walletRequest('wallet_switchEthereumChain', [{ chainId }]);
  } catch (error) {
    if (Number(error.code ?? error.data?.originalError?.code) !== 4902) throw error;
    await walletRequest('wallet_addEthereumChain', [{
      chainId, chainName: config.name, nativeCurrency: { name: config.symbol, symbol: config.symbol, decimals: 18 },
      rpcUrls: [config.rpcUrl], blockExplorerUrls: [config.explorer],
    }]);
    await walletRequest('wallet_switchEthereumChain', [{ chainId }]);
  }
}
async function verifyWallet(accounts) {
  if (!accounts?.length || !state.amm) {
    state.account = null;
    state.walletError = false;
    return;
  }
  state.account = null;
  try {
    await assertNetwork(state.amm.config, walletRequest);
    state.account = getAddress(accounts[0]);
    state.walletError = false;
  } catch (error) {
    state.walletError = true;
    throw error;
  }
}
function observeWallet(provider) {
  provider.on?.('accountsChanged', accounts => {
    verifyWallet(accounts).catch(() => {}).finally(() => { renderWallet(); schedule(); });
  });
  provider.on?.('chainChanged', () => {
    walletRequest('eth_accounts').then(verifyWallet).catch(() => {}).finally(() => { renderWallet(); schedule(); });
  });
}
async function connect() {
  if (!state.ready || !state.networkOk || state.busy) return;
  state.busy = true;
  $('wallet').disabled = true;
  try {
    const provider = findWallet();
    const accounts = await walletRequest('eth_requestAccounts');
    if (!state.wallet) {
      state.wallet = provider;
      observeWallet(provider);
    }
    if (Number(await walletRequest('eth_chainId')) !== state.amm.config.chainId) await selectChain();
    await verifyWallet(accounts);
    writeStore(state.storageKey + '-connected', true);
    schedule();
  } catch (error) {
    showMessage(explain(error), true);
  } finally {
    state.busy = false;
    $('wallet').disabled = false;
    renderWallet();
    if (state.account) schedule(false);
    else if (state.walletError) setAction('Switch to KasturiChain', connect);
    else setAction('Connect wallet', connect);
  }
}
function explain(error) {
  if (Number(error.code) === 4001) return 'The request was cancelled in your wallet.';
  return error.shortMessage || error.message || 'Try again after checking your wallet.';
}

function renderTokens() {
  const query = $('token-filter').value.trim().toLowerCase();
  const tokens = [native, state.amm.wrapped, ...state.assets].filter(token =>
    [token.name, token.symbol, token.address].some(value => value.toLowerCase().includes(query)));
  const nodes = tokens.map(token => {
    const button = el('button', undefined, 'token-option');
    button.type = 'button';
    const label = el('span');
    label.append(el('strong', token.symbol), el('small', token.custom ? token.name + ' · ' + trimHash(token.address) : token.name));
    button.append(tokenSymbol(token), label);
    if (token.custom) button.title = token.address;
    button.addEventListener('click', () => selectToken(token));
    return button;
  });
  $('token-list').replaceChildren(...(nodes.length ? nodes : [el('p', 'No matching tokens. Import a contract address on KasturiChain.', 'hint')]));
  $('import-token').hidden = !isAddress(query) || tokens.some(token => same(token.address, query));
}
let selection;
function openTokens(which) {
  if (!state.ready) return;
  selection = which;
  $('token-filter').value = '';
  $('import-status').hidden = true;
  renderTokens();
  $('token-dialog').showModal();
}
function selectToken(token) {
  const other = selection === 'first' ? 'second' : 'first';
  if (same(state[other]?.address, token.address)) state[other] = state[selection];
  state[selection] = token;
  if (state.mode !== 'liquidity') $('second-amount').value = '';
  $('token-dialog').close();
  renderMode();
  schedule();
}
function persistAsset(token) {
  if (!token.custom || state.assets.some(asset => same(asset.address, token.address))) return;
  state.assets.push(token);
  writeStore(state.storageKey + '-assets', state.assets.map(asset => asset.address));
}
async function importToken() {
  $('import-token').disabled = true;
  $('import-status').hidden = false;
  $('import-status').textContent = 'Reading token metadata from KasturiChain…';
  try {
    const token = await state.amm.token($('token-filter').value.trim());
    if (!$('token-dialog').open || !same(token.address, $('token-filter').value.trim())) return;
    $('import-status').replaceChildren(document.createTextNode(token.name + ' (' + token.symbol + ') · Unreviewed token '), textLink(token.address, '/address/' + token.address));
    const confirm = el('button', 'Use this token', 'secondary');
    confirm.type = 'button';
    confirm.addEventListener('click', () => { persistAsset(token); selectToken(token); });
    $('import-status').append(document.createElement('br'), confirm);
  } catch (error) {
    $('import-status').textContent = explain(error);
  } finally {
    $('import-token').disabled = false;
  }
}

function plan(model) {
  const { approval, first, second, amount, quote, minimum, account, settings, x, y, desiredY, shares } = model;
  const expiry = localDeadline(settings.minutes);
  const deadline = value => value + ' min';
  const withSymbol = (value, token) => formatUnits(value, token.decimals) + ' ' + token.symbol;
  const amm = state.amm;
  if (approval) {
    const [token, value] = approval;
    const amountLabel = formatUnits(value, token.decimals ?? 18) + ' ' + token.symbol;
    return {
      title: value ? 'Approve ' + token.symbol : 'Reset ' + token.symbol + ' approval',
      tx: amm.approve(token, value),
      summary: [['Allowance', amountLabel], ['Spender', textLink(trimHash(amm.router), '/address/' + amm.router)]],
      hint: 'This permission applies to the Yugala router. Review the trade again after it confirms.',
      approval,
    };
  }
  if (model.isSwap) return {
    title: 'Review swap',
    tx: amm.swap(first, second, amount, minimum, quote.path, account, expiry),
    summary: [['You sell', withSymbol(amount, first)], ['Minimum received', withSymbol(minimum, second)], ['Route', quote.tokens.map(token => token.symbol).join(' → ')], ['Expires in', deadline(settings.minutes)]],
  };
  if (model.isWrap) return {
    title: model.unwrapping ? 'Review unwrap' : 'Review wrap',
    tx: amm.wrap(amount, model.unwrapping),
    summary: [['You convert', withSymbol(amount, first)], ['You receive', withSymbol(amount, second)]],
  };
  if (model.removing) return {
    title: 'Review withdrawal',
    tx: amm.remove(first, second, shares, minimum[0], minimum[1], account, expiry),
    summary: [['LP tokens', formatUnits(shares, 18)], ['Minimum ' + first.symbol, withSymbol(minimum[0], first)], ['Minimum ' + second.symbol, withSymbol(minimum[1], second)], ['Expires in', deadline(settings.minutes)]],
  };
  return {
    title: 'Review liquidity deposit',
    tx: amm.deposit(first, second, amount, desiredY, minimum[0], minimum[1], account, expiry),
    summary: [
      ['Estimated deposit', withSymbol(x, first) + ' / ' + withSymbol(y, second)],
      ['Maximum deposit', withSymbol(amount, first) + ' / ' + withSymbol(desiredY, second)],
      ['Minimum deposit', withSymbol(minimum[0], first) + ' / ' + withSymbol(minimum[1], second)], ['Expires in', deadline(settings.minutes)],
    ],
    hint: model.pool?.totalSupply ? '' : 'The first deposit sets the pool’s starting price.',
  };
}

let reviewData;
async function ensureAccount(account) {
  await assertNetwork(state.amm.config, walletRequest);
  const accounts = await walletRequest('eth_accounts');
  if (!same(account, accounts?.[0])) throw Error('The active wallet changed. Review the transaction again.');
}
async function review(model) {
  if (!model.executable || state.busy) return;
  state.busy = true;
  setAction('Simulating transaction…', null);
  try {
    await ensureAccount(model.account);
    const draft = plan(model);
    const { fee, maxFee } = await prepare(model.account, draft.tx, state.amm.config);
    reviewData = { ...draft, maxFee, account: model.account };
    $('review-title').textContent = draft.title;
    details($('review-details'), [...draft.summary, ['Estimated network fee', formatUnits(fee, 18) + ' NILA'], ['Maximum network fee', formatUnits(maxFee, 18) + ' NILA']]);
    $('review-hint').textContent = draft.hint ?? '';
    $('review-hint').hidden = !draft.hint;
    $('review-dialog').showModal();
  } catch (error) {
    showMessage(explain(error), true);
  } finally {
    state.busy = false;
    if (state.model === model) setAction(model.label, () => review(model));
  }
}

let confirmingHash;
async function waitForReceipt(hash, draft) {
  if (same(confirmingHash, hash)) return;
  confirmingHash = hash;
  try {
    for (let i = 0; i < 28; i++) {
      if (i) await new Promise(resolve => setTimeout(resolve, 2800));
      const receipt = await rpc('eth_getTransactionReceipt', [hash]).catch(() => null);
      if (!receipt) continue;
      const tx = await rpc('eth_getTransactionByHash', [hash]).catch(() => null);
      if (!tx) continue;
      if (!same(tx.blockHash, receipt.blockHash) || !same(tx.from, draft.account) ||
          !same(tx.to, draft.tx.to) || !same(tx.input, draft.tx.data) || BigInt(tx.value) !== BigInt(draft.tx.value ?? 0)) {
        activity('The confirmed transaction does not match the reviewed request.', hash);
      } else if (receipt.status !== '0x1') activity('Transaction reverted on KasturiChain.', hash);
      else if (draft.approval && await state.amm.allowance(draft.approval[0].address, draft.account) !== BigInt(draft.approval[1])) {
        activity('Transaction confirmed. The token did not set the requested allowance.', hash);
      } else activity('Confirmed on KasturiChain in block ' + Number(receipt.blockNumber).toLocaleString() + '.', hash);
      writeStore(state.storageKey + '-pending', null);
      refreshLedger().catch(() => {});
      return;
    }
    activity('Awaiting confirmation. Check the transaction in Satya.', hash);
  } catch (error) {
    activity('Confirmation check unavailable. Check the transaction in Satya.', hash);
  } finally {
    confirmingHash = null;
    schedule(false);
  }
}
async function broadcast() {
  const draft = reviewData;
  if (!draft || state.busy) return;
  state.busy = true;
  $('submit-wallet').disabled = true;
  try {
    await ensureAccount(draft.account);
    const prepared = await prepare(draft.account, draft.tx, state.amm.config);
    if (prepared.maxFee > draft.maxFee) throw Error('The maximum network fee changed. Review the transaction again.');
    const hash = await walletRequest('eth_sendTransaction', [prepared.transaction]);
    if (!/^0x[\da-f]{64}$/i.test(hash)) throw Error('The wallet returned an invalid transaction hash.');
    const pending = { account: draft.account, tx: draft.tx, ...(draft.approval ? { approval: [draft.approval[0], String(draft.approval[1])] } : {}) };
    writeStore(state.storageKey + '-pending', { hash, draft: pending });
    $('review-dialog').close();
    activity('Transaction submitted to KasturiChain.', hash);
    const clickedLabel = $('trade-button').textContent;
    setAction('Awaiting confirmation…', null);
    await waitForReceipt(hash, pending);
    if ($('trade-button').textContent === 'Awaiting confirmation…') $('trade-button').textContent = clickedLabel;
  } catch (error) {
    $('review-dialog').close();
    showMessage(explain(error), true);
  } finally {
    state.busy = false;
    $('submit-wallet').disabled = false;
    if (state.action) $('trade-button').disabled = false;
  }
}

function renderNetwork(label, live) {
  $('network-state').textContent = label;
  $('network-dot').classList.toggle('live', live);
  $('network-state').parentElement.classList.toggle('live', live);
}
async function refreshLedger() {
  if (!state.ready) return;
  try {
    const [head, count] = await Promise.all([rpc('eth_blockNumber'), state.amm.pairCount()]);
    $('block-height').replaceChildren(textLink(Number(head).toLocaleString(), '/block/' + Number(head)));
    $('pair-count').textContent = count.toLocaleString();
    state.networkOk = true;
    renderNetwork('Connected to KasturiChain', true);
    if (state.lastCount !== count || count > 0n) {
      if (!count) $('pools').replaceChildren(el('p', 'No pairs have been created on this deployment.'));
      else {
        const { pools, unreadable } = await state.amm.recentPools(count);
        const nodes = pools.map(pool => {
          const button = el('button', undefined, 'pool-row');
          button.type = 'button';
          const reserves = displayAmount(pool.reserveA, pool.first) + ' ' + pool.first.symbol + ' / ' + displayAmount(pool.reserveB, pool.second) + ' ' + pool.second.symbol;
          button.append(el('strong', pairLabel(pool.first, pool.second)), el('small', reserves));
          button.addEventListener('click', () => {
            [state.first, state.second] = [pool.first, pool.second];
            for (const asset of [state.first, state.second]) persistAsset(asset);
            resetAmounts();
            setMode('liquidity');
          });
          return button;
        });
        if (unreadable) nodes.push(el('p', unreadable + ' recent pairs have unreadable token metadata.'));
        $('pools').replaceChildren(...nodes);
      }
      state.lastCount = count;
    }
  } catch (error) {
    state.networkOk = false;
    renderNetwork('KasturiChain connection unavailable', false);
    setAction('Retry network connection', () => refreshLedger().then(() => schedule()));
  }
}

async function start() {
  $('wallet').disabled = true;
  try {
    const response = await fetch('/network.json', { cache: 'no-store' });
    if (!response.ok) throw Error('The network configuration is unavailable.');
    state.amm = new Amm(await response.json());
    await state.amm.verify();
    state.storageKey = 'yugala-dex-' + state.amm.config.genesisHash;
    state.ready = true;
    state.networkOk = true;
    $('wallet').disabled = false;
    renderMode();
    $('contract-list').replaceChildren(...Object.entries({ wrapped: 'Wrapped NILA', factory: 'Pair factory', router: 'Trade router' }).map(([key, title]) => {
      const address = state.amm.config.contracts[key].address;
      const row = el('li');
      row.append(textLink(title + ' · ' + trimHash(address) + ' ↗', '/address/' + address));
      return row;
    }));
    schedule();
    await refreshLedger();
    const saved = readStore(state.storageKey + '-assets', []);
    if (Array.isArray(saved)) {
      const matches = await Promise.allSettled(saved.filter(isAddress).slice(0, 50).map(address => state.amm.token(address)));
      for (const match of matches) if (match.status === 'fulfilled') persistAsset(match.value);
    }
    if (readStore(state.storageKey + '-connected', false) && findWallet()) {
      state.wallet = findWallet();
      observeWallet(state.wallet);
      await walletRequest('eth_accounts').then(verifyWallet).catch(() => {});
      renderWallet();
      schedule();
    }
    const pending = readStore(state.storageKey + '-pending', null);
    if (pending && /^0x[\da-f]{64}$/i.test(pending.hash)) waitForReceipt(pending.hash, pending.draft);
    setInterval(async () => {
      if (document.hidden) return;
      await refreshLedger();
      if (!state.busy && !$('review-dialog').open) schedule(false);
    }, 15000);
  } catch (error) {
    renderNetwork('KasturiChain verification unavailable', false);
    showMessage(explain(error), true);
    setAction('Retry network connection', start);
  }
}

for (const link of document.querySelectorAll('[data-mode]')) {
  link.addEventListener('click', event => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setMode(link.dataset.mode);
  });
}
window.addEventListener('popstate', () => setMode(modeFromPath(), false));
for (const id of ['first-amount', 'second-amount', 'lp-amount']) $(id).addEventListener('input', () => schedule());
for (const which of ['first', 'second']) $(which + '-token').addEventListener('click', () => openTokens(which));
$('token-filter').addEventListener('input', () => {
  $('import-status').hidden = true;
  renderTokens();
});
$('import-token').addEventListener('click', importToken);
$('flip').addEventListener('click', () => {
  if (state.mode === 'wrap') state.unwrapping = !state.unwrapping;
  else [state.first, state.second] = [state.second, state.first];
  resetAmounts();
  renderMode();
  schedule();
});
$('first-max').addEventListener('click', () => {
  const { balances, first } = state.model ?? {};
  if (!balances || !first) return;
  $('first-amount').value = formatUnits(balances[0], first.decimals);
  schedule();
});
$('lp-max').addEventListener('click', () => {
  if (!state.model?.pool?.lpBalance) return;
  $('lp-amount').value = formatUnits(state.model.pool.lpBalance, 18);
  schedule();
});
for (const [id, removing] of [['deposit-tab', false], ['remove-tab', true]]) {
  $(id).addEventListener('click', () => {
    if (state.removing === removing) return;
    state.removing = removing;
    resetAmounts();
    renderMode();
    schedule();
  });
}
$('trade').addEventListener('submit', event => {
  event.preventDefault();
  if (!state.busy) state.action?.();
});
$('wallet').addEventListener('click', () => {
  if (!state.account) { connect(); return; }
  $('account-address').replaceChildren(textLink(state.account, '/address/' + state.account));
  $('account-dialog').showModal();
});
$('disconnect').addEventListener('click', () => {
  state.account = null;
  state.walletError = false;
  writeStore(state.storageKey + '-connected', false);
  $('account-dialog').close();
  renderWallet();
  schedule();
});
$('settings').addEventListener('click', () => {
  $('slippage').value = state.settings.slippage / 100;
  $('deadline').value = state.settings.minutes;
  $('settings-dialog').showModal();
});
for (const button of document.querySelectorAll('[data-slippage]')) button.addEventListener('click', () => { $('slippage').value = button.dataset.slippage; });
$('settings-form').addEventListener('submit', event => {
  event.preventDefault();
  const settings = { slippage: Math.round(Number($('slippage').value) * 100), minutes: Number($('deadline').value) };
  if (!validSettings(settings)) return;
  state.settings = settings;
  writeStore('yugala-dex-settings', settings);
  $('settings-dialog').close();
  schedule();
});
$('submit-wallet').addEventListener('click', broadcast);
for (const button of document.querySelectorAll('dialog .close')) button.addEventListener('click', () => button.closest('dialog').close());
renderMode();
start();
