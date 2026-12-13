const script = document.createElement('script');
script.src = chrome.runtime.getURL('inpage.js');
script.type = 'module';
(document.head || document.documentElement).appendChild(script);
script.onload = () => script.remove();

window.addEventListener('message', event => {
  if (event.source !== window || event.data?.source !== 'dhana-inpage') return;
  const { id, method, params } = event.data;
  try {
    const port = chrome.runtime.connect({ name: 'dhana-rpc' });
    let settled = false;
    const reply = (response, errMsg) => {
      if (settled) return;
      settled = true;
      window.postMessage({
        source: 'dhana-content',
        id,
        result: response?.result,
        error: errMsg || response?.error,
      }, '*');
      try { port.disconnect(); } catch {}
    };
    port.onMessage.addListener(response => {
      if (response?.keepalive) return;
      reply(response, null);
    });
    port.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError?.message || 'Dhana Wallet connection closed';
      reply(null, err);
    });
    port.postMessage({ type: 'dhana-rpc', method, params });
  } catch (err) {
    window.postMessage({
      source: 'dhana-content',
      id,
      error: err?.message || 'Extension context invalidated. Reload page.',
    }, '*');
  }
});
