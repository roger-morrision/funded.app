import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../server/financial-recovery.mjs', import.meta.url));
const devnet = { FUNDED_FINANCIAL_RECOVERY_HOLD: 'true', SOLANA_CLUSTER: 'devnet', VITE_SOLANA_CLUSTER: 'devnet' };
const syntheticEnv = { ...devnet, HOST: '127.0.0.1', PORT: '0', FUNDED_BUILD_ID: 'fixture-build' };
const signalPreload = `data:text/javascript,${encodeURIComponent(`
  process.on('message', signal => {
    if (signal !== 'SIGTERM' && signal !== 'SIGINT') return;
    process.emit(signal, signal);
    process.disconnect();
  });
`)}`;

function launch(t, env, { emulateSignals = false } = {}) {
  const args = emulateSignals ? ['--import', signalPreload, entry] : [entry];
  const stdio = emulateSignals ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'];
  const child = spawn(process.execPath, args, { env, stdio, windowsHide: true });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', chunk => stdout.push(chunk));
  child.stderr.on('data', chunk => stderr.push(chunk));
  return { child, closed: once(child, 'close'), output: () => Buffer.concat(stdout).toString(),
    errors: () => Buffer.concat(stderr).toString() };
}

async function fixture(t, env = syntheticEnv) {
  const { createFinancialRecovery } = await import('../server/financial-recovery.mjs');
  const hold = createFinancialRecovery({ env });
  const listening = once(hold.server, 'listening');
  hold.server.listen(0, '127.0.0.1');
  await listening;
  t.after(() => hold.close());
  return { ...hold, port: hold.server.address().port };
}

async function wire(port, request) {
  const socket = createConnection({ host: '127.0.0.1', port });
  const parts = [];
  socket.on('data', chunk => parts.push(chunk));
  socket.setTimeout(3000, () => socket.destroy(new Error('HTTP connection did not close')));
  await once(socket, 'connect');
  socket.write(request);
  await once(socket, 'close');
  return Buffer.concat(parts).toString();
}

function assertRejected(response) {
  assert.match(response, /^HTTP\/1\.1 503 /);
  assert.match(response, /\r\nconnection: close\r\n/i);
  assert.match(response, /\r\ncache-control: no-store\r\n/i);
  assert.match(response, /\r\nretry-after: \d+\r\n/i);
  assert.doesNotMatch(response, /HTTP\/1\.1 (?:100|101|200) /);
}

test('CLI refuses absent or nonliteral opt-in and missing, wrong or conflicting clusters before listening', { timeout: 8000 }, async t => {
  const attempts = [
    { SOLANA_CLUSTER: 'devnet', VITE_SOLANA_CLUSTER: 'devnet' },
    { ...devnet, FUNDED_FINANCIAL_RECOVERY_HOLD: 'TRUE' },
    { ...devnet, FUNDED_FINANCIAL_RECOVERY_HOLD: 'true ' },
    { FUNDED_FINANCIAL_RECOVERY_HOLD: 'true' },
    { ...devnet, SOLANA_CLUSTER: undefined },
    { ...devnet, VITE_SOLANA_CLUSTER: undefined },
    { ...devnet, SOLANA_CLUSTER: 'mainnet-beta' },
    { ...devnet, VITE_SOLANA_CLUSTER: 'mainnet-beta' },
    { ...devnet, SOLANA_CLUSTER: '' },
    { ...devnet, SOLANA_CLUSTER: 'DEVNET' },
  ];
  await Promise.all(attempts.map(async env => {
    const { closed, output, errors } = launch(t, { ...env, PORT: '0' });
    assert.deepEqual(await closed, [1, null]);
    assert.equal(output(), '');
    assert.match(errors(), /financial_recovery_startup_refused/);
  }));
});

test('only the public hold identity and unavailable financial status are exposed', async t => {
  const marker = 'unrelated-synthetic-fixture-value';
  const env = new Proxy(syntheticEnv, {
    get(target, key) {
      assert.ok(['FUNDED_FINANCIAL_RECOVERY_HOLD', 'SOLANA_CLUSTER', 'VITE_SOLANA_CLUSTER', 'FUNDED_BUILD_ID', 'PORT', 'HOST'].includes(key), String(key));
      return target[key];
    },
    ownKeys: () => assert.fail(`The environment must not be enumerated: ${marker}`),
  });
  const { port } = await fixture(t, env);
  for (const [path, status] of Object.entries({ '/api/health': 200, '/api/status': 200,
    '/api/readiness': 503, '/api/v3-launch-config': 200 })) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    assert.equal(response.status, status, path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.equal(body.financialRecoveryHold, true);
    assert.equal(body.financialAdmission, false);
    assert.equal(body.settlementVerified, false);
    assert.equal(body.ready, false);
    assert.equal(body.programReady, false);
    assert.equal(body.cluster, 'devnet');
    assert.equal(body.build, 'fixture-build');
    if (path === '/api/health') assert.equal(body.ok, true);
    const head = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'HEAD' });
    assert.equal(head.status, status, path);
    assert.equal(await head.text(), '');
    assert.equal(head.headers.get('content-length'), response.headers.get('content-length'));
  }
  const root = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(root.status, 200);
  assert.match(root.headers.get('content-type'), /^text\/plain/);
  assert.match(await root.text(), /financial recovery hold/i);
  const rootHead = await fetch(`http://127.0.0.1:${port}/`, { method: 'HEAD' });
  assert.equal(rootHead.status, 200);
  assert.equal(await rootHead.text(), '');
});

test('writes, proxy, callbacks, noncanonical targets, upgrades, tunnels and bodies fail closed', async t => {
  const { port } = await fixture(t);
  const requests = [
    'POST /api/health HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n',
    'POST /api/rpc HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n{}',
    'GET /api/x/oauth/callback?code=fixture HTTP/1.1\r\nHost: localhost\r\n\r\n',
    'GET /api/health?next=fixture HTTP/1.1\r\nHost: localhost\r\n\r\n',
    'GET http://localhost/api/health HTTP/1.1\r\nHost: localhost\r\n\r\n',
    'GET /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
    'GET /api/health HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\n\r\n',
    'CONNECT localhost:443 HTTP/1.1\r\nHost: localhost\r\n\r\n',
    'GET /api/health HTTP/1.1\r\nHost: localhost\r\nContent-Length: 99\r\n\r\n',
    'GET /api/health HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\n\r\n',
    'GET /api/health HTTP/1.1\r\nHost: localhost\r\nContent-Length: 1\r\nExpect: 100-continue\r\n\r\n',
    'GET /api/health HTTP/1.1\r\nHost: localhost\r\nExpect: other\r\n\r\n',
  ];
  const allowed = 'GET /api/health HTTP/1.1\r\nHost: localhost\r\n\r\n';
  for (const request of [...requests, requests[0] + allowed]) assertRejected(await wire(port, request));
});

test('close seals admission, preserves an accepted response and closes a partial HTTP connection', async t => {
  const { server, close, port } = await fixture(t);
  const partial = createConnection({ host: '127.0.0.1', port });
  t.after(() => partial.destroy());
  await once(partial, 'connect');
  const partialClosed = once(partial, 'close');
  partial.write('GET /api/health HTTP/1.1\r\n');

  let shutdown;
  server.once('request', () => { shutdown = close(); });
  const response = await wire(port, 'GET /api/health HTTP/1.1\r\nHost: localhost\r\n\r\n');
  assert.match(response, /^HTTP\/1\.1 200 /);
  assert.match(response, /"financialAdmission":false/);
  assert.equal(close(), shutdown);
  await shutdown;
  await partialClosed;
  assert.equal(server.listening, false);
});

test('SIGTERM and SIGINT close the standalone CLI with recovery events only', { timeout: 10000 }, async t => {
  const emulateSignals = process.platform === 'win32';
  for (const signal of ['SIGTERM', 'SIGINT']) {
    const { child, closed, output, errors } = launch(t, syntheticEnv, { emulateSignals });
    const event = await new Promise(resolve => {
      const capture = () => {
        if (!output().includes('\n')) return;
        child.stdout.off('data', capture);
        resolve(JSON.parse(output().split('\n')[0]));
      };
      child.stdout.on('data', capture);
    });
    assert.equal(event.event, 'financial_recovery_listening');
    const response = await fetch(`http://127.0.0.1:${event.port}/api/health`);
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    const partial = createConnection({ host: '127.0.0.1', port: event.port });
    t.after(() => partial.destroy());
    await once(partial, 'connect');
    const partialClosed = once(partial, 'close');
    partial.write('GET /api/health HTTP/1.1\r\n');
    if (emulateSignals) child.send(signal);
    else child.kill(signal);
    const [exit] = await Promise.all([closed, partialClosed]);
    assert.deepEqual(exit, [0, null]);
    assert.match(output(), new RegExp(`financial_recovery_http_closing[^\n]+${signal}`));
    assert.match(output(), /financial_recovery_http_closed/);
    assert.doesNotMatch(`${output()}${errors()}`, /reward_ledger_drained/);
    assert.equal(errors(), '');
  }
});
