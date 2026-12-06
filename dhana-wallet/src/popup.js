import QRCode from 'qrcode';
import {
  ACCOUNT_RE, DEFAULT_RPC,
  generateWallet, encryptKeystore, decryptKeystore, sealTransaction,
  signLegacyClaimWithPrivateKey, formatNila, parseNilaToWei,
  prepareEdition, bytesToBase64, base64ToBytes,
} from './crypto.js';

const app = document.getElementById('app');

let state = {
  rpcUrl: DEFAULT_RPC,
  keystore: null,
  wallet: null,
  tab: 'wallet',
  onboardMode: 'create',
  nodeStatus: null,
  account: null,
  nfts: [],
  history: [],
  contacts: [],
  showQr: false,
  showContacts: false,
  qrSvgText: '',
  qrForAddress: '',
  rta: null,
  legacyPending: null,
  pendingApproval: null,
  approvalProgress: '',
  notice: null,
  busy: false,
};

if (!globalThis.chrome?.runtime?.id) {
  document.documentElement.classList.add('web-mode');
}

const SESSION_KEY = 'unlockedWallet';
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
  const res = await store.localGet(['keystore', 'rpcUrl', 'activeAddress', 'contacts']);
  if (res.rpcUrl) state.rpcUrl = res.rpcUrl;
  if (res.keystore) state.keystore = res.keystore;
  if (Array.isArray(res.contacts)) state.contacts = res.contacts;
  const sess = await store.sessionGet([SESSION_KEY, TAB_SESSION_KEY, 'pendingApproval']);
  if (sess.pendingApproval) state.pendingApproval = sess.pendingApproval;
  if (sess[SESSION_KEY] && state.keystore) {
    state.wallet = sess[SESSION_KEY];
    if (['wallet', 'history', 'nfts', 'claim', 'rta'].includes(sess[TAB_SESSION_KEY])) {
      state.tab = sess[TAB_SESSION_KEY];
    }
    render();
    await refreshChain();
  }
}

async function apiGet(path) {
  const res = await fetch(`${state.rpcUrl}${path}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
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
    const [st, acc, nftRes, histRes, rtaRes, pendRes] = await Promise.all([
      apiGet('/v1/status'),
      apiGet(`/v1/account?address=${encodeURIComponent(addr)}`),
      apiGet('/v1/nfts').catch(() => ({ nfts: [] })),
      apiGet(`/v1/history?address=${encodeURIComponent(addr)}&limit=50`).catch(() => ({ entries: [] })),
      apiGet('/v1/rta').catch(() => ({ rta: null })),
      apiGet('/v1/legacy-pending').catch(() => ({ legacyPending: null })),
    ]);
    state.nodeStatus = st;
    state.account = acc;
    state.nfts = (nftRes.nfts || []).filter(([, n]) => n.owner === addr);
    state.history = histRes.entries || [];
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
    if (!poll) state.notice = { type: 'err', text: 'Node connection failed: ' + err.message };
  }
}

async function broadcastOperation(operation, opts = {}) {
  const status = opts.status || await apiGet('/v1/status');
  const nonce = opts.nonce !== undefined
    ? String(opts.nonce)
    : (BigInt((await apiGet(`/v1/account?address=${encodeURIComponent(state.wallet.address)}`)).nonce || '0') + 1n).toString();
  const validThrough = (BigInt(status.height) + 1000n).toString();

  const bytes = sealTransaction(state.wallet, {
    version: '1',
    network: status.network,
    sender: state.wallet.address,
    nonce,
    validThrough,
    operation,
  });

  const post = await fetch(`${state.rpcUrl}/v1/transactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  const body = await post.json();
  if (!post.ok && post.status !== 202) {
    throw new Error(body?.error || 'Transaction rejected by network');
  }

  for (let i = 0; i < 60; i++) {
    const r = await apiGet(`/v1/receipts/${body.id}`).catch(() => null);
    if (r?.status === 'finalized') {
      if (!r.ok) throw new Error(`Transaction failed: ${r.code || 'REJECTED'}`);
      if (!opts.skipRefresh) await refreshChain();
      return r;
    }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  return body;
}

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== null && v !== undefined) el.setAttribute(k, v);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined) continue;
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

function renderHeader() {
  const hStr = state.nodeStatus ? `#${Number(state.nodeStatus.height).toLocaleString('en-US')}` : 'Mantra v3';
  return h('div', { className: 'topbar' },
    h('div', { className: 'brand' },
      h('img', { src: './icons/icon48.png', alt: '' }),
      h('span', {}, 'Dhana Wallet · धना')
    ),
    h('div', { className: 'row', style: 'flex:0; gap:6px;' },
      h('span', { className: 'pill' }, `v3 · ${hStr}`),
      state.wallet && h('button', {
        className: 'btn btn-sec btn-sm',
        onClick: async () => {
          await sessionRemove([SESSION_KEY, TAB_SESSION_KEY]);
          state.wallet = null; state.notice = null; render();
        },
      }, 'Lock')
    )
  );
}

function renderOnboarding() {
  const card = h('div', { className: 'card' });
  if (state.keystore) {
    let unlockBtn;
    const passInput = h('input', {
      type: 'password',
      placeholder: 'Enter vault passphrase',
      onKeydown: e => { if (e.key === 'Enter' && !state.busy) unlockBtn.click(); },
    });
    unlockBtn = h('button', {
      className: 'btn',
      disabled: state.busy ? 'true' : null,
      onClick: async () => {
        const pass = passInput.value;
        state.busy = true; render();
        try {
          const w = await decryptKeystore(state.keystore, pass);
          state.wallet = w;
          await store.localSet({ activeAddress: w.address });
          await sessionSet({ [SESSION_KEY]: w });
          await refreshChain();
          state.notice = { type: 'ok', text: 'Wallet unlocked for this browser session.' };
        } catch (e) {
          state.notice = { type: 'err', text: 'Incorrect passphrase or corrupted keystore.' };
        } finally { state.busy = false; render(); }
      },
    }, state.busy ? 'Decrypting…' : 'Unlock Wallet');
    card.append(
      h('strong', {}, 'Unlock Encrypted Vault (Ed25519 + ML-DSA-65)'),
      h('label', {}, 'Passphrase', passInput),
      unlockBtn,
      h('button', {
        className: 'btn btn-sec btn-sm',
        onClick: async () => {
          if (!confirm('Remove the locally stored vault? Make sure you have backed up your key.json first!')) return;
          await store.localRemove(['keystore', 'activeAddress']);
          await sessionRemove([SESSION_KEY, TAB_SESSION_KEY]);
          state.keystore = null; state.wallet = null; state.notice = null; render();
        },
      }, 'Replace / Import Another Wallet')
    );
    return card;
  }

  const tabs = h('div', { className: 'row' },
    h('button', {
      className: `tab ${state.onboardMode === 'create' ? 'active' : ''}`,
      onClick: () => { state.onboardMode = 'create'; state.notice = null; render(); },
    }, 'Create New Wallet'),
    h('button', {
      className: `tab ${state.onboardMode === 'import' ? 'active' : ''}`,
      onClick: () => { state.onboardMode = 'import'; state.notice = null; render(); },
    }, 'Import key.json')
  );

  if (state.onboardMode === 'create') {
    const pass1 = h('input', { type: 'password', placeholder: '8+ characters (16+ recommended for CLI parity)' });
    const pass2 = h('input', { type: 'password', placeholder: 'Confirm passphrase' });
    card.append(
      tabs,
      h('p', { className: 'muted' }, 'Generates a post-quantum Ed25519 + ML-DSA-65 wallet locally inside your browser.'),
      h('label', {}, 'Vault Passphrase', pass1),
      h('label', {}, 'Confirm Passphrase', pass2),
      h('button', {
        className: 'btn',
        disabled: state.busy ? 'true' : null,
        onClick: async () => {
          if (pass1.value.length < 8) return setNotice('err', 'Passphrase must be at least 8 characters.');
          if (pass1.value !== pass2.value) return setNotice('err', 'Passphrases do not match.');
          state.busy = true; render();
          try {
            const w = generateWallet();
            const ks = await encryptKeystore(w, pass1.value);
            await store.localSet({ keystore: ks, activeAddress: w.address, rpcUrl: state.rpcUrl });
            await sessionSet({ [SESSION_KEY]: w });
            state.keystore = ks; state.wallet = w;
            await refreshChain();
            state.notice = { type: 'ok', text: 'Quantum-safe wallet created! Be sure to download your key.json backup.' };
          } catch (e) {
            state.notice = { type: 'err', text: e.message };
          } finally { state.busy = false; render(); }
        },
      }, state.busy ? 'Generating & Encrypting…' : 'Create निल१ Wallet')
    );
  } else {
    let parsedJson = null;
    const fileStatus = h('span', { className: 'muted' }, 'No key.json file selected yet');
    const fileInput = h('input', {
      type: 'file',
      accept: '.json,application/json',
      onChange: async e => {
        const f = e.target.files?.[0];
        if (!f) return;
        try {
          parsedJson = JSON.parse(await f.text());
          fileStatus.textContent = `Selected: ${f.name} (ready to decrypt)`;
        } catch {
          parsedJson = null;
          fileStatus.textContent = 'Invalid JSON file';
        }
      },
    });
    const passInput = h('input', { type: 'password', placeholder: 'Enter key.pass content or passphrase' });
    card.append(
      tabs,
      h('p', { className: 'muted' }, '100% compatible with key.json files created by the Mantra CLI or backup vaults.'),
      h('label', {}, 'Encrypted Keystore (key.json)', fileInput, fileStatus),
      h('label', {}, 'Passphrase (key.pass)', passInput),
      h('button', {
        className: 'btn',
        disabled: state.busy ? 'true' : null,
        onClick: async () => {
          if (!parsedJson) return setNotice('err', 'Select a valid key.json file first.');
          state.busy = true; render();
          try {
            const w = await decryptKeystore(parsedJson, passInput.value.trim());
            await store.localSet({ keystore: parsedJson, activeAddress: w.address, rpcUrl: state.rpcUrl });
            await sessionSet({ [SESSION_KEY]: w });
            state.keystore = parsedJson; state.wallet = w;
            await refreshChain();
            state.notice = { type: 'ok', text: 'Wallet imported and unlocked.' };
          } catch (e) {
            state.notice = { type: 'err', text: 'Decryption failed: check the keystore file and passphrase.' };
          } finally { state.busy = false; render(); }
        },
      }, state.busy ? 'Decrypting…' : 'Import & Unlock Wallet')
    );
  }
  return card;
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

function renderContactsCard(toInput) {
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
              onClick: () => { toInput.value = c.address; setNotice('ok', `Selected ${c.name}`); },
            }, 'Use'),
            h('button', {
              className: 'btn btn-sec btn-sm',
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
  const bal = formatNila(state.account?.balance || '0');
  const toInput = h('input', { className: 'ltr', placeholder: 'निल१...' });
  const amtInput = h('input', { className: 'ltr', placeholder: '10.5' });
  const notifDefault = typeof Notification !== 'undefined' && Notification.permission === 'default';

  const balCard = h('div', { className: 'card' },
    h('div', { className: 'balance-val' }, `${bal} NILA`),
    h('div', {
      className: 'addr-box',
      title: 'Click to copy address',
      onClick: async () => {
        await navigator.clipboard.writeText(state.wallet.address);
        setNotice('ok', 'Copied निल१ address to clipboard.');
      },
    }, state.wallet.address),
    h('div', { className: 'row muted', style: 'justify-content:space-between;' },
      h('span', {}, `Nonce: ${state.account?.nonce ?? '0'}`),
      h('span', {}, `Height: #${Number(state.nodeStatus?.height || 0).toLocaleString('en-US')}`)
    ),
    state.showQr && makeQrBox(state.wallet.address),
    h('div', { className: 'row', style: 'flex-wrap:wrap;' },
      h('button', {
        className: 'btn btn-sec btn-sm',
        onClick: async () => { state.busy = true; render(); await refreshChain(); state.busy = false; render(); },
      }, 'Refresh'),
      h('button', {
        className: 'btn btn-sec btn-sm',
        onClick: () => { state.showQr = !state.showQr; render(); },
      }, state.showQr ? 'Hide QR' : 'QR Code'),
      h('button', {
        className: 'btn btn-sec btn-sm',
        onClick: () => { state.showContacts = !state.showContacts; render(); },
      }, state.showContacts ? 'Hide Contacts' : `Contacts (${state.contacts.length})`),
      h('button', {
        className: 'btn btn-sec btn-sm',
        onClick: () => downloadJson(`dhana-${state.wallet.address.slice(4, 12)}.key.json`, state.keystore),
      }, 'Backup'),
      notifDefault && h('button', {
        className: 'btn btn-sec btn-sm',
        onClick: async () => {
          const res = await Notification.requestPermission().catch(() => 'denied');
          setNotice(res === 'granted' ? 'ok' : 'err', res === 'granted' ? 'Incoming NILA/NFT alerts enabled!' : 'Browser notifications blocked.');
        },
      }, 'Alerts')
    )
  );

  const sendCard = h('div', { className: 'card' },
    h('strong', {}, 'Send NILA (Hybrid Post-Quantum Signature)'),
    makeContactPicker(toInput),
    h('label', {}, 'Recipient Address (निल१...)', toInput),
    h('label', {}, 'Amount (NILA)', amtInput),
    h('button', {
      className: 'btn',
      disabled: state.busy ? 'true' : null,
      onClick: async () => {
        const to = toInput.value.trim();
        if (!ACCOUNT_RE.test(to)) return setNotice('err', 'Recipient must start with निल१ followed by 64 hex characters.');
        let wei;
        try {
          wei = parseNilaToWei(amtInput.value);
          if (BigInt(wei) <= 0n) throw new Error();
        } catch {
          return setNotice('err', 'Enter a valid amount greater than 0.');
        }
        state.busy = true; render();
        try {
          const receipt = await broadcastOperation({ kind: 'send', to, amount: wei });
          setNotice('ok', `Sent and finalized at block #${receipt.height}!`);
        } catch (e) {
          setNotice('err', e.message);
        } finally { state.busy = false; render(); }
      },
    }, state.busy ? 'Signing & Broadcasting…' : 'Send NILA')
  );

  const cards = [balCard];
  if (state.showContacts) cards.push(renderContactsCard(toInput));
  cards.push(sendCard);
  return cards;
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
  const lp = state.legacyPending;
  const keyInput = h('input', { type: 'password', className: 'ltr', placeholder: '0x... (64-hex private key) OR 12/24-word phrase' });
  const toggleBtn = h('button', {
    className: 'btn btn-sec btn-sm',
    style: 'flex:0; white-space:nowrap;',
    type: 'button',
    onClick: () => {
      const show = keyInput.type === 'password';
      keyInput.type = show ? 'text' : 'password';
      toggleBtn.textContent = show ? 'Hide' : 'Show';
    },
  }, 'Show');

  const claimCard = h('div', { className: 'card' },
    h('strong', {}, 'Migrate Legacy Account (0x → निल१)'),
    h('p', { className: 'muted' }, 'Your 0x private key (64 hex chars) or 12-word phrase is used strictly in memory to sign the EIP-712 claim and sweep NILA, NFTs, and bonds into your quantum-safe wallet without ever being stored.'),
    h('label', {}, 'Legacy Private Key (64 hex) or Recovery Phrase',
      h('div', { className: 'row' }, keyInput, toggleBtn)
    ),
    h('button', {
      className: 'btn',
      disabled: state.busy ? 'true' : null,
      onClick: async () => {
        if (!lp) return setNotice('err', 'No legacyPending state returned by node.');
        const secret = keyInput.value;
        state.busy = true; render();
        try {
          const st = await apiGet('/v1/status');
          const { legacyAddress, legacySignature } = await signLegacyClaimWithPrivateKey(
            secret, lp, st.network, state.wallet.address
          );
          keyInput.value = '';
          const r = await broadcastOperation({ kind: 'legacy-claim', legacyAddress, legacySignature });
          setNotice('ok', `Claimed ${formatNila(r.wei)} NILA and ${r.nfts} NFT(s) from ${legacyAddress.slice(0, 10)}… at block #${r.height}!`);
        } catch (e) {
          setNotice('err', e.message);
        } finally { state.busy = false; render(); }
      },
    }, state.busy ? 'Signing & Claiming…' : 'Sign & Claim Legacy Balance')
  );

  const pendCard = h('div', { className: 'card' },
    h('strong', {}, lp ? `Pending Accounts (${lp.entries.length}) · Cutoff #${Number(lp.claimCutoffHeight).toLocaleString('en-US')}` : 'Pending Accounts')
  );
  if (lp?.entries?.length) {
    const list = h('div', { className: 'list' });
    for (const [addr, info] of lp.entries) {
      list.append(h('div', { className: 'item' },
        h('div', { className: 'mono' }, addr),
        h('div', {}, `${formatNila(info.wei)} NILA` +
          (BigInt(info.miningBondWei) > 0n ? ` + mining bond ${formatNila(info.miningBondWei)}` : '') +
          (BigInt(info.validatorBondWei) > 0n ? ` + validator bond ${formatNila(info.validatorBondWei)}` : '') +
          (info.nfts?.length ? ` + ${info.nfts.length} NFT(s)` : ''))
      ));
    }
    pendCard.append(list);
  }
  return [claimCard, pendCard];
}

function renderRtaTab() {
  const rta = state.rta;
  const rpcInput = h('input', { className: 'ltr', value: state.rpcUrl });
  const rtaCard = h('div', { className: 'card' },
    h('strong', {}, 'Native Proof of Ṛta Mining'),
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

  const settingsCard = h('div', { className: 'card' },
    h('strong', {}, 'Node Settings (Mantra RPC)'),
    h('label', {}, 'Mantra API Gateway URL', rpcInput),
    h('button', {
      className: 'btn btn-sec btn-sm',
      onClick: async () => {
        state.rpcUrl = rpcInput.value.trim().replace(/\/+$/, '');
        await store.localSet({ rpcUrl: state.rpcUrl });
        await refreshChain();
        setNotice('ok', 'Node settings saved and refreshed.');
      },
    }, 'Save & Refresh')
  );
  return [rtaCard, settingsCard];
}

function describeApprovalOp(op) {
  if (!op || !op.kind) return ['Action: operation'];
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
  return [`Action: ${op.kind}`, `Details: ${JSON.stringify(op).slice(0, 140)}`];
}

function renderApprovalCard() {
  const req = state.pendingApproval;
  const p = req.params || {};
  const isPub = req.method === 'publishEdition';

  const summaryItems = isPub ? [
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
      if (new URLSearchParams(location.search).get('approve') === '1') {
        window.close();
        return;
      }
    }
    render();
  };

  return h('div', { className: 'card' },
    h('strong', {}, `Signature Request from ${req.origin || 'dApp'}`),
    h('div', { className: 'list' }, ...summaryItems.map(line => h('div', { className: 'item mono' }, line))),
    state.approvalProgress && h('p', { className: 'muted' }, state.approvalProgress),
    h('div', { className: 'row' },
      h('button', {
        className: 'btn',
        disabled: state.busy ? 'true' : null,
        onClick: async () => {
          state.busy = true;
          state.approvalProgress = 'Fetching chain state…';
          render();
          try {
            let result;
            if (isPub) {
              const status = await apiGet('/v1/status');
              const acc = await apiGet(`/v1/account?address=${encodeURIComponent(state.wallet.address)}`);
              let nonce = BigInt(acc.nonce || '0') + 1n;
              const rawBytes = base64ToBytes(p.sourceBytesBase64);
              const prepared = prepareEdition(rawBytes, {
                title: p.title,
                author: p.author || '',
                coverSha256: p.coverSha256 || null,
                legacyId: null,
              });
              state.approvalProgress = `Opening edition (${prepared.chunks.length} chunk(s))…`;
              render();
              const openR = await broadcastOperation({ kind: 'edition-open', manifest: prepared.manifest }, { status, nonce: nonce++, skipRefresh: true });
              const editionId = openR.edition;
              for (let i = 0; i < prepared.chunks.length; i++) {
                state.approvalProgress = `Uploading chunk ${i + 1} / ${prepared.chunks.length}…`;
                render();
                await broadcastOperation({
                  kind: 'edition-chunk',
                  edition: editionId,
                  index: String(i),
                  data: bytesToBase64(prepared.chunks[i]),
                }, { status, nonce: nonce++, skipRefresh: true });
              }
              state.approvalProgress = 'Sealing on-chain edition…';
              render();
              const sealR = await broadcastOperation({ kind: 'edition-seal', edition: editionId }, { status, nonce: nonce++, skipRefresh: true });
              state.approvalProgress = 'Publishing Satya verification record…';
              render();
              const pubR = await broadcastOperation({
                kind: 'satya-publish',
                edition: editionId,
                metadataSha256: p.metadataSha256,
                sourceUri: p.sourceUri,
                metadataUri: p.metadataUri,
                mintNft: p.mintNft !== false,
              }, { status, nonce: nonce++, skipRefresh: false });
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
            setNotice('ok', 'Request signed & finalized!');
          } catch (err) {
            await finishApproval({ ok: false, error: err.message });
          } finally {
            state.busy = false;
            render();
          }
        },
      }, state.busy ? 'Signing…' : 'Approve & Sign'),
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

function renderHistoryTab() {
  const card = h('div', { className: 'card' },
    h('div', { className: 'row', style: 'justify-content:space-between;' },
      h('strong', {}, `Transaction History (${state.history.length})`),
      h('button', {
        className: 'btn btn-sec btn-sm',
        style: 'flex:0;',
        onClick: async () => { state.busy = true; render(); await refreshChain(); state.busy = false; render(); },
      }, 'Refresh')
    )
  );
  if (!state.history.length) {
    card.append(h('p', { className: 'muted' }, 'No on-chain transactions found for this निल१ address yet.'));
    return [card];
  }
  const list = h('div', { className: 'list' });
  for (const tx of state.history) {
    list.append(h('div', {
      className: 'item',
      title: 'Click to copy Tx ID',
      style: 'cursor:pointer;',
      onClick: async () => {
        await navigator.clipboard.writeText(tx.id);
        setNotice('ok', `Copied Tx ID ${tx.id.slice(0, 14)}…`);
      },
    },
      h('div', { className: 'row', style: 'justify-content:space-between;' },
        h('strong', { style: `color:${tx.ok ? 'var(--gold)' : 'var(--err)'};` }, describeTx(tx)),
        h('span', { className: 'muted' }, `#${Number(tx.height).toLocaleString('en-US')}`)
      ),
      h('div', { className: 'muted mono' }, `Tx: ${tx.id.slice(0, 22)}… · ${tx.ok ? 'Finalized' : (tx.code || 'Failed')}`)
    ));
  }
  card.append(list);
  return [card];
}

function render() {
  app.replaceChildren();
  const wrap = h('div', { className: 'wrap' }, renderHeader());

  if (state.notice) {
    wrap.append(h('div', { className: `status ${state.notice.type}` }, state.notice.text));
  }

  if (!state.wallet) {
    wrap.append(renderOnboarding());
  } else if (state.pendingApproval) {
    wrap.append(renderApprovalCard());
  } else {
    const nav = h('div', { className: 'tabs' },
      ...[
        ['wallet', 'Wallet'],
        ['history', 'History'],
        ['nfts', 'NFTs'],
        ['claim', 'Claim 0x'],
        ['rta', 'Ṛta'],
      ].map(([id, label]) =>
        h('button', {
          className: `tab ${state.tab === id ? 'active' : ''}`,
          onClick: () => {
            state.tab = id; state.notice = null;
            sessionSet({ [TAB_SESSION_KEY]: id });
            render();
          },
        }, label)
      )
    );
    wrap.append(nav);
    if (state.tab === 'wallet') wrap.append(...renderWalletTab());
    else if (state.tab === 'history') wrap.append(...renderHistoryTab());
    else if (state.tab === 'nfts') wrap.append(...renderNftsTab());
    else if (state.tab === 'claim') wrap.append(...renderClaimTab());
    else wrap.append(...renderRtaTab());
  }

  app.append(wrap);
}

loadStorage().then(render);
setInterval(() => {
  if (state.wallet && !state.busy) void refreshChain({ poll: true });
}, 10_000);
