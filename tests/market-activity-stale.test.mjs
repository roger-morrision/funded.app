import test from 'node:test';
import assert from 'node:assert/strict';
import { createTokenMarketRoutes } from '../server/routes/token-market.mjs';

const MINT = 'So11111111111111111111111111111111111111112';
const route = (path, method, pattern) => { const match = path.match(pattern); return match && match[1] && method ? match[1] : null; };
const window = { tradeCount: 3, buyCount: 2, sellCount: 1, volumeSol: 1 };

function persisted(ageMs) {
  return { mint: MINT, cluster: 'devnet', source: 'confirmed-pump-trade-events', observedAt: new Date(Date.now() - ageMs).toISOString(),
    activityWindows: { '1h': window, '6h': window, '24h': window }, observedCoverage: 'complete', poolHistoryCoverage: 'complete',
    poolTradeCount24h: 0, volume24hSol: 1, buyVolume24hSol: 0.8, sellVolume24hSol: 0.2, tradeCount24h: 3, buyCount24h: 2, sellCount24h: 1,
    recentTrades: [], coverage: 'complete' };
}

async function request(saved, { allowScan = false } = {}) {
  const sent = [];
  const handle = createTokenMarketRoutes({ route, solanaCluster: 'devnet', solanaRpcUrl: 'http://127.0.0.1:1', env: {},
    respond: (_res, status, data) => sent.push({ status, data }),
    store: { readMarketActivity: async () => saved, writeMarketActivity: async () => {}, chargeRpcRate: async () => allowScan },
    clientKey: () => 'client' });
  await handle({ method: 'GET', socket: {}, headers: {} }, {}, new URL(`https://x.test/api/tokens/${MINT}/market-activity`), 'id');
  return sent[0];
}

test('a rate-limited refresh serves the last confirmed scan marked stale and partial', async () => {
  const reply = await request(persisted(10 * 60_000));
  assert.equal(reply.status, 200);
  assert.equal(reply.data.stale, true);
  assert.equal(reply.data.coverage, 'partial');
  assert.equal(reply.data.volume24hSol, 1);
});

test('a rate-limited refresh with no usable earlier scan still reports 429', async () => {
  assert.equal((await request(null)).status, 429);
  assert.equal((await request(persisted(25 * 60 * 60_000))).status, 429);
});

test('an older confirmed scan is answered at once while a slow new scan runs', async () => {
  let finish;
  const sent = [];
  const handle = createTokenMarketRoutes({ route, solanaCluster: 'devnet', solanaRpcUrl: 'http://127.0.0.1:1', env: {},
    respond: (_res, status, data) => sent.push({ status, data }),
    readMarketActivity: () => new Promise(resolve => { finish = resolve; }),
    makeMarketConnection: () => ({ getGenesisHash: async () => 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' }),
    store: { readMarketActivity: async () => persisted(10 * 60_000), writeMarketActivity: async () => {}, chargeRpcRate: async () => true },
    clientKey: () => 'client' });
  const answered = handle({ method: 'GET', socket: {}, headers: {} }, {}, new URL(`https://x.test/api/tokens/${MINT}/market-activity`), 'id');
  const result = await Promise.race([answered.then(() => 'answered'), new Promise(resolve => setTimeout(() => resolve('waited'), 500))]);
  assert.equal(result, 'answered', 'the visitor does not wait for the queued scan');
  assert.equal(sent[0].status, 200);
  assert.equal(sent[0].data.stale, true);
  finish?.({ ...persisted(0), coverage: 'complete' });
});

test('a current scan is served as is, without the stale marker', async () => {
  const reply = await request(persisted(5_000));
  assert.equal(reply.status, 200);
  assert.equal(reply.data.stale, undefined);
  assert.equal(reply.data.coverage, 'complete');
});
