const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const Module = require('node:module');
const ts = require('../../music-party/node_modules/typescript');

const source = path.resolve(__dirname, '../../music-party/src/api/musichub.ts');
const output = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function mockConnection(snapshot) {
  const pending = [];
  const handlers = new Map();
  const callbacks = {};
  const state = { Connected: 'connected', Disconnected: 'disconnected' };
  const hub = {
    state: state.Connected,
    on: (event, fn) => handlers.set(event, fn),
    onreconnecting: fn => { callbacks.reconnecting = fn; },
    onreconnected: fn => { callbacks.reconnected = fn; },
    onclose: fn => { callbacks.close = fn; },
    invoke: async (method, ...args) => {
      pending.push([method, ...args]);
      return hub.results[method]?.(...args);
    },
    results: { GetQueueState: snapshot },
  };
  class HubConnectionBuilder {
    withUrl() { return this; }
    withAutomaticReconnect() { return this; }
    build() { return hub; }
  }
  const injected = new Module(source, module);
  injected.require = id => id === '@microsoft/signalr'
    ? { HubConnectionBuilder, HubConnectionState: state, HttpTransportType: { LongPolling: 4 } }
    : id === '../components/today' ? { syncToday() {} } : require(id);
  injected._compile(output, source);
  const rendered = [];
  const ignore = () => {};
  const connection = new injected.exports.Connection('/music',
    ignore, ignore, ignore, ignore, ignore, ignore, ignore, ignore, ignore, ignore, ignore, ignore,
    entries => rendered.push(entries.map(entry => entry.actionId)), ignore, ignore, ignore, ignore);
  return { connection, pending, handlers, callbacks, hub, rendered };
}

const entry = actionId => ({ actionId, music: { id: actionId }, enqueuerName: 'Synthetic guest' });
const queue = (revision, ids) => ({ revision, entries: ids.map(entry) });
const append = (revision, actionId) => ({ revision, kind: 'append', actionId, entry: entry(actionId) });
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
async function waitFor(condition) {
  for (let i = 0; i < 100 && !condition(); i++) await delay(5);
  assert.ok(condition(), 'Expected client update');
}

test('ordered deltas preserve identities and a gap starts one snapshot recovery', async () => {
  const reload = deferred();
  let requests = 0;
  const app = mockConnection(() => ++requests === 1 ? queue(2, ['left', 'right']) : reload.promise);
  await app.connection.syncQueue();
  const delta = app.handlers.get('QueueDelta');
  delta(append(3, 'third'));
  delta(append(3, 'third'));
  delta({ revision: 4, kind: 'moveToFront', actionId: 'third' });
  delta({ revision: 5, kind: 'remove', actionId: 'left' });
  assert.deepEqual(app.rendered, [
    ['left', 'right'], ['left', 'right', 'third'], ['third', 'left', 'right'], ['third', 'right'],
  ]);
  delta(append(7, 'fifth'));
  await waitFor(() => requests === 2);
  delta(append(8, 'sixth'));
  assert.equal(requests, 2);
  reload.resolve(queue(8, ['third', 'right', 'fourth', 'fifth', 'sixth']));
  await waitFor(() => app.rendered.length === 5);
  assert.deepEqual(app.rendered.at(-1), ['third', 'right', 'fourth', 'fifth', 'sixth']);
  assert.equal(requests, 2);
});

test('heartbeats recover a lost final delta and reconnect ignores a previous snapshot', async () => {
  let current = queue(12, ['keep']);
  const app = mockConnection(() => current);
  app.hub.results.RequestSetNowPlaying = () => current.revision;
  await app.connection.syncQueue();
  await app.connection.requestSetNowPlaying();
  assert.equal(app.pending.filter(call => call[0] === 'GetQueueState').length, 1);
  current = queue(13, ['keep', 'missed']);
  await app.connection.requestSetNowPlaying();
  await waitFor(() => app.rendered.at(-1)?.includes('missed'));

  const stale = deferred();
  app.hub.results.GetQueueState = () => stale.promise;
  const oldRequest = app.connection.syncQueue();
  app.callbacks.reconnecting();
  current = queue(0, ['keep']);
  app.hub.results.GetQueueState = () => current;
  app.callbacks.reconnected();
  await waitFor(() => app.rendered.at(-1)?.length === 1);
  stale.resolve(queue(999, ['stale']));
  await oldRequest;
  assert.deepEqual(app.rendered.at(-1), ['keep']);
});

test('client admits a bounded playlist batch and serializes submissions in click order', async () => {
  const first = deferred();
  const app = mockConnection(() => queue(0, []));
  app.hub.results.EnqueueMusic = id => id === '0' ? first.promise : undefined;
  const orders = Array.from({ length: 100 }, (_, i) => app.connection.enqueueMusic(String(i), 'fixture'));
  await assert.rejects(app.connection.enqueueMusic('overflow', 'fixture'), /100/);
  assert.deepEqual(app.pending, [['EnqueueMusic', '0', 'fixture']]);
  first.resolve();
  await Promise.all(orders);
  assert.deepEqual(app.pending.map(call => call[1]), Array.from({ length: 100 }, (_, i) => String(i)));
});
