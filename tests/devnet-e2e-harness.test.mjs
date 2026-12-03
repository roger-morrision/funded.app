import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@solana/web3.js';
import { DEVNET_GENESIS_HASH, PROGRAM_DATA_SHA256, PROGRAM_ID, LIVE_ENV, LIVE_VALUE } from '../scripts/devnet-e2e/config.mjs';
import { assertLiveAllowed, LiveGuardError } from '../scripts/devnet-e2e/guard.mjs';
import { createBudget, BudgetError } from '../scripts/devnet-e2e/budget.mjs';
import { createWalletManager } from '../scripts/devnet-e2e/wallets.mjs';
import { createApi, DryRunWriteError } from '../scripts/devnet-e2e/api.mjs';
import { createContext, runFlows } from '../scripts/devnet-e2e/harness.mjs';
import { defineFlow, FlowBlockedError, FlowScheduledError } from '../scripts/devnet-e2e/flow.mjs';
import { pollSettings } from '../scripts/devnet-e2e/poll.mjs';
import { FLOWS, selectFlows } from '../scripts/devnet-e2e/flows/index.mjs';
import { acceptanceSummary } from '../scripts/devnet-e2e/run.mjs';

const healthBody = { ok: true, launchPolicy: { cluster: 'devnet', feeRouterProgramId: PROGRAM_ID, burnUsdTargets: { pro: 150 } } };
function fakeFetch(calls) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    return { ok: true, status: 200, json: async () => (String(url).endsWith('/api/health') ? healthBody : { ready: true, hash: 'h', cluster: 'devnet', data: undefined }) };
  };
}
function fakeChain({ genesis = DEVNET_GENESIS_HASH, sha = PROGRAM_DATA_SHA256, balance = 1_000_000_000 } = {}) {
  const transfers = [];
  return { transfers, connection: { getGenesisHash: async () => genesis },
    genesisHash: async () => genesis, programDataSha256: async () => sha, balance: async () => balance, rentFloor: async () => 890_880,
    transfer: async (from, to, lamports) => { transfers.push({ from: from.publicKey.toBase58(), to: to.toBase58(), lamports: BigInt(lamports) }); return `sig${transfers.length}`; } };
}
const liveEnv = out => ({ [LIVE_ENV]: LIVE_VALUE, FUNDED_E2E_FUNDER_KEY_FILE: 'funder.key', FUNDED_E2E_OUT_DIR: out });

test('dry run reads only: no POST, no files, all 14 flows planned', async () => {
  const out = await mkdtemp(join(tmpdir(), 'e2e-dry-'));
  const calls = [];
  const chain = fakeChain();
  const ctx = await createContext({ env: { FUNDED_E2E_OUT_DIR: join(out, 'results') }, live: false, fetchImpl: fakeFetch(calls), connection: chain.connection, chain });
  const report = await runFlows({ flows: FLOWS, ctx });
  assert.equal(report.length, 14);
  assert.equal(FLOWS.length, 14);
  assert(calls.every(call => call.method === 'GET'));
  assert.deepEqual(chain.transfers, []);
  assert.deepEqual(await readdir(out), []);
  await rm(out, { recursive: true });
});

test('dry-run API client refuses every POST and records the attempt', async () => {
  const calls = [];
  const api = createApi({ origin: 'https://example.test', fetchImpl: fakeFetch(calls), dryRun: true });
  await assert.rejects(api.post('/api/launches', {}), DryRunWriteError);
  assert.deepEqual(calls, []);
  assert.deepEqual(api.blockedWrites(), ['/api/launches']);
});

test('live guard refuses without the env var and on a non-Devnet genesis', async () => {
  await assert.rejects(assertLiveAllowed({ env: {}, connection: fakeChain().connection }), LiveGuardError);
  await assert.rejects(assertLiveAllowed({ env: { [LIVE_ENV]: 'true' }, connection: fakeChain().connection }), LiveGuardError);
  await assert.rejects(assertLiveAllowed({ env: { [LIVE_ENV]: LIVE_VALUE }, connection: fakeChain({ genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' }).connection }), LiveGuardError);
  assert.deepEqual(await assertLiveAllowed({ env: { [LIVE_ENV]: LIVE_VALUE }, connection: fakeChain().connection }), { genesis: DEVNET_GENESIS_HASH });
  const chain = fakeChain();
  await assert.rejects(createContext({ env: { FUNDED_E2E_FUNDER_KEY_FILE: 'x' }, live: true, connection: chain.connection, chain, readKeyImpl: async () => { throw new Error('key must not be read'); } }), LiveGuardError);
});

test('budget cap is enforced and a refused funding sends nothing', async () => {
  const budget = createBudget({ capLamports: 100n });
  budget.reserve('a', 60n);
  assert.throws(() => budget.reserve('b', 50n), BudgetError);
  assert.equal(budget.summary().committedLamports, '60');
  const chain = fakeChain();
  const funder = Keypair.generate();
  const wallets = createWalletManager({ chain, funder, budget });
  wallets.create('w');
  await assert.rejects(wallets.fund('c', 'w', 50n), BudgetError);
  assert.deepEqual(chain.transfers, []);
});

test('wallet cleanup refunds the funder even when a flow fails', async () => {
  const out = await mkdtemp(join(tmpdir(), 'e2e-live-'));
  const chain = fakeChain();
  const funder = Keypair.generate();
  const ctx = await createContext({ env: liveEnv(join(out, 'r')), live: true, fetchImpl: fakeFetch([]), connection: chain.connection, chain, readKeyImpl: async () => funder });
  const failing = defineFlow({ id: 'failing', status: 'complete', run: async c => { c.wallets.create('t'); await c.wallets.fund('failing', 't', 5_000_000n); throw new Error('boom'); }, verify: async () => ({}) });
  const report = await runFlows({ flows: [failing], ctx });
  assert.equal(report[0].outcome, 'failed');
  const cleanup = report.at(-1);
  assert.equal(cleanup.id, 'cleanup');
  assert.deepEqual(cleanup.refundFailures, []);
  const refund = chain.transfers.find(t => t.to === funder.publicKey.toBase58());
  assert(refund && refund.lamports === 1_000_000_000n - 890_880n - 5_000n);
  await rm(out, { recursive: true });
});

test('blocked flows never fund wallets in live mode, and unknown flow ids are rejected', async () => {
  const out = await mkdtemp(join(tmpdir(), 'e2e-blocked-'));
  const chain = fakeChain();
  const ctx = await createContext({ env: liveEnv(join(out, 'r')), live: true, fetchImpl: fakeFetch([]), connection: chain.connection, chain, readKeyImpl: async () => Keypair.generate() });
  const report = await runFlows({ flows: selectFlows('x-payout,community-claim,admin-operations-withdrawal'), ctx });
  assert.deepEqual(report.slice(0, 3).map(r => r.outcome), ['blocked', 'blocked', 'blocked']);
  assert.deepEqual(chain.transfers, []);
  assert.throws(() => selectFlows('nope'), /Unknown flows/);
  await rm(out, { recursive: true });
});

test('live acceptance refuses empty, blocked, skipped, scheduled, partial and failed cleanup reports', () => {
  const cleanup = {id:'cleanup', refundFailures:[]};
  assert.equal(acceptanceSummary([], {live:true}).accepted, false);
  for (const outcome of ['blocked', 'skipped', 'scheduled', 'partial', 'failed']) {
    const summary = acceptanceSummary([{id:'flow', outcome}, cleanup], {live:true});
    assert.equal(summary.accepted, false);
    assert.equal(summary.exitCode, 1);
  }
  assert.equal(acceptanceSummary([{id:'flow', outcome:'passed'}], {live:true}).accepted, false);
  assert.equal(acceptanceSummary([{id:'flow', outcome:'passed'}, {id:'cleanup', refundFailures:[{label:'payer'}]}], {live:true}).accepted, false);
  assert.equal(acceptanceSummary([{id:'flow', outcome:'passed'}, cleanup], {live:true}).accepted, true);
  assert.equal(acceptanceSummary([], {live:false}).status, 'dry-run');
  assert.equal(acceptanceSummary([], {live:false}).accepted, false);
});

test('successful observation-only flow remains partial in live mode', async () => {
  const out = await mkdtemp(join(tmpdir(), 'e2e-observation-'));
  try {
    const chain = fakeChain();
    const ctx = await createContext({env:liveEnv(out), live:true, fetchImpl:fakeFetch([]),
      connection:chain.connection, chain, readKeyImpl:async () => Keypair.generate()});
    const flow = defineFlow({id:'observe', status:'partial', run:async () => ({}), verify:async () => ({observed:true})});
    const report = await runFlows({flows:[flow], ctx});
    assert.equal(report[0].outcome, 'partial');
    assert.equal(acceptanceSummary(report, {live:true}).accepted, false);
    assert.deepEqual(chain.transfers, []);
  } finally { await rm(out, {recursive:true}); }
});

function pollCtx(responses, env = {}) {
  let t = 0; const sleeps = [];
  const queue = Object.fromEntries(Object.entries(responses).map(([k, v]) => [k, v.slice()]));
  const api = { get: async path => { const q = queue[path]; const v = q.length > 1 ? q.shift() : q[0]; return { ok: true, status: 200, data: v }; } };
  return { env: { FUNDED_E2E_POLL_TIMEOUT_MS: '60000', FUNDED_E2E_POLL_INTERVAL_MS: '10000', ...env }, api, state: {}, sleeps,
    now: () => t, sleep: async ms => { sleeps.push(ms); t += ms; } };
}
const MINT = Keypair.generate().publicKey.toBase58();
const activity = paid => ({ overview: { receivers: [{ id: 'holders', allocatedLamports: '100', confirmedPaidLamports: paid }] } });

test('holder-rewards polls until paid and a paid schedule exists, and schedules on timeout', async () => {
  const flow = FLOWS.find(f => f.id === 'holder-rewards');
  const sched = status => ({ schedules: [{ mint: MINT, kind: 'holder', status, paidCount: status === 'paid' ? 2 : 0, recipientCount: 2, totalAmount: '100' }] });
  const ctx = pollCtx({ [`/api/tokens/${MINT}/fee-activity`]: [activity('0'), activity('100')], '/api/rewards/automatic': [sched('prepared'), sched('paid')] });
  const out = await flow.verify(ctx, { mint: MINT });
  assert.equal(out.paid, '100');
  assert.equal(ctx.sleeps.length, 1);
  const stuck = pollCtx({ [`/api/tokens/${MINT}/fee-activity`]: [activity('0')], '/api/rewards/automatic': [sched('prepared')] }, { FUNDED_E2E_POLL_TIMEOUT_MS: '30000' });
  await assert.rejects(flow.verify(stuck, { mint: MINT }), FlowScheduledError);
  const blocked = pollCtx({ [`/api/tokens/${MINT}/fee-activity`]: [activity('0')], '/api/rewards/automatic': [sched('blocked')] });
  await assert.rejects(flow.verify(blocked, { mint: MINT }), FlowBlockedError);
});

test('daily-bonus polls the worker-paid snapshot, never POSTs, and blocks when payout is disabled', async () => {
  const flow = FLOWS.find(f => f.id === 'daily-bonus');
  const snap = payments => ({ day: 'd1', status: 'snapshotted', sources: [{ mint: MINT, status: 'paid', payments }] });
  const body = (snapshots, extra = {}) => ({ payoutEnabled: true, worker: { status: 'active' }, snapshots, ...extra });
  const good = pollCtx({ '/api/daily-bonus': [body([]), body([snap({ w: { finalized: true, balanceDeltaVerified: true } })])] });
  const out = await flow.verify(good, { keys: [], mint: MINT });
  assert.equal(out.paidSources[0].payments, 1);
  const unverified = pollCtx({ '/api/daily-bonus': [body([snap({ w: { finalized: true } })])] }, { FUNDED_E2E_POLL_TIMEOUT_MS: '20000' });
  await assert.rejects(flow.verify(unverified, { keys: [], mint: MINT }), FlowScheduledError);
  await assert.rejects(flow.verify(pollCtx({ '/api/daily-bonus': [body([], { payoutEnabled: false })] }), { keys: [], mint: MINT }), FlowBlockedError);
});

test('poll settings are bounded', () => {
  assert.throws(() => pollSettings({ FUNDED_E2E_POLL_TIMEOUT_MS: '999999999' }), /must be between/);
  assert.equal(pollSettings({}).timeoutMs, 12 * 60_000);
});

test('a failed live flow retains every remaining requested case as blocked without invoking it',async()=>{
  const out=await mkdtemp(join(tmpdir(),'e2e-stop-'));
  try{
    const chain=fakeChain();let laterCalls=0;
    const ctx=await createContext({env:liveEnv(out),live:true,fetchImpl:fakeFetch([]),
      connection:chain.connection,chain,readKeyImpl:async()=>Keypair.generate()});
    const bad=defineFlow({id:'bad',status:'complete',run:async()=>{throw Error('stop');},verify:async()=>({})});
    const later=id=>defineFlow({id,status:'complete',run:async()=>{laterCalls++;return{};},verify:async()=>({})});
    const report=await runFlows({flows:[bad,later('second'),later('third')],ctx});
    assert.deepEqual(report.map(row=>[row.id,row.outcome]),[['bad','failed'],['second','blocked'],['third','blocked'],['cleanup',undefined]]);
    assert.equal(laterCalls,0);assert.deepEqual(chain.transfers,[]);
    assert.equal(acceptanceSummary(report,{live:true}).accepted,false);
  }finally{await rm(out,{recursive:true});}
});
