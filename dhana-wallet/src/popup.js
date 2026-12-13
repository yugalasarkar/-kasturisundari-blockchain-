import QRCode from 'qrcode';
import {
  ACCOUNT_RE, DEFAULT_RPC,
  generateWallet, encryptKeystore, decryptKeystore, sealTransaction, hybridSign,
  formatNila,
  prepareEdition, bytesToBase64, base64ToBytes,
} from './crypto.js';
import { SOCIAL_DOMAIN, socialMessage } from './social.js';
import { AUTO_LOCK_MS, MAINNET, assertNetwork, normalizeRpc, prepareTransfer, requestLegacyProof, restoreProfiles } from './wallet-policy.js';
import {
  formatPakshaLabel, formatTithiLabel, formatVrStripText, formatVrTxLabel, liveVrSnapshot,
} from './vr-calendar.js';

const app = document.getElementById('app');

let state = {
  rpcUrl: DEFAULT_RPC,
  keystore: null,
  wallet: null,
  accounts: [],
  activeAddress: '',
  expiresAt: 0,
  customPin: null,
  tab: 'wallet',
  onboardMode: 'create',
  nodeStatus: null,
  account: null,
  nfts: [],
  history: [],
  contacts: [],
  panel: null,
  review: null,
  historyFilter: 'all',
  historySearch: '',
  draft: { recipient: '', amount: '' },
  pending: [],
  connectionError: null,
  connections: {},
  qrSvgText: '',
  qrForAddress: '',
  rta: null,
  vrCalendar: null,
  vrFetchedAtMs: 0,
  legacyPending: null,
  pendingApproval: null,
  approvalProgress: '',
  notice: null,
  busy: false,
};

if (!globalThis.chrome?.runtime?.id) {
  document.documentElement.classList.add('web-mode');
}

const SESSION_KEY = 'dhanaVaultSessionV2';
const TAB_SESSION_KEY = 'activeTabName';
const hasExtLocal = typeof chrome !== 'undefined' && chrome.storage?.local;
const hasExtSession = typeof chrome !== 'undefined' && chrome.storage?.session;

const store = {
  async localGet(keys) {
    if (hasExtLocal) return chrome.storage.local.get(keys);
    const out = {};
    for (const k of keys) {
      try { const v = localStorage.getItem('dhana_' + k); if (v !== null) out[k] = JSON.parse(v); } catch {}
    }
    return out;
  },
  async localSet(obj) {
    if (hasExtLocal) return chrome.storage.local.set(obj);
    for (const [k, v] of Object.entries(obj)) localStorage.setItem('dhana_' + k, JSON.stringify(v));
  },
  async localRemove(keys) {
    if (hasExtLocal) return chrome.storage.local.remove(keys);
    for (const k of keys) localStorage.removeItem('dhana_' + k);
  },
  async sessionGet(keys) {
    if (hasExtSession) return chrome.storage.session.get(keys);
    const out = {};
    for (const k of keys) {
      try { const v = sessionStorage.getItem('dhana_' + k); if (v !== null) out[k] = JSON.parse(v); } catch {}
    }
    return out;
  },
  async sessionSet(obj) {
    if (hasExtSession) return chrome.storage.session.set(obj);
    for (const [k, v] of Object.entries(obj)) sessionStorage.setItem('dhana_' + k, JSON.stringify(v));
  },
  async sessionRemove(keys) {
    if (hasExtSession) return chrome.storage.session.remove(keys);
    for (const k of keys) sessionStorage.removeItem('dhana_' + k);
  },
};

async function sessionSet(obj) { await store.sessionSet(obj); }
async function sessionRemove(keys) { await store.sessionRemove(keys); }

async function loadStorage() {
  const res = await store.localGet(['keystore', 'rpcUrl', 'rpcPin', 'activeAddress', 'accounts', 'contacts', 'pendingTransfers', 'connections']);
  if (res.rpcUrl) {
    try { state.rpcUrl = normalizeRpc(res.rpcUrl); } catch {}
  }
  state.customPin = res.rpcPin;
  state.accounts = restoreProfiles(res);
  const profile = state.accounts.find(account => account.address === res.activeAddress) ?? state.accounts[0];
  state.activeAddress = profile?.address ?? res.activeAddress ?? '';
  state.keystore = profile?.keystore ?? res.keystore ?? null;
  state.pending = Array.isArray(res.pendingTransfers) ? res.pendingTransfers.filter(item =>
    /^[a-f0-9]{64}$/.test(item?.id ?? '') && /^(0|[1-9][0-9]*)$/.test(item.validThrough ?? '')) : [];
  state.connections = res.connections && typeof res.connections === 'object' ? res.connections : {};
  if (Array.isArray(res.contacts)) state.contacts = res.contacts;
  await sessionRemove(['unlockedWallet']);
  const sess = await store.sessionGet([SESSION_KEY, TAB_SESSION_KEY, 'pendingApproval']);
  const approvalId = new URLSearchParams(location.search).get('approve');
  if (approvalId && approvalId === sess.pendingApproval?.requestId) state.pendingApproval = sess.pendingApproval;
  const unlocked = sess[SESSION_KEY];
  if (hasExtSession && unlocked?.wallet?.address === state.activeAddress && unlocked.expiresAt > Date.now() && state.keystore) {
    state.wallet = unlocked.wallet;
    state.expiresAt = unlocked.expiresAt;
    if (['wallet', 'history', 'nfts', 'claim', 'rta', 'settings'].includes(sess[TAB_SESSION_KEY])) {
      state.tab = sess[TAB_SESSION_KEY];
    }
    render();
    await refreshChain();
  } else await sessionRemove([SESSION_KEY]);
  void refreshVrCalendar();
}

async function refreshVrCalendar() {
  try {
    const vr = await apiGet('/v1/vr/now');
    if (vr && vr.vrYear != null) {
      state.vrCalendar = vr;
      state.vrFetchedAtMs = Date.now();
      updateLiveVrClocks();
      if (!document.activeElement || document.activeElement === document.body) {
        if (!state.busy && !state.panel && state.tab === 'wallet') render();
      }
    }
  } catch {}
}

async function apiGet(path) {
  const res = await fetch(`${state.rpcUrl}${path}`, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function lockWallet() {
  state.wallet = null;
  state.expiresAt = 0;
  state.account = null;
  state.history = [];
  state.nfts = [];
  state.review = null;
  state.panel = null;
  state.draft = { recipient: '', amount: '' };
  state.notice = null;
  await sessionRemove([SESSION_KEY, TAB_SESSION_KEY]);
  render();
}

let lastSessionTouch = 0;

function touchSession() {
  if (!state.wallet) return;
  const nextExpiry = Date.now() + AUTO_LOCK_MS;
  state.expiresAt = Math.max(state.expiresAt, nextExpiry);
  if (hasExtSession && Date.now() - lastSessionTouch >= 30_000) {
    lastSessionTouch = Date.now();
    void sessionSet({ [SESSION_KEY]: { wallet: state.wallet, expiresAt: state.expiresAt } }).catch(() => {});
  }
}

function currentWallet() {
  if (!state.wallet || (!state.busy && state.expiresAt <= Date.now())) throw new Error('Unlock the wallet to continue.');
  touchSession();
  return state.wallet;
}

const vaultLock = action => navigator.locks ? navigator.locks.request('dhana-encrypted-vaults', action) : action();
const storedProfiles = async () => restoreProfiles(await store.localGet(['accounts', 'keystore', 'activeAddress']));

async function saveUnlocked(wallet, keystore, label) {
  const { profile, accounts } = await vaultLock(async () => {
    const profiles = await storedProfiles();
    const previous = profiles.find(item => item.address === wallet.address);
    const profile = previous ?? { address: wallet.address, keystore, label: label || `Account ${profiles.length + 1}` };
    const accounts = previous ? profiles : [...profiles, profile];
    await store.localSet({ accounts, keystore: profile.keystore, activeAddress: wallet.address });
    return { profile, accounts };
  });
  state.accounts = accounts;
  state.keystore = profile.keystore;
  state.activeAddress = wallet.address;
  state.wallet = wallet;
  state.expiresAt = Date.now() + AUTO_LOCK_MS;
  if (hasExtSession) await sessionSet({ [SESSION_KEY]: { wallet, expiresAt: state.expiresAt } });
  state.panel = null;
  state.tab = 'wallet';
  if (location.hash === '#migrate') state.tab = 'claim';
  await refreshChain();
}

async function checkIncomingAlerts(addr, entries) {
  if (!entries.length) return false;
  const stored = await store.localGet(['seenIncoming']);
  const seenMap = stored.seenIncoming && typeof stored.seenIncoming === 'object' ? stored.seenIncoming : {};
  const known = seenMap[addr];
  const allIds = entries.map(e => e.id).slice(0, 100);
  if (!Array.isArray(known)) {
    seenMap[addr] = allIds;
    await store.localSet({ seenIncoming: seenMap });
    return false;
  }
  const knownSet = new Set(known);
  const fresh = entries.filter(e =>
    !knownSet.has(e.id) && e.ok && e.sender !== addr &&
    (e.kind === 'send' || e.kind === 'nft-transfer' || e.kind === 'rta-claim' || e.kind === 'legacy-claim')
  );
  seenMap[addr] = [...new Set([...allIds, ...known])].slice(0, 100);
  await store.localSet({ seenIncoming: seenMap });
  if (!fresh.length) return false;
  const latest = fresh[0];
  const msg = latest.kind === 'nft-transfer'
    ? `Incoming Satya NFT #${(latest.tokenId || '').slice(0, 12)}… received!`
    : `Received +${latest.amount ? formatNila(latest.amount) : '0'} NILA!`;
  state.notice = { type: 'ok', text: msg };
  if (globalThis.Notification?.permission === 'granted') {
    try { new Notification('Dhana Wallet · धना', { body: msg, icon: './icons/icon128.png' }); } catch {}
  }
  return true;
}

async function refreshChain({ poll = false } = {}) {
  if (!state.wallet) return;
  const addr = state.wallet.address;
  try {
    const prevHeight = state.nodeStatus?.height;
    const prevBal = state.account?.balance;
    const [st, acc, nftRes, histRes, rtaRes, pendRes, vrRes] = await Promise.all([
      apiGet('/v1/status'),
      apiGet(`/v1/account?address=${encodeURIComponent(addr)}`),
      apiGet('/v1/nfts').catch(() => ({ nfts: [] })),
      apiGet(`/v1/history?address=${encodeURIComponent(addr)}&limit=50`).catch(() => ({ entries: [] })),
      apiGet('/v1/rta').catch(() => ({ rta: null })),
      apiGet('/v1/legacy-pending').catch(() => ({ legacyPending: null })),
      apiGet('/v1/vr/now').catch(() => null),
    ]);
    if (vrRes && vrRes.vrYear != null) {
      state.vrCalendar = vrRes;
      state.vrFetchedAtMs = Date.now();
    }
    if (state.wallet?.address !== addr) return;
    assertNetwork(st, state.rpcUrl, state.customPin);
    state.connectionError = null;
    state.nodeStatus = st;
    state.account = acc;
    state.nfts = (nftRes.nfts || []).filter(([, n]) => n.owner === addr);
    state.history = histRes.entries || [];
    const previousPending = state.pending.length;
    state.pending = state.pending.filter(item => item.sender !== addr || item.network !== st.network ||
      (!state.history.some(tx => tx.id === item.id) && BigInt(item.validThrough) >= BigInt(st.height)));
    if (state.pending.length !== previousPending) await store.localSet({ pendingTransfers: state.pending });
    state.rta = rtaRes.rta;
    state.legacyPending = pendRes.legacyPending;
    const alerted = await checkIncomingAlerts(addr, state.history);
    const activeTag = document.activeElement?.tagName;
    const typing = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';
    if (!poll) return;
    if ((alerted || st.height !== prevHeight || acc.balance !== prevBal) && !typing) {
      render();
    }
  } catch (err) {
    const previous = state.connectionError;
    state.connectionError = err.message;
    if (poll && previous !== state.connectionError && !['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)) render();
  }
}

async function postOperation(operation, opts = {}) {
  const wallet = currentWallet();
  const rpc = state.rpcUrl;
  const status = assertNetwork(opts.status || await apiGet('/v1/status'), rpc, state.customPin);
  if (opts.network && opts.network !== status.network) throw new Error('The network changed since the review.');
  const nonce = opts.nonce !== undefined
    ? String(opts.nonce)
    : (BigInt((await apiGet(`/v1/account?address=${encodeURIComponent(wallet.address)}`)).nonce) + 1n).toString();
  if (currentWallet() !== wallet || state.rpcUrl !== rpc) throw new Error('The account or node changed since the review.');
  const baseHeight = opts.height !== undefined ? BigInt(opts.height) : BigInt(status.height);
  const validThrough = (baseHeight + 2000n).toString();

  const bytes = sealTransaction(wallet, {
    version: '1',
    network: status.network,
    sender: wallet.address,
    nonce,
    validThrough,
    operation,
  });

  const post = await fetch(`${rpc}/v1/transactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: bytes,
    signal: AbortSignal.timeout(12000),
    redirect: 'error',
  });
  const body = await post.json();
  if (!post.ok && post.status !== 202) {
    throw new Error(body?.error || 'Transaction rejected by network');
  }
  if (!/^[a-f0-9]{64}$/.test(body.id ?? '')) throw new Error('The node did not return a valid transaction ID.');
  if (operation.kind === 'send') {
    const pending = { id: body.id, network: status.network, sender: wallet.address, to: operation.to, amount: operation.amount, validThrough };
    state.pending = [pending, ...state.pending.filter(item => item.id !== pending.id)].slice(0, 100);
    await store.localSet({ pendingTransfers: state.pending });
  }
  return body.id;
}

async function waitReceipt(txId, opts = {}) {
  const maxAttempts = opts.maxAttempts ?? 150;
  for (let i = 0; i < maxAttempts; i++) {
    const r = await apiGet(`/v1/receipts/${txId}`).catch(() => null);
    if (r?.status === 'finalized') {
      if (!r.ok) throw new Error(`Transaction failed: ${r.code || 'REJECTED'}`);
      if (!opts.skipRefresh) await refreshChain();
      return r;
    }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  throw new Error('Timed out waiting for finalized receipt ' + txId);
}

async function broadcastOperation(operation, opts = {}) {
  const id = await postOperation(operation, opts);
  return await waitReceipt(id, opts);
}

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== null && v !== undefined) el.setAttribute(k, v);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || typeof child === 'boolean') continue;
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

function setNotice(type, text) {
  state.notice = { type, text };
  render();
}

function downloadJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function activeProfile() {
  return state.accounts.find(profile => profile.address === state.activeAddress);
}

function shortAddress(address) {
  return address ? address.slice(0, 10) + '…' + address.slice(-6) : '';
}

function action(label, onClick, extra = {}) {
  return h('button', { type: 'button', className: 'btn btn-sec', onClick, ...extra }, label);
}

function getLiveVr() {
  return liveVrSnapshot(state.vrCalendar, state.vrFetchedAtMs);
}

function updateLiveVrClocks() {
  const live = getLiveVr();
  for (const el of document.querySelectorAll('[data-vr-field]')) {
    const key = el.getAttribute('data-vr-field');
    if (key === 'strip') el.textContent = formatVrStripText(live);
    else if (key === 'mt') el.textContent = live.vrMt + ' VR-MT';
    else if (key === 'ghati') el.textContent = live.ghati || '—';
  }
}

function renderVrStrip() {
  const live = getLiveVr();
  const canOpenPanel = Boolean(state.wallet && !state.pendingApproval);
  const cls = 'vr-strip' + (canOpenPanel ? ' clickable' : '');
  const attrs = { className: cls };
  if (canOpenPanel) {
    attrs.type = 'button';
    attrs.onClick = () => { state.panel = 'vr'; render(); };
    return h('button', attrs,
      h('span', { className: 'vr-badge' }, 'VR'),
      h('span', { className: 'vr-strip-text', 'data-vr-field': 'strip' }, formatVrStripText(live)),
      h('span', { className: 'vr-strip-more' }, 'Pañcāṅga →')
    );
  }
  return h('div', attrs,
    h('span', { className: 'vr-badge' }, 'VR'),
    h('span', { className: 'vr-strip-text', 'data-vr-field': 'strip' }, formatVrStripText(live))
  );
}

function renderVrOverviewCard() {
  const live = getLiveVr();
  const paksha = formatPakshaLabel(live.paksha);
  const tithiText = live.tithi != null ? `${paksha} ${formatTithiLabel(live.tithi, live.paksha)}` : 'Syncing node…';
  return h('section', { className: 'card vr-card' },
    h('div', { className: 'section-head' },
      h('div', {},
        h('p', { className: 'eyebrow' }, 'Viśākhā Sakhī Saṁvat · Radhe Radhe'),
        h('h2', {}, `VR ${live.vrYear}${live.vrDay ? ` · Day ${live.vrDay}` : ''}`)
      ),
      action('Full Pañcāṅga', () => { state.panel = 'vr'; render(); }, { className: 'btn btn-quiet' })
    ),
    h('div', { className: 'vr-grid' },
      h('div', { className: 'vr-cell' }, h('span', {}, 'Chandra Māsa'), h('strong', {}, live.chandraMasa || '—')),
      h('div', { className: 'vr-cell' }, h('span', {}, 'Tithi'), h('strong', {}, tithiText)),
      h('div', { className: 'vr-cell' }, h('span', {}, 'Nakṣatra'), h('strong', {}, live.nakshatra ? `${live.nakshatra}${live.pada ? ` (P${live.pada})` : ''}` : '—')),
      h('div', { className: 'vr-cell' }, h('span', {}, 'Vāra · Ṛtu'), h('strong', {}, live.vara ? `${live.vara}${live.ritu ? ` · ${live.ritu}` : ''}` : '—')),
      h('div', { className: 'vr-cell' }, h('span', {}, 'Ghaṭī'), h('strong', { className: 'mono', 'data-vr-field': 'ghati' }, live.ghati || '—')),
      h('div', { className: 'vr-cell' }, h('span', {}, 'Mathurā Time'), h('strong', { className: 'mono', 'data-vr-field': 'mt' }, live.vrMt + ' VR-MT'))
    )
  );
}

function renderVrPanel() {
  const live = getLiveVr();
  const paksha = formatPakshaLabel(live.paksha);
  const rows = [
    ['Samvat Year', `VR ${live.vrYear}${live.vrDay ? ` (Day ${live.vrDay})` : ''}`],
    ['Mathurā Time', live.vrMt + ' VR-MT', 'mt'],
    ['Ghaṭī : Pala : Vipala', live.ghati || '—', 'ghati'],
    ['Chandra Māsa', live.chandraMasa || '—'],
    ['Saura Māsa', live.solarMasa || '—'],
    ['Pakṣa & Tithi', live.tithi != null ? `${paksha} · ${formatTithiLabel(live.tithi, live.paksha)}` : '—'],
    ['Nakṣatra & Pāda', live.nakshatra ? `${live.nakshatra} · Pāda ${live.pada ?? '—'}` : '—'],
    ['Vāra (Weekday)', live.vara || '—'],
    ['Ṛtu (Season)', live.ritu || '—'],
    ['Reference Site', live.site || 'Mathurā'],
    ['Terrestrial Time (TT)', live.ttDay ? `JD ${live.ttDay} · ${live.ttNs} ns` : '—'],
    ['Ephemeris Proof SHA-256', live.proofSha256 || '—'],
  ];
  return h('section', { className: 'card overlay-card' },
    h('div', { className: 'section-head' },
      h('div', {},
        h('p', { className: 'eyebrow' }, 'Viśākhā Sakhī Saṁvat · Kāla'),
        h('h2', {}, 'Sacred Vedic Calendar & Pañcāṅga')
      ),
      action('Close', () => { state.panel = null; render(); }, { className: 'btn btn-quiet' })
    ),
    h('dl', { className: 'review-list' }, ...rows.map(([label, value, field]) => {
      const ddAttrs = field === 'proofSha256' || label.includes('SHA') || label.includes('TT')
        ? { className: 'mono' }
        : field ? { className: 'mono', 'data-vr-field': field } : {};
      return h('div', { className: 'review-row' }, h('dt', {}, label), h('dd', ddAttrs, value));
    })),
    h('div', { className: 'row' },
      action('Refresh telemetry', async () => { await refreshVrCalendar(); render(); }, { className: 'btn btn-sec' }),
      h('a', { className: 'btn', href: 'https://vr.yugala.org/', target: '_blank', rel: 'noopener noreferrer' }, 'Open vr.yugala.org')
    )
  );
}

function renderHeader() {
  const online = state.nodeStatus && !state.connectionError;
  return h('header', { className: 'topbar' },
    h('div', { className: 'brand' }, h('img', { src: './icons/icon48.png', alt: '' }),
      h('div', {}, h('strong', {}, 'Dhana'), h('span', {}, 'Wallet'))),
    h('div', { className: 'header-controls' },
      h('span', { className: 'network-pill' + (online ? ' online' : '') },
        h('i', { 'aria-hidden': 'true' }), state.rpcUrl === DEFAULT_RPC ? 'KasturiChain' : 'Custom network'),
      state.wallet && action('Lock', lockWallet, { className: 'btn btn-quiet' })
    )
  );
}

function renderOnboarding({ add = false } = {}) {
  const locked = !add && state.keystore;
  const mode = locked ? 'unlock' : state.onboardMode;
  const form = h('form', { className: 'auth-form' });
  const label = add || mode !== 'unlock' ? h('input', { name: 'account-label', maxlength: '40', placeholder: 'e.g. Personal vault' }) : null;
  const pass = h('input', { type: 'password', name: 'passphrase', autocomplete: mode === 'create' ? 'new-password' : 'current-password',
    required: 'true', placeholder: mode === 'create' ? '16 characters or more' : 'Vault passphrase' });
  const repeat = mode === 'create' && h('input', { type: 'password', name: 'confirm', autocomplete: 'new-password', required: 'true', placeholder: 'Repeat passphrase' });
  const file = mode === 'import' && h('input', { type: 'file', name: 'keystore', accept: '.json,application/json', required: 'true' });
  form.append(
    ...[label && h('label', {}, 'Account name', label), file && h('label', {}, 'Encrypted keystore', file),
      h('label', {}, 'Passphrase', pass), repeat && h('label', {}, 'Confirm passphrase', repeat)].filter(Boolean),
    h('button', { className: 'btn', type: 'submit', disabled: state.busy ? 'true' : null },
      state.busy ? 'Opening vault…' : mode === 'unlock' ? 'Unlock wallet' : mode === 'import' ? 'Import wallet' : 'Create wallet')
  );
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (state.busy) return;
    const password = pass.value;
    const name = label?.value.trim();
    const selected = file && file.files?.[0];
    if (mode === 'create' && password.length < 16) return setNotice('err', 'Use at least 16 characters for a new vault.');
    if (repeat && repeat.value !== password) return setNotice('err', 'Passphrases do not match.');
    if (mode === 'import' && (!selected || selected.size > 20_000)) return setNotice('err', 'Choose a valid encrypted key.json file.');
    pass.value = '';
    if (repeat) repeat.value = '';
    state.busy = true;
    render();
    try {
      const keystore = mode === 'import' ? JSON.parse(await selected.text()) : state.keystore;
      const wallet = mode === 'create' ? generateWallet() : await decryptKeystore(keystore, password);
      const encrypted = mode === 'create' ? await encryptKeystore(wallet, password) : keystore;
      await saveUnlocked(wallet, encrypted, name);
      state.notice = mode === 'create' ? { type: 'ok', text: 'Vault created. Download your encrypted backup in Settings.' } : null;
    } catch {
      state.notice = { type: 'err', text: 'Could not open this vault. Check the passphrase and keystore file.' };
    } finally { state.busy = false; render(); }
  });
  const card = h('section', { className: 'card auth-panel' },
    h('div', { className: 'auth-heading' },
      h('h1', {}, add ? 'Add an account' : locked ? 'Unlock Dhana' : 'Your Mantra wallet'),
      h('p', {}, add ? 'Keep separate vaults for payments, collecting, and publishing.' : locked ?
        activeProfile()?.label || 'Open your encrypted vault.' : 'Create a local encrypted vault for NILA and Satya collectibles.')),
    !locked && h('div', { className: 'segments' },
      ...[['create','Create vault'],['import','Import backup']].map(([id, name]) =>
        action(name, () => { state.onboardMode = id; state.notice = null; render(); },
          { className: 'segment' + (mode === id ? ' selected' : ''), 'aria-pressed': String(mode === id) }))),
    form,
    add && action('Cancel', () => { state.panel = null; render(); }, { className: 'btn btn-quiet' }),
    locked && state.accounts.length > 1 && action('Switch account', () => { state.panel = 'accounts'; render(); }, { className: 'btn btn-quiet' })
  );
  return h('div', { className: 'auth-shell' },
    h('div', { className: 'auth-art' }, h('img', { src: './icons/icon128.png', alt: '' }),
      h('div', {}, h('span', {}, 'Dhana Wallet'), h('small', {}, 'Ed25519 + ML-DSA-65'))), card);
}

function renderAccounts() {
  const rows = state.accounts.map(profile => h('li', { className: 'account-row' },
    h('div', { className: 'account-mark', 'aria-hidden': 'true' }, profile.label.slice(0, 1).toUpperCase()),
    h('div', { className: 'account-name' }, h('strong', {}, profile.label), h('span', { className: 'mono' }, shortAddress(profile.address))),
    h('button', { type: 'button', className: 'btn btn-sec btn-sm', disabled: profile.address === state.activeAddress ? 'true' : null, onClick: async () => {
      await lockWallet();
      state.activeAddress = profile.address;
      state.keystore = profile.keystore;
      await vaultLock(() => store.localSet({ activeAddress: profile.address, keystore: profile.keystore }));
      render();
    } }, profile.address === state.activeAddress ? 'Current' : 'Switch')));
  return h('section', { className: 'card' },
    h('div', { className: 'section-head' }, h('h2', {}, 'Accounts'),
      action('Done', () => { state.panel = null; render(); }, { className: 'btn btn-quiet' })),
    h('ul', { className: 'account-list' }, ...rows),
    action('Add account', () => { state.panel = 'add'; state.onboardMode = 'create'; render(); })
  );
}

function changeTab(tab) {
  state.tab = tab;
  state.panel = null;
  state.review = null;
  state.notice = null;
  void sessionSet({ [TAB_SESSION_KEY]: tab });
  render();
}

function makeContactPicker(targetInput) {
  if (!state.contacts.length) return null;
  const sel = h('select', {
    onChange: e => {
      if (e.target.value) targetInput.value = e.target.value;
    },
  });
  sel.append(h('option', { value: '' }, 'Quick-pick saved contact…'));
  for (const c of state.contacts) {
    sel.append(h('option', { value: c.address }, `${c.name} (${c.address.slice(0, 12)}…)`));
  }
  return sel;
}

function makeQrBox(address) {
  const box = h('div', { className: 'qr-box' });
  if (state.qrForAddress === address && state.qrSvgText) {
    const doc = new DOMParser().parseFromString(state.qrSvgText, 'image/svg+xml');
    if (doc.documentElement?.tagName.toLowerCase() === 'svg') {
      box.append(doc.documentElement);
    }
  } else {
    QRCode.toString(address, { type: 'svg', margin: 1, width: 148, color: { dark: '#0f1626', light: '#fffdf8' } })
      .then(svg => {
        state.qrForAddress = address;
        state.qrSvgText = svg;
        render();
      })
      .catch(() => {});
    box.append(h('span', { className: 'muted' }, 'Generating QR…'));
  }
  box.append(h('span', { className: 'mono', style: 'color:#0f1626;font-size:10px;' }, `${address.slice(0, 16)}…${address.slice(-8)}`));
  return box;
}

function renderContactsCard() {
  const nameInput = h('input', { placeholder: 'Contact label (e.g. Library Treasury)' });
  const addrInput = h('input', { className: 'ltr', placeholder: 'निल१...' });
  const card = h('div', { className: 'card' },
    h('strong', {}, `Address Book (${state.contacts.length})`),
    h('div', { className: 'row' }, nameInput, addrInput),
    h('button', {
      className: 'btn btn-sec btn-sm',
      onClick: async () => {
        const name = nameInput.value.trim();
        const address = addrInput.value.trim();
        if (!name || name.length > 48) return setNotice('err', 'Enter a short contact name (1-48 chars).');
        if (!ACCOUNT_RE.test(address)) return setNotice('err', 'Contact address must be a valid निल१... account.');
        const next = [
          ...state.contacts.filter(c => c.address !== address),
          { name, address },
        ];
        state.contacts = next;
        await store.localSet({ contacts: next });
        setNotice('ok', `Saved contact "${name}".`);
      },
    }, 'Save Contact')
  );
  if (state.contacts.length) {
    const list = h('div', { className: 'list' });
    for (const c of state.contacts) {
      list.append(h('div', { className: 'item' },
        h('div', { className: 'row', style: 'justify-content:space-between;' },
          h('strong', {}, c.name),
          h('div', { className: 'row', style: 'flex:0;gap:4px;' },
            h('button', {
              className: 'btn btn-sec btn-sm',
              onClick: () => { state.draft.recipient = c.address; state.panel = 'send'; render(); },
            }, 'Use'),
            h('button', {
              className: 'btn btn-sec btn-sm', 'aria-label': 'Remove ' + c.name,
              onClick: async () => {
                state.contacts = state.contacts.filter(x => x.address !== c.address);
                await store.localSet({ contacts: state.contacts });
                render();
              },
            }, '×')
          )
        ),
        h('div', { className: 'muted mono' }, c.address)
      ));
    }
    card.append(list);
  }
  return card;
}

function renderWalletTab() {
  const address = state.wallet.address;
  const balance = state.account?.balance;
  const exact = balance == null ? '—' : formatNila(balance);
  const [whole, fraction = ''] = exact.split('.');
  const visibleFraction = fraction.slice(0, 6).replace(/0+$/, '');
  const visibleBalance = fraction.length <= 6 ? exact : whole === '0' && !visibleFraction ? '< 0.000001' :
    '≈ ' + whole + (visibleFraction ? '.' + visibleFraction : '');
  const account = activeProfile();
  const hero = h('section', { className: 'balance-card' },
    h('div', { className: 'balance-top' },
      h('div', {}, h('p', { className: 'eyebrow' }, state.connectionError ? 'Last verified balance' : 'Available balance'),
        h('h1', { className: 'balance-val', 'aria-label': exact + ' NILA', title: exact + ' NILA' },
          visibleBalance, h('span', {}, ' NILA'))),
      h('div', { className: 'asset-orbit', 'aria-hidden': 'true' }, h('span', {}, 'N'))
    ),
    h('div', { className: 'identity-row' },
      action(account?.label ?? 'Personal account', () => { state.panel = 'accounts'; render(); }, { className: 'account-button' }),
      action(shortAddress(address), async () => {
        await navigator.clipboard.writeText(address);
        setNotice('ok', 'Address copied.');
      }, { className: 'address-button mono', title: address, 'aria-label': 'Copy full wallet address' })
    ),
    h('div', { className: 'quick-actions' },
      action('Send', () => { state.panel = 'send'; render(); }, { className: 'btn' }),
      action('Receive', () => { state.panel = 'receive'; render(); }),
      action('Contacts', () => { state.panel = 'contacts'; render(); })
    )
  );

  const pending = state.pending.filter(item => item.sender === address && item.network === state.nodeStatus?.network);
  const activity = h('section', { className: 'card activity-card' },
    h('div', { className: 'section-head' }, h('h2', {}, 'Recent activity'),
      action('View all', () => changeTab('history'), { className: 'btn btn-quiet' })),
    pending.length || state.history.length ? renderActivity([...pending.map(item => ({ ...item, kind: 'send', pending: true })), ...state.history].slice(0, 4)) :
      h('p', { className: 'empty muted' }, 'Your incoming and outgoing transactions will appear here.')
  );
  const summary = h('div', { className: 'wallet-summary' },
    h('section', { className: 'card summary-card' },
      h('span', { className: 'eyebrow' }, 'Collectibles'), h('strong', {}, String(state.nfts.length)),
      action('Open collection', () => changeTab('nfts'), { className: 'btn btn-quiet' })),
    h('section', { className: 'card summary-card' },
      h('span', { className: 'eyebrow' }, 'Network'), h('strong', {}, state.nodeStatus ? 'Block ' + state.nodeStatus.height : 'Awaiting node'),
      action('Refresh balance', async () => { await refreshChain(); render(); }, { className: 'btn btn-quiet' })));
  return [h('div', { className: 'wallet-grid' }, hero, summary, renderVrOverviewCard(), activity)];
}

function renderTransfer() {
  const sender = currentWallet().address;
  const to = h('input', { className: 'ltr', value: state.draft.recipient, placeholder: 'निल१…', required: 'true',
    autocomplete: 'off', onInput: event => { state.draft.recipient = event.target.value; } });
  const amount = h('input', { className: 'ltr', value: state.draft.amount, placeholder: '0.00', inputmode: 'decimal',
    required: 'true', autocomplete: 'off', onInput: event => { state.draft.amount = event.target.value; } });
  const form = h('form', { className: 'card overlay-card' },
    h('div', { className: 'section-head' }, h('h2', {}, 'Send NILA'),
      action('Close', () => { state.panel = null; render(); }, { className: 'btn btn-quiet' })),
    h('label', {}, 'Recipient', to), makeContactPicker(to),
    h('label', {}, 'Amount in NILA', amount),
    action('Use maximum', () => {
      if (!state.account) return;
      amount.value = formatNila(state.account.balance).replaceAll(',', '');
      state.draft.amount = amount.value;
    }, { className: 'btn btn-quiet' }),
    h('p', { className: 'muted' }, 'Available ' + (state.account ? formatNila(state.account.balance) + ' NILA' : 'after connecting')),
    h('button', { className: 'btn', type: 'submit', disabled: state.busy ? 'true' : null }, 'Review transfer'));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (state.busy) return;
    state.draft = { recipient: to.value, amount: amount.value };
    try {
      state.busy = true;
      const [st, account] = await Promise.all([apiGet('/v1/status'), apiGet('/v1/account?address=' + encodeURIComponent(sender))]);
      assertNetwork(st, state.rpcUrl, state.customPin);
      if (currentWallet().address !== sender || account.address !== sender) throw new Error('The sending account changed.');
      const operation = prepareTransfer({ ...state.draft, sender, balance: account.balance });
      state.review = { operation, sender, network: st.network, height: st.height, balance: account.balance };
      state.panel = 'review';
      state.notice = null;
    } catch (error) { state.notice = { type: 'err', text: error.message }; }
    finally { state.busy = false; render(); }
  });
  return form;
}

function renderReview() {
  const { operation, sender, network, height, balance } = state.review;
  const contact = state.contacts.find(item => item.address === operation.to);
  const line = (label, value, mono = false) => h('div', { className: 'review-row' }, h('dt', {}, label), h('dd', { className: mono ? 'mono' : '' }, value));
  return h('section', { className: 'card overlay-card' },
    h('h2', {}, 'Review transfer'),
    h('div', { className: 'review-amount' }, formatNila(operation.amount), h('span', {}, ' NILA')),
    h('dl', { className: 'review-list' },
      line('Recipient', contact ? contact.name + ' · ' + operation.to : operation.to, true),
      line('From', sender, true), line('Network', network === MAINNET ? 'KasturiChain Mantra' : network, network !== MAINNET),
      line('Expected balance after transfer', formatNila(BigInt(balance) - BigInt(operation.amount)) + ' NILA'),
      line('Balance checked at block', height)),
    h('div', { className: 'row' },
      action('Edit', () => { state.panel = 'send'; state.review = null; render(); }, { disabled: state.busy ? 'true' : null }),
      h('button', { type: 'button', className: 'btn', disabled: state.busy ? 'true' : null, onClick: async () => {
        state.busy = true;
        render();
        try {
          const account = await apiGet('/v1/account?address=' + encodeURIComponent(sender));
          if (currentWallet().address !== sender || account.address !== sender || BigInt(account.balance) < BigInt(operation.amount)) {
            throw new Error('The account or available balance changed. Review the transfer again.');
          }
          const id = await postOperation(operation, { network });
          state.panel = null;
          state.draft = { recipient: '', amount: '' };
          changeTab('history');
          state.notice = { type: 'ok', text: 'Transfer submitted. Checking finality…' };
          render();
          const receipt = await waitReceipt(id);
          setNotice('ok', 'Transfer finalized at block ' + receipt.height + '.');
        } catch (error) { setNotice('err', error.message); }
        finally { state.busy = false; render(); }
      } }, state.busy ? 'Submitting…' : 'Sign and send'))
  );
}

function renderReceive() {
  return h('section', { className: 'card overlay-card receive-card' },
    h('div', { className: 'section-head' }, h('h2', {}, 'Receive NILA'),
      action('Close', () => { state.panel = null; render(); }, { className: 'btn btn-quiet' })),
    makeQrBox(state.wallet.address),
    h('p', { className: 'mono', dir: 'ltr' }, state.wallet.address),
    action('Copy address', async () => {
      await navigator.clipboard.writeText(state.wallet.address);
      setNotice('ok', 'Address copied.');
    }));
}

function renderNftsTab() {
  const card = h('div', { className: 'card' },
    h('strong', {}, `Owned Satya NFTs (${state.nfts.length})`)
  );
  if (!state.nfts.length) {
    card.append(h('p', { className: 'muted' }, 'No Satya NFTs in this wallet yet. If your NFTs are on a legacy EVM wallet, migrate them in the "Claim 0x" tab.'));
    return [card];
  }
  const list = h('div', { className: 'list' });
  for (const [tokenId, nft] of state.nfts) {
    const toInput = h('input', { className: 'ltr', placeholder: 'निल१... recipient address' });
    const item = h('div', { className: 'item' },
      h('div', { className: 'mono' }, `NFT #${tokenId.slice(0, 18)}…`),
      h('div', { className: 'muted mono' }, `Record: ${nft.recordId.slice(0, 18)}…`),
      makeContactPicker(toInput),
      h('div', { className: 'row' },
        toInput,
        h('button', {
          className: 'btn btn-sm',
          style: 'flex:0; white-space:nowrap;',
          onClick: async () => {
            const to = toInput.value.trim();
            if (!ACCOUNT_RE.test(to)) return setNotice('err', 'Enter a valid निल१... address.');
            if (!confirm('Transfer collectible ' + tokenId + ' to ' + to + '?')) return;
            state.busy = true; render();
            try {
              const r = await broadcastOperation({ kind: 'nft-transfer', tokenId, to });
              setNotice('ok', `NFT transferred at block #${r.height}!`);
            } catch (e) {
              setNotice('err', e.message);
            } finally { state.busy = false; render(); }
          },
        }, 'Transfer')
      )
    );
    list.append(item);
  }
  card.append(list);
  return [card];
}

function renderClaimTab() {
  const pending = state.legacyPending;
  const isExtension = Boolean(globalThis.chrome?.runtime?.id);
  const proof = state.review?.kind === 'legacy' ? state.review : null;
  const card = h('section', { className: 'card' },
    h('h2', {}, 'Legacy migration'),
    h('p', { className: 'muted' }, 'Sign the claim in your existing Ethereum wallet, then approve it in Dhana.'),
    h('div', { className: 'review-row' }, h('span', {}, 'Receiving Mantra account'), h('strong', { className: 'mono' }, state.wallet.address)),
    pending && h('p', { className: 'muted' }, `Snapshot block ${pending.checkpointHeight} · Claim cutoff ${pending.claimCutoffHeight}`));
  if (!pending) {
    card.append(h('p', { className: 'empty' }, 'The node has not returned migration data.'));
  } else if (!pending.entries?.length) {
    card.append(h('p', { className: 'empty' }, 'No unclaimed entries are available from this checkpoint.'));
  } else if (proof) {
    card.append(h('div', { className: 'item' },
      h('strong', {}, formatNila(proof.rights.wei) + ' NILA'),
      h('span', { className: 'mono' }, proof.legacyAddress),
      h('span', { className: 'muted' }, `${proof.rights.nfts?.length || 0} collectibles · Mining bond ${formatNila(proof.rights.miningBondWei)} NILA · Validator bond ${formatNila(proof.rights.validatorBondWei)} NILA`)),
      h('button', { type: 'button', className: 'btn', disabled: state.busy ? 'true' : null, onClick: async () => {
        state.busy = true; render();
        try {
          const [status, fresh] = await Promise.all([apiGet('/v1/status'), apiGet('/v1/legacy-pending')]);
          assertNetwork(status, state.rpcUrl, state.customPin);
          const next = fresh.legacyPending;
          if (currentWallet().address !== proof.destination || next?.checkpointHash !== proof.checkpoint ||
              next.allocationRoot !== proof.allocation || BigInt(status.height) >= BigInt(next.claimCutoffHeight) ||
              !next.entries.some(([address]) => address.toLowerCase() === proof.legacyAddress)) {
            throw new Error('The claim has changed. Start a fresh review.');
          }
          const receipt = await broadcastOperation({ kind: 'legacy-claim', legacyAddress: proof.legacyAddress,
            legacySignature: proof.legacySignature }, { network: MAINNET });
          state.review = null;
          setNotice('ok', 'Migration claim finalized at block ' + receipt.height + '.');
        } catch (error) { setNotice('err', error.message); }
        finally { state.busy = false; render(); }
      } }, 'Approve claim in Dhana'));
  } else if (isExtension) {
    card.append(h('a', { className: 'btn', href: 'https://satya.yugala.org/dhana-web/#migrate', target: '_blank', rel: 'noopener noreferrer' }, 'Open wallet migration'));
  } else {
    card.append(h('button', { type: 'button', className: 'btn', disabled: state.busy ? 'true' : null, onClick: async () => {
      state.busy = true; render();
      try {
        const destination = currentWallet().address;
        const status = assertNetwork(await apiGet('/v1/status'), state.rpcUrl, state.customPin);
        const result = await requestLegacyProof(window.ethereum, pending, status, destination);
        if (currentWallet().address !== destination) throw new Error('The receiving account changed.');
        state.review = { ...result, kind: 'legacy', destination, allocation: pending.allocationRoot };
      } catch (error) { setNotice('err', error.message); }
      finally { state.busy = false; render(); }
    } }, 'Sign in your Ethereum wallet'));
  }
  return [card];
}

function renderRtaTab() {
  const rta = state.rta;
  const live = getLiveVr();
  const rtaCard = h('div', { className: 'card' },
    h('strong', {}, 'Native Proof of Ṛta Mining'),
    h('div', { className: 'item' },
      `Cosmic Time: VR ${live.vrYear}${live.ritu ? ` · ${live.ritu} Ṛtu` : ''}${live.solarMasa ? ` (${live.solarMasa} Saura)` : ''}`),
    rta ? h('div', { className: 'list' },
      h('div', { className: 'item' }, `Current Epoch: #${rta.anchor.epoch}`),
      h('div', { className: 'item' }, `Successful Epochs: ${rta.successfulEpochs} · Paid: ${formatNila(rta.minedPaid)} NILA`),
      h('div', { className: 'item' }, `Required Mining Bond: ${formatNila(rta.bondWei)} NILA`),
      h('div', { className: 'row' },
        h('button', {
          className: 'btn btn-sm',
          onClick: async () => {
            state.busy = true; render();
            try {
              const r = await broadcastOperation({ kind: 'rta-bond' });
              setNotice('ok', `Mining bond locked at block #${r.height}!`);
            } catch (e) { setNotice('err', e.message); }
            finally { state.busy = false; render(); }
          },
        }, 'Bond for Mining'),
        h('button', {
          className: 'btn btn-sec btn-sm',
          onClick: async () => {
            state.busy = true; render();
            try {
              const r = await broadcastOperation({ kind: 'rta-unbond' });
              setNotice('ok', `Mining bond unbonded at block #${r.height}!`);
            } catch (e) { setNotice('err', e.message); }
            finally { state.busy = false; render(); }
          },
        }, 'Unbond')
      )
    ) : h('p', { className: 'muted' }, 'Loading Proof of Ṛta state…')
  );

  return [rtaCard];
}

function renderSettings() {
  const rpc = h('input', { className: 'ltr', value: state.rpcUrl, autocomplete: 'off' });
  const fingerprint = h('input', { className: 'ltr', value: state.customPin ?? '', placeholder: '64 hexadecimal characters', autocomplete: 'off' });
  const profile = activeProfile();
  const name = h('input', { value: profile?.label ?? '', maxlength: '40' });
  const account = h('section', { className: 'card' },
    h('h2', {}, 'Vault and accounts'),
    h('label', {}, 'Account name', name),
    h('div', { className: 'row' },
      action('Save name', async () => {
        const label = name.value.trim();
        if (!label) return setNotice('err', 'Enter an account name.');
        const address = state.activeAddress;
        state.accounts = await vaultLock(async () => {
          const accounts = (await storedProfiles()).map(item => item.address === address ? { ...item, label } : item);
          await store.localSet({ accounts });
          return accounts;
        });
        setNotice('ok', 'Account renamed.');
      }),
      action('Manage accounts', () => { state.panel = 'accounts'; render(); })),
    action('Download encrypted backup', () => downloadJson(`dhana-${state.wallet.address.slice(4, 12)}.key.json`, state.keystore)),
    h('p', { className: 'muted' }, 'The vault stays unlocked for 24 hours of inactivity (paused during uploads), or lock it anytime above.')
  );
  const network = h('section', { className: 'card' }, h('h2', {}, 'Network settings'),
    h('label', {}, 'Mantra node URL', rpc),
    h('label', {}, 'Trusted fingerprint for a custom node', fingerprint),
    action('Verify and save node', async () => {
      try {
        const url = normalizeRpc(rpc.value.trim());
        const pin = fingerprint.value.trim().toLowerCase();
        if (globalThis.chrome?.runtime?.id && url !== DEFAULT_RPC) {
          const granted = await chrome.permissions.request({ origins: [new URL(url).origin + '/*'] });
          if (!granted) throw new Error('Node access was not granted.');
        }
        const response = await fetch(url + '/v1/status', { redirect: 'error', signal: AbortSignal.timeout(8000), cache: 'no-store' });
        if (!response.ok) throw new Error('Node unavailable.');
        assertNetwork(await response.json(), url, pin);
        await store.localSet({ rpcUrl: url, rpcPin: pin });
        state.rpcUrl = url; state.customPin = pin; state.nodeStatus = null; state.account = null; state.history = [];
        await refreshChain();
        setNotice('ok', 'Node verified and saved.');
      } catch (error) { setNotice('err', error.message); }
    }));
  const access = h('section', { className: 'card' }, h('h2', {}, 'Connected sites'),
    ...Object.entries(state.connections).filter(([, item]) => item.address === state.activeAddress).map(([origin]) =>
      h('div', { className: 'review-row' }, h('span', {}, origin), action('Disconnect', async () => {
        const { connections = {} } = await store.localGet(['connections']);
        delete connections[origin];
        await store.localSet({ connections });
        state.connections = connections;
        render();
      }, { className: 'btn btn-quiet' }))),
    !Object.values(state.connections).some(item => item.address === state.activeAddress) && h('p', { className: 'muted' }, 'No sites have access to this account.'));
  return [h('div', { className: 'settings-grid' }, account, network, access,
    h('section', { className: 'card' }, h('h2', {}, 'Migration'),
      h('p', { className: 'muted' }, 'Review rights linked to an old KasturiChain address.'),
      action('Open legacy migration', () => changeTab('claim'))))];
}

function describeApprovalOp(op) {
  if (!op || !op.kind) return ['Action: operation'];
  if (op.kind === 'send') return ['Send ' + formatNila(op.amount) + ' NILA', 'Recipient: ' + op.to];
  if (op.kind === 'nft-transfer') return ['Transfer collectible ' + op.tokenId, 'Recipient: ' + op.to];
  if (op.kind === 'nft-list') {
    return ['Action: List Satya NFT for Sale', `Token ID: #${String(op.tokenId).slice(0, 18)}…`, `Listing Price: ${formatNila(op.price)} NILA`];
  }
  if (op.kind === 'nft-cancel') {
    return ['Action: Cancel Satya NFT Listing', `Token ID: #${String(op.tokenId).slice(0, 18)}…`];
  }
  if (op.kind === 'nft-buy') {
    return ['Action: Buy Satya NFT', `Token ID: #${String(op.tokenId).slice(0, 18)}…`, `Max Price: ${formatNila(op.maxPrice)} NILA`];
  }
  if (op.kind === 'dex-token-create') {
    return ['Action: Create Native Mantra Token', `Symbol: ${op.symbol} (${op.name})`, `Decimals: ${op.decimals}`, `Initial Supply (base units): ${op.initialSupply}`];
  }
  if (op.kind === 'dex-token-transfer') {
    return ['Action: Send DEX Token', `Token: ${String(op.token).slice(0, 16)}…`, `To: ${String(op.to).slice(0, 18)}…`, `Amount (raw): ${op.amount}`];
  }
  if (op.kind === 'dex-pool-create') {
    return ['Action: Create AMM Liquidity Pool', `Pair: ${op.assetA === 'NILA' ? 'NILA' : op.assetA.slice(0, 12) + '…'} / ${op.assetB === 'NILA' ? 'NILA' : op.assetB.slice(0, 12) + '…'}`, `Deposit A: ${op.assetA === 'NILA' ? formatNila(op.amountA) + ' NILA' : op.amountA}`, `Deposit B: ${op.assetB === 'NILA' ? formatNila(op.amountB) + ' NILA' : op.amountB}`];
  }
  if (op.kind === 'dex-liquidity-add') {
    return ['Action: Add AMM Liquidity', `Pool: ${String(op.poolId).slice(0, 16)}…`, `Desired A: ${op.amountADesired}`, `Desired B: ${op.amountBDesired}`];
  }
  if (op.kind === 'dex-liquidity-remove') {
    return ['Action: Remove AMM Liquidity', `Pool: ${String(op.poolId).slice(0, 16)}…`, `LP Shares: ${op.lpAmount}`];
  }
  if (op.kind === 'dex-swap') {
    return ['Action: AMM Swap (0.30% Fee)', `Pool: ${String(op.poolId).slice(0, 16)}…`, `Input Asset: ${op.assetIn === 'NILA' ? 'NILA' : op.assetIn.slice(0, 14) + '…'}`, `Input Amount: ${op.assetIn === 'NILA' ? formatNila(op.amountIn) + ' NILA' : op.amountIn}`, `Min Out: ${op.minAmountOut}`];
  }
  return [`Action: ${op.kind}`, `Details: ${JSON.stringify(op)}`];
}

function renderApprovalCard() {
  const req = state.pendingApproval;
  const p = req.params || {};
  const isPub = req.method === 'publishEdition';
  const isSocialConnect = req.method === 'connectSocial';
  const isConnect = req.method === 'connect' || isSocialConnect;
  const isSocialSign = req.method === 'signSocialChallenge';

  const summaryItems = isConnect ? [isSocialConnect ? 'Share this public Dhana address with Vrindarashtra.' : 'Share the active public address and its on-chain balance with this site.', req.address] : isSocialSign ? [
    p.challenge.purpose === 'link' ? 'Link this wallet to an existing Vrindarashtra profile.' : 'Sign in to your linked Vrindarashtra profile.',
    req.address,
    p.challenge.account,
    'Free authorization. No transfer or blockchain transaction.',
  ].filter(Boolean) : isPub ? [
    `Action: Publish Satya Edition & Record on Mantra v3`,
    `Title: ${p.title || 'Untitled'}`,
    `Metadata SHA-256: ${(p.metadataSha256 || '').slice(0, 22)}…`,
    `Source URI: ${p.sourceUri || ''}`,
    `Mint Cover/Record NFT: ${p.mintNft !== false ? 'Yes' : 'No'}`,
  ] : describeApprovalOp(p.operation);

  const finishApproval = async payload => {
    await store.sessionRemove(['pendingApproval']);
    state.pendingApproval = null;
    state.approvalProgress = '';
    if (globalThis.chrome?.runtime?.id) {
      await chrome.runtime.sendMessage({ type: 'dhana-approval-result', requestId: req.requestId, ...payload }).catch(() => {});
      if (new URLSearchParams(location.search).get('approve') === req.requestId) {
        window.close();
        return;
      }
    }
    render();
  };

  return h('div', { className: 'card' },
    h('h2', {}, isConnect ? 'Connect site' : 'Review site request'),
    h('p', { className: 'mono' }, req.origin),
    h('div', { className: 'list' }, ...summaryItems.map(line => h('div', { className: 'item mono' }, line))),
    state.approvalProgress && h('p', { className: 'muted' }, state.approvalProgress),
    h('div', { className: 'row' },
      h('button', {
        className: 'btn',
        disabled: state.busy ? 'true' : null,
        onClick: async () => {
          state.busy = true;
          state.approvalProgress = isSocialSign || isSocialConnect ? 'Authorizing Vrindarashtra…' : 'Fetching chain state…';
          render();
          try {
            if (currentWallet().address !== req.address) throw new Error('Switch to the account that received this request.');
            const active = await chrome.runtime.sendMessage({ type: 'dhana-approval-ping', requestId: req.requestId });
            if (!active?.ok) throw new Error('The site request expired. Return to the site and try again.');
            let result;
            if (isConnect) {
              if (isSocialConnect) {
                result = { address: req.address };
              } else {
                assertNetwork(await apiGet('/v1/status'), state.rpcUrl, state.customPin);
                result = await apiGet('/v1/account?address=' + encodeURIComponent(req.address));
              }
              const { connections = {} } = await store.localGet(['connections']);
              connections[req.origin] = { address: req.address };
              await store.localSet({ connections });
              state.connections = connections;
            } else if (isSocialSign) {
              const message = socialMessage(p.challenge, req.origin, req.address);
              const wallet = currentWallet();
              const signatures = hybridSign(wallet, new TextEncoder().encode(SOCIAL_DOMAIN + '\0' + message));
              result = { address: wallet.address, keys: wallet.keys, signatures };
            } else if (isPub) {
              const status = await apiGet('/v1/status');
              const acc = await apiGet(`/v1/account?address=${encodeURIComponent(state.wallet.address)}`);
              let nonce = BigInt(acc.nonce || '0') + 1n;
              let sourceBase64 = p.sourceBytesBase64 || '';
              if (!sourceBase64 && p.hasLargeSource && globalThis.chrome?.runtime?.id) {
                const total = Number(p.sourceBase64Length || 0);
                const chunkLen = 4 * 1024 * 1024;
                const parts = [];
                for (let offset = 0; offset < total; offset += chunkLen) {
                  state.approvalProgress = `Reading edition stream (${Math.min(100, Math.round((offset / Math.max(1, total)) * 100))}%)…`;
                  render();
                  const part = await chrome.runtime.sendMessage({
                    type: 'dhana-approval-source-chunk',
                    requestId: req.requestId,
                    offset,
                    length: chunkLen,
                  });
                  if (!part?.ok || typeof part.chunk !== 'string') {
                    throw new Error('The site request expired. Return to the site and try again.');
                  }
                  parts.push(part.chunk);
                }
                sourceBase64 = parts.join('');
              }
              const rawBytes = base64ToBytes(sourceBase64);
              const prepared = prepareEdition(rawBytes, {
                title: p.title,
                author: p.author || '',
                coverSha256: p.coverSha256 || null,
                legacyId: null,
              });
              let currentHeight = BigInt(status.height);
              state.approvalProgress = `Opening edition (${prepared.chunks.length} chunk(s))…`;
              render();
              const openR = await broadcastOperation({ kind: 'edition-open', manifest: prepared.manifest }, { status, nonce: nonce++, height: currentHeight, skipRefresh: true });
              if (openR.height) currentHeight = BigInt(openR.height);
              const editionId = openR.edition;
              const batchSize = 8;
              for (let i = 0; i < prepared.chunks.length; i += batchSize) {
                const end = Math.min(i + batchSize, prepared.chunks.length);
                state.approvalProgress = `Uploading chunks ${i + 1}–${end} / ${prepared.chunks.length} (block #${currentHeight})…`;
                render();
                if (globalThis.chrome?.runtime?.id) {
                  chrome.runtime.sendMessage({ type: 'dhana-approval-ping', requestId: req.requestId }).catch(() => {});
                }
                const ids = [];
                for (let j = i; j < end; j++) {
                  ids.push(await postOperation({
                    kind: 'edition-chunk',
                    edition: editionId,
                    index: String(j),
                    data: bytesToBase64(prepared.chunks[j]),
                  }, { status, nonce: nonce++, height: currentHeight }));
                }
                const receipts = await Promise.all(ids.map(id => waitReceipt(id, { skipRefresh: true })));
                for (const r of receipts) {
                  if (r.height && BigInt(r.height) > currentHeight) currentHeight = BigInt(r.height);
                }
              }
              state.approvalProgress = 'Sealing on-chain edition…';
              render();
              const sealR = await broadcastOperation({ kind: 'edition-seal', edition: editionId }, { status, nonce: nonce++, height: currentHeight, skipRefresh: true });
              if (sealR.height) currentHeight = BigInt(sealR.height);
              state.approvalProgress = 'Publishing Satya verification record…';
              render();
              const metadataSha256 = '0x' + String(p.metadataSha256 || '').replace(/^0x/, '').toLowerCase();
              const pubR = await broadcastOperation({
                kind: 'satya-publish',
                edition: editionId,
                metadataSha256,
                sourceUri: p.sourceUri,
                metadataUri: p.metadataUri,
                mintNft: p.mintNft !== false,
              }, { status, nonce: nonce++, height: currentHeight, skipRefresh: false });
              result = {
                editionId,
                openHeight: openR.height,
                sealHeight: sealR.height,
                publishHeight: pubR.height,
                publishBlock: pubR.block,
                satyaRecordId: pubR.satyaRecord,
                tokenId: pubR.tokenId ?? null,
                chunks: prepared.chunks.length,
                textRoot: prepared.manifest.textRoot,
              };
            } else {
              result = await broadcastOperation(p.operation);
            }
            await finishApproval({ ok: true, result });
            setNotice('ok', isConnect ? 'Site connected.' : 'Request signed and finalized.');
          } catch (err) {
            await finishApproval({ ok: false, error: err.message });
          } finally {
            state.busy = false;
            render();
          }
        },
      }, state.busy ? 'Working…' : isConnect ? 'Connect account' : 'Approve and sign'),
      h('button', {
        className: 'btn btn-sec',
        disabled: state.busy ? 'true' : null,
        onClick: async () => {
          await finishApproval({ ok: false, error: 'Rejected by user' });
        },
      }, 'Reject')
    )
  );
}

function describeTx(tx) {
  const me = state.wallet.address;
  const amt = tx.amount ? `${formatNila(tx.amount)} NILA` : '';
  if (tx.kind === 'send') {
    return tx.sender === me
      ? `Sent -${amt} → ${tx.to?.slice(0, 14)}…`
      : `Received +${amt} ← ${tx.sender?.slice(0, 14)}…`;
  }
  if (tx.kind === 'legacy-claim') {
    const nfts = tx.nfts && tx.nfts !== '0' ? ` + ${tx.nfts} NFT(s)` : '';
    return `Legacy Claim +${amt}${nfts} ← ${(tx.legacyAddress || '').slice(0, 10)}…`;
  }
  if (tx.kind === 'nft-transfer') {
    return tx.sender === me
      ? `Sent NFT #${(tx.tokenId || '').slice(0, 10)}… → ${tx.to?.slice(0, 14)}…`
      : `Received NFT #${(tx.tokenId || '').slice(0, 10)}… ← ${tx.sender?.slice(0, 14)}…`;
  }
  if (tx.kind === 'rta-bond') return `Mining Bond -${amt}`;
  if (tx.kind === 'rta-unbond') return `Unbonded +${amt}`;
  if (tx.kind === 'rta-claim') return `Mining Reward +${amt}`;
  if (tx.kind === 'satya-publish') return `Satya Published${tx.tokenId ? ' + NFT' : ''}`;
  if (tx.kind === 'nft-list') return `Listed NFT #${(tx.tokenId || '').slice(0, 10)}… @ ${amt}`;
  if (tx.kind === 'nft-cancel') return `Canceled NFT Listing #${(tx.tokenId || '').slice(0, 10)}…`;
  if (tx.kind === 'nft-buy') {
    return tx.sender === me
      ? `Bought NFT #${(tx.tokenId || '').slice(0, 10)}… -${amt}`
      : `Sold NFT #${(tx.tokenId || '').slice(0, 10)}… +${amt}`;
  }
  if (tx.kind === 'dex-token-create') return `Created Token (${(tx.dexToken || '').slice(0, 10)}…)`;
  if (tx.kind === 'dex-token-transfer') return `DEX Token Transfer (${(tx.dexToken || '').slice(0, 10)}…)`;
  if (tx.kind === 'dex-pool-create') return `Created Pool (${(tx.poolId || '').slice(0, 10)}…)`;
  if (tx.kind === 'dex-liquidity-add') return `Added Pool Liquidity`;
  if (tx.kind === 'dex-liquidity-remove') return `Removed Pool Liquidity`;
  if (tx.kind === 'dex-swap') return `AMM DEX Swap`;
  return tx.kind || 'transaction';
}

function renderActivity(entries) {
  return h('ul', { className: 'activity-list' }, ...entries.map(tx => {
    const outgoing = tx.sender === state.wallet.address;
    return h('li', { className: 'activity-row' },
      h('div', { className: 'activity-icon' + (outgoing ? ' outgoing' : ''), 'aria-hidden': 'true' }, outgoing ? '↗' : '↙'),
      h('div', { className: 'activity-main' }, h('strong', {}, describeTx(tx)),
        h('span', { className: 'muted mono' }, shortAddress(tx.id)),
        formatVrTxLabel(tx.vrCalendar) && h('span', { className: 'muted vr-tx-date' }, formatVrTxLabel(tx.vrCalendar))),
      h('span', { className: 'tx-status' + (tx.pending ? ' pending' : tx.ok ? ' complete' : ' failed') },
        tx.pending ? 'Submitted' : tx.ok ? 'Finalized' : 'Failed'),
      action('Copy ID', async () => { await navigator.clipboard.writeText(tx.id); setNotice('ok', 'Transaction ID copied.'); },
        { className: 'btn btn-quiet tx-copy', 'aria-label': 'Copy transaction ID' }));
  }));
}

function renderHistoryTab() {
  const addr = state.wallet.address;
  const pending = state.pending.filter(tx => tx.sender === addr && tx.network === state.nodeStatus?.network)
    .map(tx => ({ ...tx, kind: 'send', pending: true }));
  const search = state.historySearch.trim().toLowerCase();
  const entries = [...pending, ...state.history].filter(tx =>
    (state.historyFilter === 'all' || (state.historyFilter === 'pending' && tx.pending) ||
      (state.historyFilter === 'sent' && tx.sender === addr) || (state.historyFilter === 'received' && tx.sender !== addr)) &&
    (!search || [tx.id, tx.sender, tx.to, tx.kind].some(value => value?.toLowerCase?.().includes(search))));
  const input = h('input', { type: 'search', value: state.historySearch, placeholder: 'Transaction ID or address', 'aria-label': 'Search activity' });
  const filter = h('select', { 'aria-label': 'Filter activity', onChange: event => { state.historyFilter = event.target.value; render(); } },
    ...[['all','All activity'],['sent','Sent'],['received','Received'],['pending','Submitted']].map(([id, label]) =>
      h('option', { value: id, selected: id === state.historyFilter ? 'true' : null }, label)));
  const form = h('form', { className: 'history-toolbar', onSubmit: event => {
    event.preventDefault(); state.historySearch = input.value; render();
  } }, input, filter, h('button', { type: 'submit', className: 'btn btn-sec' }, 'Search'));
  return [h('section', { className: 'card' },
    h('div', { className: 'section-head' }, h('h2', {}, 'Activity'),
      action('Refresh', async () => { await refreshChain(); render(); }, { className: 'btn btn-quiet' })),
    form, entries.length ? renderActivity(entries) : h('p', { className: 'empty muted' }, 'No transactions match this view.'))];
}

function render() {
  app.replaceChildren();
  const wrap = h('div', { className: 'wrap' }, renderHeader(), renderVrStrip());
  if (state.notice) wrap.append(h('div', { className: `status ${state.notice.type}`, role: 'status' }, state.notice.text));
  if (state.wallet && state.connectionError) wrap.append(h('div', { className: 'status err', role: 'status' },
    'Node check failed. ' + state.connectionError));
  if (state.panel === 'accounts') wrap.append(renderAccounts());
  else if (state.panel === 'add') wrap.append(renderOnboarding({ add: true }));
  else if (!state.wallet || (!state.busy && state.expiresAt <= Date.now())) wrap.append(renderOnboarding());
  else if (state.pendingApproval) wrap.append(renderApprovalCard());
  else {
    const nav = h('nav', { className: 'tabs', 'aria-label': 'Wallet navigation' }, ...[
      ['wallet','Overview'], ['history','Activity'], ['nfts','Collectibles'], ['rta','Ṛta'], ['settings','Settings'],
    ].map(([id, label]) => action(label, () => changeTab(id),
      { className: 'tab' + (state.tab === id ? ' active' : ''), 'aria-current': state.tab === id ? 'page' : null })));
    wrap.append(nav);
    const view = state.panel === 'send' ? [renderTransfer()] : state.panel === 'review' ? [renderReview()] :
      state.panel === 'receive' ? [renderReceive()] : state.panel === 'vr' ? [renderVrPanel()] : state.panel === 'contacts' ? [
        h('div', { className: 'section-head' }, h('h2', {}, 'Contacts'), action('Done', () => { state.panel = null; render(); })),
        renderContactsCard()
      ] : state.tab === 'wallet' ? renderWalletTab() : state.tab === 'history' ? renderHistoryTab() : state.tab === 'nfts' ? renderNftsTab() :
      state.tab === 'claim' ? renderClaimTab() : state.tab === 'settings' ? renderSettings() : renderRtaTab();
    wrap.append(...view);
  }
  app.append(wrap);
}

loadStorage().then(render).catch(error => setNotice('err', error.message));
setInterval(() => {
  updateLiveVrClocks();
}, 1000);
setInterval(() => {
  if (!state.wallet) return;
  if (!state.busy && state.expiresAt <= Date.now()) { void lockWallet(); return; }
  if (state.busy) touchSession();
  if (!state.busy && !state.panel && !state.pendingApproval) void refreshChain({ poll: true });
}, 5000);
