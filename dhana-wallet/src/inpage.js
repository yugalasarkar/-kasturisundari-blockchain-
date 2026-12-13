(() => {
  if (window.dhana) return;
  let seq = 0;
  const pending = new Map();

  window.addEventListener('message', event => {
    if (event.source !== window || event.data?.source !== 'dhana-content') return;
    const { id, result, error } = event.data;
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (error) entry.reject(new Error(error));
    else entry.resolve(result);
  });

  function call(method, params = {}, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      window.postMessage({ source: 'dhana-inpage', id, method, params }, '*');
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error('Dhana Wallet request timed out'));
        }
      }, timeoutMs);
    });
  }

  const provider = Object.freeze({
    isDhana: true,
    isMantra: true,
    name: 'Dhana Wallet',
    version: '4',
    connect: () => call('connect'),
    connectSocial: () => call('connectSocial', {}, 300000),
    signSocialChallenge: challenge => call('signSocialChallenge', { challenge }, 300000),
    getAccount: () => call('getAccount'),
    getStatus: () => call('getStatus'),
    submitOperation: operation => call('submitOperation', { operation }, 300000),
    publishEdition: payload => call('publishEdition', payload, 4 * 60 * 60 * 1000),
  });
  window.dhana = provider;
  if (!window.mantra) window.mantra = provider;
})();
