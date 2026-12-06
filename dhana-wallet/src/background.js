import { DEFAULT_RPC } from './crypto.js';

const pendingApprovals = new Map();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'dhana-approval-result') {
    const resolver = pendingApprovals.get(message.requestId);
    if (resolver) {
      pendingApprovals.delete(message.requestId);
      chrome.storage.session?.remove('pendingApproval');
      if (message.ok) resolver.resolve({ result: message.result });
      else resolver.reject(new Error(message.error || 'Request rejected'));
    }
    sendResponse({ ack: true });
    return false;
  }

  if (message?.type !== 'dhana-rpc') return false;
  (async () => {
    const stored = await chrome.storage.local.get(['activeAddress', 'rpcUrl']);
    const rpcUrl = stored.rpcUrl || DEFAULT_RPC;

    if (message.method === 'getStatus') {
      const res = await fetch(`${rpcUrl}/v1/status`);
      if (!res.ok) throw new Error('Node unreachable');
      return { result: await res.json() };
    }
    if (message.method === 'connect' || message.method === 'getAccount') {
      if (!stored.activeAddress) {
        return { error: 'Open Dhana Wallet (धना) and create or unlock a wallet first.' };
      }
      const res = await fetch(`${rpcUrl}/v1/account?address=${encodeURIComponent(stored.activeAddress)}`);
      const account = res.ok ? await res.json() : { address: stored.activeAddress, balance: '0', nonce: '0' };
      return { result: account };
    }
    if (message.method === 'submitOperation' || message.method === 'publishEdition') {
      if (!stored.activeAddress) {
        return { error: 'Open Dhana Wallet (धना) and unlock your wallet first.' };
      }
      const requestId = crypto.randomUUID();
      const origin = sender?.tab?.url ? new URL(sender.tab.url).origin : 'dApp';
      await chrome.storage.session.set({
        pendingApproval: {
          requestId,
          method: message.method,
          params: message.params || {},
          origin,
          createdAt: Date.now(),
        },
      });
      const win = await chrome.windows.create({
        url: chrome.runtime.getURL('popup.html?approve=1'),
        type: 'popup',
        width: 420,
        height: 660,
        focused: true,
      });
      return await new Promise((resolve, reject) => {
        pendingApprovals.set(requestId, { resolve, reject, windowId: win.id });
      });
    }
    return { error: 'Unsupported method: ' + message.method };
  })()
    .then(sendResponse)
    .catch(err => sendResponse({ error: err.message }));
  return true;
});

chrome.windows.onRemoved.addListener(windowId => {
  for (const [requestId, entry] of pendingApprovals.entries()) {
    if (entry.windowId === windowId) {
      pendingApprovals.delete(requestId);
      chrome.storage.session?.remove('pendingApproval');
      entry.reject(new Error('Dhana Wallet approval window closed'));
    }
  }
});
