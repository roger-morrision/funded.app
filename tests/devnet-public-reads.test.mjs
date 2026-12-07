import test from 'node:test';
import assert from 'node:assert/strict';
import { createPageDelivery } from '../server/page-delivery.mjs';
import { createDirectoryRoutes } from '../server/routes/directory.mjs';
import { createMainnetMarketRoutes } from '../server/routes/mainnet-market.mjs';

const MINT = '6zNzvSRKjhD29GnHgWUfY3pBSBztTgpfHSDCpUzi16yi';
const WALLET = '5ThgFz4yFPX6fQ8mdaPjtKXeYYA6RwEMjkC2vaPMA6oi';

function response() {
  const out = { status: 0, headers: {}, body: null };
  return Object.assign(out, { writeHead(status, headers) { out.status = status; out.headers = headers; }, end(body) { out.body = body; } });
}

async function logo(cluster, store) {
  const sent = [];
  const pages = createPageDelivery({ staticRoot: '.', solanaCluster: cluster, store, respond: (_res, status, data) => sent.push({ status, data }) });
  const res = response();
  const handled = await pages.handlePublicMetadata({ method: 'GET' }, res, new URL(`https://x.test/api/tokens/${MINT}/logo`), false);
  return { handled, res, sent };
}

test('a Devnet coin logo is its uploaded artwork', async () => {
  const bytes = Buffer.from('webp');
  const { handled, res } = await logo('devnet', { readMetadataImage: async () => ({ mime: 'image/webp', bytes }), readLaunch: async () => null });
  assert.equal(handled, true);
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'image/webp');
  assert.equal(res.body, bytes);
});

test('a Devnet coin without artwork gets its generated avatar instead of a 404', async () => {
  const { res } = await logo('devnet', { readMetadataImage: async () => null, readLaunch: async () => ({ mint: MINT, symbol: 'TEST7' }) });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'image/svg+xml');
  assert.match(String(res.body), /TEST7/);
  const unknown = await logo('devnet', { readMetadataImage: async () => null, readLaunch: async () => null });
  assert.equal(unknown.res.status, 200);
  assert.match(String(unknown.res.body), /6ZN/);
});

test('Mainnet logos are left to the market-data logo route', async () => {
  const { handled } = await logo('mainnet-beta', { readMetadataImage: async () => assert.fail('no Devnet read'), readLaunch: async () => null });
  assert.equal(handled, false);
});

test('Devnet answers wallet holdings reads instead of falling through to 404', async () => {
  const sent = [];
  const handle = createMainnetMarketRoutes({ solanaCluster: 'devnet', solanaRpcUrl: 'http://127.0.0.1:1', free: {}, tokenCache: null,
    fetchBirdeye: async () => null, readMarketFallback: async () => null, store: {}, clientKey: () => 'c', body: async () => ({}),
    respond: (_res, status, data) => sent.push({ status, data }) });
  const handled = await handle({ method: 'GET' }, {}, new URL(`https://x.test/api/wallets/${WALLET}/holdings`));
  assert.equal(handled, true);
  // The RPC here is unreachable, so the route reports it as unavailable rather than missing.
  assert.equal(sent[0].status, 503);
  assert.equal(await handle({ method: 'GET' }, {}, new URL(`https://x.test/api/tokens/${MINT}/logo`)), false);
});

test('the public token config shares one on-chain read between visitors', async () => {
  let reads = 0, finish;
  const getPrimaryRich = () => { reads += 1; return new Promise(resolve => { finish = resolve; }); };
  const sent = [];
  const handle = createDirectoryRoutes({ store: {}, solanaCluster: 'devnet', route: () => null, solanaRpcUrl: 'http://127.0.0.1:1', getPrimaryRich,
    respond: (_res, status, data) => sent.push({ status, data }) });
  const ask = () => handle({ method: 'GET' }, {}, new URL('https://x.test/api/token-config'));
  const pending = [ask(), ask(), ask()];
  await new Promise(resolve => setImmediate(resolve));
  finish({ cluster: 'devnet', fundedMint: MINT });
  await Promise.all(pending);
  await ask();
  assert.equal(reads, 1);
  assert.deepEqual(sent.map(row => row.status), [200, 200, 200, 200]);
  assert.equal(sent[3].data.fundedMint, MINT);
});

test('a failed token config read is not kept', async () => {
  let reads = 0;
  const sent = [];
  const handle = createDirectoryRoutes({ store: {}, solanaCluster: 'devnet', route: () => null, solanaRpcUrl: 'http://127.0.0.1:1',
    getPrimaryRich: async () => { reads += 1; if (reads === 1) throw new Error('rpc down'); return { cluster: 'devnet', fundedMint: MINT }; },
    respond: (_res, status, data) => sent.push({ status, data }) });
  await handle({ method: 'GET' }, {}, new URL('https://x.test/api/token-config'));
  await handle({ method: 'GET' }, {}, new URL('https://x.test/api/token-config'));
  assert.deepEqual(sent.map(row => row.status), [503, 200]);
});

test('a wallet page is served with its tab title already set', async () => {
  const pages = createPageDelivery({ staticRoot: '.', solanaCluster: 'devnet', store: {}, respond: () => {} });
  const res = response();
  assert.equal(await pages.handlePages({ method: 'GET' }, res, new URL(`https://x.test/wallet/${WALLET}`)), true);
  assert.equal(res.status, 200);
  assert.match(String(res.body), /<title>Wallet · richpad\.fun<\/title>/);
  assert.equal(String(res.body).match(/<title>/g).length, 1);
});
