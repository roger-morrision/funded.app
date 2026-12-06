import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createLiveHub } from '../server/live/hub.mjs';
import { installLiveData } from '../server/live/install.mjs';

const mint = '11111111111111111111111111111111';
const tokenPath = n => `/api/tokens/${mint.slice(0, -2)}${String(n).padStart(2, '1').replace(/0/g, '2')}/market-activity`;

test('shared topics refresh while every token refresh slot is busy', async () => {
  const hung = [];
  const hub = createLiveHub({ maxConcurrent: 1, maxTokenConcurrent: 2, read: path => path.startsWith('/api/tokens/')
    ? new Promise(resolve => hung.push(resolve)) : Promise.resolve({ status: 200, body: '{"ok":true}' }) });
  for (let n = 1; n <= 6; n++) void hub.load(tokenPath(n));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(hub.stats().lanes.token, { active: 2, queued: 4 });
  const feed = await hub.load('/api/token-chat/feed');
  assert.equal(feed.status, 200, 'the chat feed is not queued behind token scans');
  assert.equal(hub.stats().lanes.global.queued, 0);
  hung.forEach(resolve => resolve({ status: 200, body: '{}' }));
});

test('a cold token topic still being refreshed is answered by its handler instead of a 503', async t => {
  const direct = [];
  const server = createServer();
  const handle = installLiveData({ server, env: {}, coldWaitMs: 300, handle: (req, res) => {
    // The hub's own refresh is stuck; a visitor's request is answered at once.
    if (req.headers['x-live-hub'] === '1') return;
    direct.push(req.url);
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"direct":true}');
  } });
  server.on('request', (req, res) => { void handle(req, res); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const url = `http://127.0.0.1:${server.address().port}`;
  const token = await fetch(url + tokenPath(3));
  assert.equal(token.status, 200);
  assert.deepEqual(await token.json(), { direct: true });
  assert.deepEqual(direct, [tokenPath(3)]);
  const shared = await fetch(url + '/api/token-chat/feed');
  assert.equal(shared.status, 503, 'shared topics keep one refresh for every reader');
  assert.equal(direct.length, 1);
});

test('a cold shared topic whose refresh takes a few seconds is answered, not 503', async t => {
  let reads = 0;
  const server = createServer();
  const handle = installLiveData({ server, env: {}, handle: (req, res) => {
    reads += 1;
    // After an idle spell the shared refresh lane is busy, so this first refresh is slow.
    setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"feed":[]}'); }, 1_900);
  } });
  server.on('request', (req, res) => { void handle(req, res); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const url = `http://127.0.0.1:${server.address().port}/api/token-chat/feed`;
  const answers = await Promise.all([fetch(url), fetch(url), fetch(url)]);
  assert.deepEqual(answers.map(row => row.status), [200, 200, 200]);
  assert.deepEqual(await answers[0].json(), { feed: [] });
  assert.equal(reads, 1, 'every reader shares the one refresh');
});
