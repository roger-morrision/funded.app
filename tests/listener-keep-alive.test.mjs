import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { startAppListener, PROXY_KEEP_ALIVE_MS } from '../server/listener.mjs';

test('idle connections outlive the proxies that reuse them, so reused sockets are not reset (502)', async t => {
  const server = startAppListener({ port: 0, host: '127.0.0.1', solanaRpcUrl: 'http://127.0.0.1:1',
    env: { FUNDED_LIVE_DATA: 'false' }, handle: (_req, res) => { res.writeHead(200); res.end('ok'); } });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  await once(server, 'listening');
  // cloudflared keeps idle origin connections for 90 s and Caddy for 120 s.
  assert.ok(PROXY_KEEP_ALIVE_MS > 120_000);
  assert.equal(server.keepAliveTimeout, PROXY_KEEP_ALIVE_MS);
  // Slow-header protection is unchanged.
  assert.equal(server.headersTimeout, 10_000);
  assert.equal(server.requestTimeout, 30_000);
});
