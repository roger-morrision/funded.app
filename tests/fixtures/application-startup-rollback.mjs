import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import {createServer} from 'node:net';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {startApplicationServices} from '../../server/application-services.mjs';
import {createProductMetricsStore} from '../../server/product-metrics.mjs';
import {processLifecycle} from '../../server/process-lifecycle.mjs';

const occupied = process.argv[2] === 'occupied-port';
const host = '127.0.0.1';
const holder = createServer();
if (occupied) {
  holder.listen(0, host);
  await once(holder, 'listening');
}

const timers = new Set();
const cancelTimer = globalThis.clearTimeout;
for (const [schedule, cancel] of [['setInterval', 'clearInterval'], ['setTimeout', 'clearTimeout']]) {
  const scheduleTimer = globalThis[schedule];
  const clearTimer = globalThis[cancel];
  globalThis[schedule] = (...args) => {
    const timer = scheduleTimer(...args);
    timers.add(timer);
    return timer;
  };
  globalThis[cancel] = timer => {
    timers.delete(timer);
    clearTimer(timer);
  };
}

const stopped = new Set(), closed = new Set();
const work = Promise.withResolvers(), entered = Promise.withResolvers();
const retained = {};
for (const name of ['market', 'status', 'discovery', 'tokenCache']) {
  retained[name] = {
    stop() {
      stopped.add(name);
      if (name === 'market') throw Error('stop callback failed after stopping');
    },
    async drain() { if (name === 'tokenCache') await work.promise; },
    async close() { closed.add(name); },
  };
}
const productMetrics = createProductMetricsStore(undefined, {
  async query(sql) {
    if (/^INSERT /u.test(sql)) return {rowCount: 1};
    assert.match(sql, /^DELETE FROM product_journey_events/u);
    entered.resolve();
    await work.promise;
    return {rowCount: 0};
  },
  async end() { closed.add('productMetrics'); },
});
let feedStarts = 0;
const store = {read: async () => ({}), async close() { closed.add('core'); }};
const signals = new EventEmitter();
const exits = [];

try {
  const metricsWrite = productMetrics.record({});
  void metricsWrite.catch(() => {});
  await entered.promise;
  const detached = Promise.withResolvers();
  const detachedWork = processLifecycle.runRoot({group: 'operation', name: 'existing detached work'}, () => detached.promise);
  try {
    const startup = startApplicationServices({
      ...retained, productMetrics, store, host, port: holder.address()?.port ?? 0,
      signals, exit: code => exits.push(code),
      solanaCluster: 'mainnet-beta', solanaRpcUrl: 'http://127.0.0.1:1', handle: () => {},
      env: {
        SOLANA_CLUSTER: 'mainnet-beta',
        FUNDED_RPC_GATEWAY_WS_URL: occupied ? 'ws://127.0.0.1:1' : 'https://invalid.example',
        get FUNDED_LIVE_ACCOUNT_RPC_URL() { feedStarts++; return undefined; },
      },
    });
    const rejected = assert.rejects(startup, occupied ? {code: 'EADDRINUSE'} : /Invalid RPC WebSocket target/);
    void rejected.catch(() => {});
    await nextTurn();
    assert.deepEqual([...stopped].sort(), ['discovery', 'market', 'status', 'tokenCache']);
    assert.equal(timers.size, 0, 'rollback cancels worker, maintenance and listener timers');
    assert.equal(feedStarts, 0, 'feed startup requires a valid proxy and bound listener');
    assert.ok(signals.emit('SIGTERM'), 'retain the signal fence until rollback is complete');
    assert.deepEqual([...closed], [], 'keep pools open while accepted work is in flight');
    work.resolve();
    await metricsWrite;
    await nextTurn();
    assert.deepEqual([...closed], [], 'keep pools open until detached process work completes');
    detached.resolve();
    await detachedWork;
    await rejected;
    assert.deepEqual([...closed].sort(), ['core', 'discovery', 'market', 'productMetrics', 'status', 'tokenCache']);
    assert.equal(signals.listenerCount('SIGTERM') + signals.listenerCount('SIGINT'), 0);
    assert.deepEqual(exits, [], 'a signal during rollback must not run competing shutdown');
  } finally {
    work.resolve();
    detached.resolve();
  }
  console.log('startup rollback confirmed');
} finally {
  for (const timer of timers) cancelTimer(timer);
  if (occupied) await new Promise((resolve, reject) => holder.close(error => error ? reject(error) : resolve()));
}
