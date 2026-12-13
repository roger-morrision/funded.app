import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Keypair } from '@solana/web3.js';
import { createLiveUsdBonusReader } from '../server/daily-bonus-live.mjs';
import { abortableBonusReads } from '../server/daily-bonus-read-scope.mjs';
import { createCommunityTradeReader } from '../server/community-trade-metrics.mjs';
import { createCalloutMarketReader } from '../server/callout-market.mjs';
import { processLifecycle } from '../server/process-lifecycle.mjs';
import { createHeliusBonusPriceReader } from '../server/daily-bonus-helius-price.mjs';
import { createDailyBonusService } from '../server/daily-bonus-service.mjs';
import { completeFinalizedEventReceipt } from '../server/finalized-event-receipt.mjs';
import { assertRpcNetwork, SOLANA_GENESIS } from '../solana-network.js';

function observeHttpDrain() {
  let drained = false;
  const drain = processLifecycle.drain(['http']).then(() => { drained = true; });
  return { drain, get drained() { return drained; } };
}

test('the server retains the raw genesis request after the shared network identity timeout', async () => {
  const { promise: genesis, resolve } = Promise.withResolvers();
  const network = processLifecycle.runRoot({ group:'http', name:'fixture-network' }, () =>
    assertRpcNetwork({ getGenesisHash:() => genesis }, 'devnet', { timeoutMs:5 }));
  try {
    await assert.rejects(network, /Network identity check timed out/);
    const ownership = observeHttpDrain();
    await new Promise(setImmediate);
    assert.equal(ownership.drained, false);
    resolve(SOLANA_GENESIS.devnet);
    await ownership.drain;
  } finally {
    resolve(SOLANA_GENESIS.devnet);
    await processLifecycle.drain(['http']);
  }
});

const incompleteReceipt = {
  slot:100, blockTime:1_728_000_000,
  transaction:{ signatures:['fixture-signature'] },
  meta:{ err:null, logMessages:['Log truncated'] },
};

test('a receipt verification timeout retains an outstanding alternate finalized read', async () => {
  const { promise: raw, resolve } = Promise.withResolvers();
  let signal, reads = 0;
  const complete = { ...incompleteReceipt, meta:{ ...incompleteReceipt.meta, logMessages:[] } };
  const receipt = processLifecycle.runRoot({ group:'http', name:'fixture-receipt' }, () =>
    completeFinalizedEventReceipt({
      transaction:incompleteReceipt, signature:'fixture-signature', rpcUrl:'https://unused.invalid', timeoutMs:5,
      connection:{ getGenesisHash:async () => SOLANA_GENESIS.devnet },
      connectionFactory:(_url, scope) => {
        signal = scope;
        return { getGenesisHash:async () => SOLANA_GENESIS.devnet, getTransaction:() => { reads++; return raw; } };
      },
    }));
  try {
    await assert.rejects(receipt, /Complete receipt verification timed out/);
    assert.equal(signal.aborted, true);
    assert.equal(reads, 1);
    const ownership = observeHttpDrain();
    await new Promise(setImmediate);
    assert.equal(ownership.drained, false);
    resolve(complete);
    await ownership.drain;
    assert.equal(reads, 1);
  } finally {
    resolve(complete);
    await processLifecycle.drain(['http']);
  }
});

test('a failed primary receipt identity check retains the parallel alternate genesis request', async () => {
  const { promise: genesis, resolve } = Promise.withResolvers();
  const receipt = processLifecycle.runRoot({ group:'http', name:'fixture-receipt-network' }, () =>
    completeFinalizedEventReceipt({
      transaction:incompleteReceipt, signature:'fixture-signature', rpcUrl:'https://unused.invalid',
      connection:{ getGenesisHash:async () => { throw Error('Fixture primary genesis failed'); } },
      connectionFactory:() => ({
        getGenesisHash:() => genesis, getTransaction:() => assert.fail('Unverified receipt network'),
      }),
    }));
  try {
    await assert.rejects(receipt, /Fixture primary genesis failed/);
    const ownership = observeHttpDrain();
    await new Promise(setImmediate);
    assert.equal(ownership.drained, false);
    resolve(SOLANA_GENESIS.devnet);
    await ownership.drain;
  } finally {
    resolve(SOLANA_GENESIS.devnet);
    await processLifecycle.drain(['http']);
  }
});

test('a cancelled historical price read retains an actual provider fetch without issuing a follow-on request', async () => {
  const { promise: provider, resolve: releaseProvider } = Promise.withResolvers();
  const { promise: started, resolve: signalStarted } = Promise.withResolvers();
  const controller = new AbortController();
  let calls = 0;
  const read = createHeliusBonusPriceReader({
    rpcUrl:'https://mainnet.helius-rpc.com/?api-key=fixture', minIntervalMs:1,
    fetchImpl:() => { calls++; signalStarted(); return provider; },
  });
  const request = processLifecycle.runRoot({ group:'http', name:'fixture-price' }, () =>
    read({ asset:'SOL', beforeTime:1_796_126_400, signal:controller.signal }));
  try {
    await started;
    controller.abort(new Error('Fixture price cancellation'));
    await assert.rejects(request, /Fixture price cancellation/);
    const ownership = observeHttpDrain();
    await new Promise(setImmediate);
    assert.equal(ownership.drained, false);
    releaseProvider(Response.json({ result:'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' }));
    await ownership.drain;
    assert.equal(calls, 1);
  } finally {
    releaseProvider(Response.json({ result:null }));
    await processLifecycle.drain(['http']);
  }
});

test('a timed-out Daily Bonus preview retains the actual evidence and provider read', async () => {
  const start = 1_728_000_000;
  const { promise: provider, resolve: releaseProvider } = Promise.withResolvers();
  let abortSignal;
  const connection = { getSlot:() => provider };
  const read = createLiveUsdBonusReader({
    connection, programId:'fixture-program', cluster:'devnet', schedule:{ periodSeconds:86400 },
    now:() => start+100, maxReadMs:5,
    readEvidence:async ({ signal }) => {
      abortSignal = signal;
      await abortableBonusReads(connection, signal).getSlot();
      return { complete:false, reason:'fixture' };
    },
  });
  try {
    const response = await processLifecycle.runRoot({ group:'http', name:'fixture-preview' }, () =>
      read({}, start, start+86400));
    assert.equal(response.status, 'awaiting-finalized');
    await delay(15);
    assert.equal(abortSignal.aborted, true);
    assert.equal(read({}, start, start+86400).status, 'indexing');
    const ownership = observeHttpDrain();
    await new Promise(setImmediate);
    assert.equal(ownership.drained, false);
    releaseProvider(100);
    await ownership.drain;
    assert.equal(read({}, start, start+86400).status, 'indexing');
  } finally {
    releaseProvider(100);
    await processLifecycle.drain(['http']);
  }
});

test('the Daily Bonus dashboard can time out its pool response while retaining the raw pool read', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const { promise: pool, resolve: releasePool } = Promise.withResolvers();
  const { promise: started, resolve: signalStarted } = Promise.withResolvers();
  const service = createDailyBonusService({
    cluster:'devnet', programId:Keypair.generate().publicKey.toBase58(),
    authority:Keypair.generate(), connection:{}, now:() => 1_728_000_100,
    store:{ read:async () => ({}) }, rewardStore:{ read:async () => ({}) },
    chainFactory:() => ({}), poolTimeoutMs:5,
    readPool:async ({ signal }) => { signalStarted(signal); return pool; },
  });
  try {
    const dashboard = processLifecycle.runRoot({ group:'http', name:'fixture-dashboard' }, () => service.dashboard({}));
    const signal = await started;
    t.mock.timers.tick(5);
    assert.equal((await dashboard).pool.status, 'unavailable');
    assert.equal(signal.aborted, true);
    const ownership = observeHttpDrain();
    await new Promise(setImmediate);
    assert.equal(ownership.drained, false);
    releasePool({ status:'fixture-late' });
    await ownership.drain;
    assert.equal((await service.dashboard({})).pool.status, 'unavailable');
  } finally {
    releasePool({ status:'fixture-late' });
    await processLifecycle.drain(['http']);
  }
});

test('community trade history and its background market refresh outlive the response wait', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const wallet = Keypair.generate().publicKey.toBase58();
  const mint = Keypair.generate().publicKey.toBase58();
  const { promise: history, resolve: releaseHistory } = Promise.withResolvers();
  const { promise: market, resolve: releaseMarket } = Promise.withResolvers();
  const read = createCommunityTradeReader({
    rpcUrl:'https://unused.invalid', cluster:'devnet',
    makeConnection:() => ({ getParsedTokenAccountsByOwner:async () => ({ value:[] }) }),
    readHistory:() => history,
    readMarketCaps:createCalloutMarketReader({ getConnection:() => ({ getMultipleAccountsInfo:() => market }) }),
  });
  const rows = [{ id:'fixture-post', author:wallet, mint, callout:true }];
  try {
    const response = processLifecycle.runRoot({ group:'http', name:'fixture-community-feed' }, () => read(rows));
    t.mock.timers.tick(1200);
    assert.deepEqual(await response, { 'fixture-post':null });
    const ownership = observeHttpDrain();
    await new Promise(setImmediate);
    assert.equal(ownership.drained, false);
    releaseHistory({ wallet, cluster:'devnet', source:'finalized-wallet-pump-trades', coverage:'complete', trades:[] });
    await new Promise(setImmediate);
    t.mock.timers.tick(1200);
    await new Promise(setImmediate);
    assert.equal(ownership.drained, false);
    releaseMarket([]);
    await ownership.drain;
    assert.equal((await read(rows))['fixture-post'].purchasedSol, 0);
  } finally {
    releaseHistory(null);
    releaseMarket([]);
    await processLifecycle.drain(['http']);
  }
});
