import assert from 'node:assert/strict';
import {Server} from 'node:http';
import {startApplicationServices} from '../../server/application-services.mjs';
import {processLifecycle} from '../../server/process-lifecycle.mjs';

const mode = process.argv[2];
const release = Promise.withResolvers();
const events = [];
const observers = new Map();
const record = event => { events.push(event); process.send(event); };
async function holdWrite() {
  record('write-held');
  await release.promise;
  record('write-finished');
}
const startupError = Error('startup worker configuration failed');
const noop = {stop() {}, async drain() {}};
const store = {
  async read() {
    return {shareVisits: mode === 'initial-prune' ? {expired: {day: '2000-01-01'}} : {}};
  },
  async update(mutate) {
    const state = {shareVisits: {expired: {day: '2000-01-01'}}};
    mutate(state);
    assert.deepEqual(state.shareVisits, {});
    await holdWrite();
  },
  async close() { record('core-closed'); },
};
const context = {
  store, host: '127.0.0.1', port: 0, handle: () => {},
  solanaCluster: 'mainnet-beta', solanaRpcUrl: 'http://127.0.0.1:1',
  market: noop, status: noop, discovery: noop, tokenCache: noop,
  productMetrics: {...noop, async close() { record('pool-closed'); }},
  logger: {log() {}, error() {}},
  exit(code) {
    assert.equal(code, 0);
    assert.equal(process.listeners('SIGTERM').filter(listener => listener !== observers.get('SIGTERM')).length,
      mode === 'bind-replay' ? 1 : 0);
    record('clean-exit');
    process.disconnect();
  },
  env: {
    FUNDED_LIVE_DATA: 'false',
    FUNDED_OUTFLOW_ALERTS_ENABLED: 'false',
    FUNDED_RPC_GATEWAY_WS_URL: 'ws://127.0.0.1:1',
  },
};
if (mode === 'pre-listener-failure') {
  Object.defineProperty(context, 'preparedTokenConversionRuntime', {get() { throw startupError; }});
  context.market = {...noop, stop() { process.send('rollback-entered'); }};
  void processLifecycle.runRoot({group: 'maintenance', name: 'accepted startup write'}, holdWrite);
}
if (mode === 'bind-replay') {
  const listen = Server.prototype.listen;
  Server.prototype.listen = function(port, host, bound) {
    return listen.call(this, port, host, () => {
      process.emit('SIGTERM');
      assert.equal(processLifecycle.isSealed('worker'), true);
      assert.equal(processLifecycle.isSealed('claim'), false);
      bound();
    });
  };
} else {
  for (const signal of ['SIGTERM', 'SIGINT']) {
    const report = () => process.send({signal, events, sealed: processLifecycle.isSealed('worker'), claimSealed: processLifecycle.isSealed('claim')});
    observers.set(signal, report);
    // Observe native delivery only if a production listener is already present.
    if (process.listenerCount(signal)) process.on(signal, report);
  }
}
process.on('message', message => {
  if (message.signal && !process.emit(message.signal)) observers.get(message.signal)?.();
  if (message.release) release.resolve();
});
try {
  await startApplicationServices(context);
} catch (error) {
  if (mode !== 'pre-listener-failure') throw error;
  assert.equal(error, startupError);
  record('original-error');
  process.disconnect();
}
