const script = document.createElement('script');
script.src = chrome.runtime.getURL('inpage.js');
script.type = 'module';
(document.head || document.documentElement).appendChild(script);
script.onload = () => script.remove();

window.addEventListener('message', event => {
  if (event.source !== window || event.data?.source !== 'dhana-inpage') return;
  const { id, method, params } = event.data;
  chrome.runtime.sendMessage({ type: 'dhana-rpc', method, params }, response => {
    window.postMessage({
      source: 'dhana-content',
      id,
      result: response?.result,
      error: chrome.runtime.lastError?.message || response?.error,
    }, '*');
  });
});
