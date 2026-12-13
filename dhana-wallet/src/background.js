import { DEFAULT_RPC } from './crypto.js';
import { isSocialOrigin, socialMessage } from './social.js';
import { assertNetwork, normalizeRpc } from './wallet-policy.js';

const APPROVAL_IDLE_TIMEOUT_MS = 60 * 60_000;

function resetApprovalTimeout(entry) {
  if (entry.timeout) clearTimeout(entry.timeout);
  entry.timeout = setTimeout(() => entry.reject(new Error('Approval expired.')), APPROVAL_IDLE_TIMEOUT_MS);
}

let activeRequest;

async function requestApproval(message, address, origin, connection) {
  if (activeRequest) throw new Error('Finish the open Dhana request first.');
  const requestId = crypto.randomUUID();
  const params = message.params || {};
  const hasLargeSource = typeof params.sourceBytesBase64 === 'string' && params.sourceBytesBase64.length > 0;
  const sessionParams = hasLargeSource
    ? { ...params, sourceBytesBase64: '', hasLargeSource: true, sourceBase64Length: params.sourceBytesBase64.length }
    : params;
  const pending = { requestId, method: message.method, params: sessionParams, origin, address, createdAt: Date.now() };
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  promise.catch(() => {});
  const entry = { promise, resolve, reject, requestId, connection, params };
  activeRequest = entry;
  try {
    await chrome.storage.session.set({ pendingApproval: pending });
    const win = await chrome.windows.create({
      url: chrome.runtime.getURL('popup.html?approve=' + requestId),
      type: 'popup', width: 440, height: 730, focused: true,
    });
    entry.windowId = win.id;
    resetApprovalTimeout(entry);
    return await entry.promise;
  } finally {
    if (entry.timeout) clearTimeout(entry.timeout);
    if (activeRequest === entry) {
      activeRequest = undefined;
      const { pendingApproval } = await chrome.storage.session.get('pendingApproval');
      if (pendingApproval?.requestId === entry.requestId) await chrome.storage.session.remove('pendingApproval');
    }
  }
}

async function handleRpcMessage(message, sender, connection) {
  if (!sender.tab || !sender.url || sender.frameId !== 0) throw new Error('Open the site in its own browser tab.');
  const origin = new URL(sender.url).origin;
  const methods = ['getStatus','connect','getAccount','submitOperation','publishEdition','connectSocial','signSocialChallenge'];
  if (!methods.includes(message.method)) throw new Error('Unsupported wallet request.');
  const stored = await chrome.storage.local.get(['activeAddress', 'rpcUrl', 'rpcPin', 'connections']);
  const rpc = normalizeRpc(stored.rpcUrl || DEFAULT_RPC);
  const get = async path => {
    const response = await fetch(rpc + path, { redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Mantra node unreachable.');
    return response.json();
  };
  if (message.method === 'getStatus') return { result: assertNetwork(await get('/v1/status'), rpc, stored.rpcPin) };
  if (!stored.activeAddress) throw new Error('Create or import a vault in Dhana first.');
  const allowed = stored.connections?.[origin]?.address === stored.activeAddress;
  if (message.method === 'connectSocial' || message.method === 'signSocialChallenge') {
    if (!isSocialOrigin(origin)) throw new Error('Open Vrindarashtra to use Dhana sign-in.');
    if (message.method === 'connectSocial' && allowed) return { result: { address: stored.activeAddress } };
    if (message.method === 'signSocialChallenge') {
      if (!allowed) throw new Error('Connect this site to your active account first.');
      socialMessage(message.params?.challenge, origin, stored.activeAddress);
    }
    return { result: await requestApproval(message, stored.activeAddress, origin, connection) };
  }
  if (message.method === 'connect' && !allowed) {
    return { result: await requestApproval(message, stored.activeAddress, origin, connection) };
  }
  if (!allowed) throw new Error('Connect this site to your active account first.');
  if (message.method === 'connect' || message.method === 'getAccount') {
    assertNetwork(await get('/v1/status'), rpc, stored.rpcPin);
    return { result: await get('/v1/account?address=' + encodeURIComponent(stored.activeAddress)) };
  }
  return { result: await requestApproval(message, stored.activeAddress, origin, connection) };
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'dhana-rpc') return;
  let timer;
  port.onMessage.addListener(message => {
    if (message?.type !== 'dhana-rpc' || timer) return;
    timer = setInterval(() => { try { port.postMessage({ keepalive: true }); } catch {} }, 20_000);
    handleRpcMessage(message, port.sender, port)
      .then(response => port.postMessage(response), error => port.postMessage({ error: error.message }))
      .catch(() => {})
      .finally(() => clearInterval(timer));
  });
  port.onDisconnect.addListener(() => {
    clearInterval(timer);
    if (activeRequest?.connection === port) activeRequest.reject(new Error('The requesting tab disconnected.'));
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'dhana-approval-ping' || message?.type === 'dhana-approval-source-chunk' || message?.type === 'dhana-approval-result') {
    const isPopup = sender.url?.startsWith(chrome.runtime.getURL('popup.html?approve='));
    const entry = activeRequest;
    if (!isPopup || !entry || entry.requestId !== message.requestId || sender.url.split('approve=')[1] !== entry.requestId) {
      sendResponse({ ok: false });
      return false;
    }
    if (message.type === 'dhana-approval-ping') {
      resetApprovalTimeout(entry);
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === 'dhana-approval-source-chunk') {
      resetApprovalTimeout(entry);
      const full = typeof entry.params?.sourceBytesBase64 === 'string' ? entry.params.sourceBytesBase64 : '';
      const offset = Math.max(0, Number(message.offset || 0));
      const length = Math.max(0, Math.min(8 * 1024 * 1024, Number(message.length || 0)));
      sendResponse({ ok: true, chunk: full.slice(offset, offset + length), total: full.length });
      return false;
    }
    if (message.type === 'dhana-approval-result') {
      if (message.ok) entry.resolve(message.result);
      else entry.reject(new Error(message.error || 'Request rejected.'));
    }
    sendResponse({ ok: true });
    return false;
  }
  if (message?.type !== 'dhana-rpc') return false;
  handleRpcMessage(message, sender).then(sendResponse, err => sendResponse({ error: err.message }));
  return true;
});

chrome.windows.onRemoved.addListener(windowId => {
  if (activeRequest?.windowId === windowId) activeRequest.reject(new Error('Dhana approval window closed.'));
});
