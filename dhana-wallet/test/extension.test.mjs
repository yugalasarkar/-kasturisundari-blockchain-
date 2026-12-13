import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { AUTO_LOCK_MS, MAINNET } from '../src/wallet-policy.js';

function event() {
  const listeners = [];
  return { addListener: listener => listeners.push(listener), emit: (...args) => listeners.map(listener => listener(...args)) };
}

test('extension keeps site approvals separate from reads and denies account access before consent', async () => {
  const address = 'निल१' + 'a'.repeat(64);
  const origin = 'https://satya.yugala.org';
  const local = { activeAddress: address };
  const session = {};
  const fakeStorage = data => ({ get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, data[key]])),
    set: async next => Object.assign(data, next), remove: async key => delete data[key] });
  const runtime = { onConnect: event(), onMessage: event(), getURL: file => 'chrome-extension://test/' + file };
  let popup;
  globalThis.chrome = { storage: { local: fakeStorage(local), session: fakeStorage(session) }, runtime,
    windows: { onRemoved: event(), create: async options => { popup = options.url; return { id: 7 }; } } };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => new Response(JSON.stringify(url.endsWith('/v1/status') ?
    { name: 'Mantra', height: '620292', network: MAINNET } : { address, balance: '0', nonce: '0' }));
  const sender = { tab: { id: 1 }, url: origin + '/registry', frameId: 0 };
  const port = method => {
    let settle;
    const received = new Promise(resolve => { settle = resolve; });
    const connection = { name: 'dhana-rpc', sender, onMessage: event(), onDisconnect: event(), postMessage: response => settle(response) };
    runtime.onConnect.emit(connection);
    connection.onMessage.emit({ type: 'dhana-rpc', method });
    return { connection, received };
  };
  try {
    await import('../src/background.js');
    assert.match((await port('getAccount').received).error, /Connect/);
    const request = port('connect');
    while (!popup) await delay(10);
    const read = port('getStatus');
    assert.equal((await read.received).result.network, MAINNET);
    read.connection.onDisconnect.emit();
    const requestId = session.pendingApproval.requestId;
    let ack;
    runtime.onMessage.emit({ type: 'dhana-approval-result', requestId, ok: true, result: { address } }, { url: origin }, value => { ack = value; });
    assert.equal(ack.ok, false);
    runtime.onMessage.emit({ type: 'dhana-approval-result', requestId, ok: true, result: { address } }, { url: popup }, value => { ack = value; });
    assert.equal(ack.ok, true);
    assert.equal((await request.received).result.address, address);
    local.connections = { [origin]: { address } };
    assert.equal((await port('getAccount').received).result.address, address);
    delete local.connections[origin];
    assert.match((await port('getAccount').received).error, /Connect/);
  } finally {
    delete globalThis.chrome;
    globalThis.fetch = originalFetch;
  }
});

test('publishEdition keeps storage.session under 10 MB quota and streams 15 MB source chunks cleanly', async () => {
  const address = 'निल१' + 'b'.repeat(64);
  const origin = 'https://satya.yugala.org';
  const local = { activeAddress: address, connections: { [origin]: { address } } };
  const session = {};
  const fakeStorage = (data, maxBytes = Infinity) => ({
    get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, data[key]])),
    set: async next => {
      const merged = { ...data, ...next };
      if (Buffer.byteLength(JSON.stringify(merged)) > maxBytes) {
        throw new Error('Session storage quota in bytes exceeded. Values were not stored.');
      }
      Object.assign(data, next);
    },
    remove: async key => delete data[key],
  });
  const runtime = { onConnect: event(), onMessage: event(), getURL: file => 'chrome-extension://test/' + file };
  let popup;
  globalThis.chrome = {
    storage: { local: fakeStorage(local), session: fakeStorage(session, 10 * 1024 * 1024) },
    runtime,
    windows: { onRemoved: event(), create: async options => { popup = options.url; return { id: 9 }; } },
  };
  try {
    await import('../src/background.js?t=' + Date.now());
    const largeBase64 = 'A'.repeat(15 * 1024 * 1024);
    let settle;
    const received = new Promise(resolve => { settle = resolve; });
    const connection = {
      name: 'dhana-rpc',
      sender: { tab: { id: 2 }, url: origin + '/publish', frameId: 0 },
      onMessage: event(),
      onDisconnect: event(),
      postMessage: response => settle(response),
    };
    runtime.onConnect.emit(connection);
    connection.onMessage.emit({
      type: 'dhana-rpc',
      method: 'publishEdition',
      params: { title: 'Śrī Caitanya-caritāmṛta', sourceBytesBase64: largeBase64 },
    });
    while (!popup) await delay(10);
    assert.ok(Buffer.byteLength(JSON.stringify(session.pendingApproval)) < 1024);
    assert.equal(session.pendingApproval.params.hasLargeSource, true);
    assert.equal(session.pendingApproval.params.sourceBase64Length, largeBase64.length);

    const requestId = session.pendingApproval.requestId;
    const chunks = [];
    for (let offset = 0; offset < largeBase64.length; offset += 4 * 1024 * 1024) {
      let chunkResp;
      runtime.onMessage.emit(
        { type: 'dhana-approval-source-chunk', requestId, offset, length: 4 * 1024 * 1024 },
        { url: popup },
        val => { chunkResp = val; },
      );
      assert.equal(chunkResp.ok, true);
      chunks.push(chunkResp.chunk);
    }
    assert.equal(chunks.join(''), largeBase64);

    let pingResp;
    runtime.onMessage.emit({ type: 'dhana-approval-ping', requestId }, { url: popup }, v => { pingResp = v; });
    assert.equal(pingResp.ok, true);
    assert.ok(AUTO_LOCK_MS >= 24 * 60 * 60 * 1000);

    let ack;
    runtime.onMessage.emit({ type: 'dhana-approval-result', requestId, ok: true, result: { editionId: '0x123' } }, { url: popup }, v => { ack = v; });
    assert.equal(ack.ok, true);
    assert.equal((await received).result.editionId, '0x123');
  } finally {
    delete globalThis.chrome;
  }
});
