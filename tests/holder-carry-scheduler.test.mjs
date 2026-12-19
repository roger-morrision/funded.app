import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { createRewardScheduler } from '../server/reward-scheduler.mjs';

const key = n => Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey.toBase58();
const MINT = key(1), BIG = key(2), SMALL = key(3), P = 3600;
const program = { mint:MINT, enabled:true, kind:'holder', asset:'SOL', sampleIntervalSeconds:300, periodSeconds:P,
  payoutDelaySeconds:60, activatedAt:0, firstPeriodStart:P, excludedWallets:[] };

function memoryStore(state) {
  return {
    read:async () => structuredClone(state),
    transaction:async fn => structuredClone(await fn(state)),
  };
}
const snapshots = (from, to, balances) => {
  const rows = [];
  for (let at = from; at <= to; at += 300)
    rows.push({ at, slot:at, finalized:true, accounts:Object.entries(balances).map(([wallet, balance]) => ({ wallet, account:`ata-${wallet}`, balance:String(balance) })) });
  return rows;
};
const pool = (id, fundedAt) => ({ id, status:'available', mint:MINT, asset:'SOL', fundedAt, amount:'10300000', balanceDeltaVerified:true });

async function run(env, fn) {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try { return await fn(); } finally { for (const key of Object.keys(env)) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
}

test('scheduler holds a small holder share and pays it with that holder\'s later share', () => run({ FUNDED_HOLDER_CARRY_FORWARD:'true' }, async () => {
  // Period 1: big 1,000,000 units, small 30,000 -> small gets 300,000 lamports (< 0.001 SOL).
  // Period 2: small grows to 100,000, so its share plus the carried 300,000 reaches 0.001 SOL and is paid.
  const state = { programs:{ [MINT]:program }, schedules:{}, rewardPools:{ p1:pool('p1', P + 100) },
    holderSnapshots:{ [MINT]:snapshots(P, 2 * P, { [BIG]:1000000, [SMALL]:30000 }) } };
  const store = memoryStore(state);
  const scheduler = createRewardScheduler({ store, indexer:{ capture:async () => null }, chain:{ cluster:'devnet' }, cluster:'devnet', captureSnapshots:false });
  await scheduler.prepare(2 * P + 1);
  const first = Object.values(state.schedules).find(row => row.periodStart === P);
  assert.deepEqual(first.manifest.leaves.map(leaf => leaf.recipient), [BIG]);
  assert.deepEqual(first.carry.out, { [SMALL]:'300000' });
  assert.equal(BigInt(first.manifest.totalAmount) + BigInt(first.remainderAmount), 10_300_000n, 'pool is conserved');

  state.rewardPools.p2 = pool('p2', 2 * P + 100);
  state.holderSnapshots[MINT].push(...snapshots(2 * P + 300, 3 * P, { [BIG]:1000000, [SMALL]:100000 }));
  await scheduler.prepare(3 * P + 1);
  const second = Object.values(state.schedules).find(row => row.periodStart === 2 * P);
  const small = second.manifest.leaves.find(leaf => leaf.recipient === SMALL);
  assert(BigInt(small.amount) >= 1_000_000n && BigInt(small.amount) - 300_000n < 1_000_000n,
    'paid this period\'s share plus the carried 300,000');
  assert.deepEqual(second.carry.in, { [SMALL]:[{ scheduleId:first.id, amount:'300000' }] });
  assert.equal(state.schedules[first.id].carry.consumed[SMALL], second.id);
  assert.equal(BigInt(second.manifest.totalAmount) + BigInt(second.remainderAmount), 10_300_000n + 300_000n,
    'second pool plus the carried share is conserved');
}));

test('without the setting the scheduler pays every share as before', () => run({ FUNDED_HOLDER_CARRY_FORWARD:'' }, async () => {
  const state = { programs:{ [MINT]:program }, schedules:{}, rewardPools:{ p1:pool('p1', P + 100) },
    holderSnapshots:{ [MINT]:snapshots(P, 2 * P, { [BIG]:1000000, [SMALL]:30000 }) } };
  const scheduler = createRewardScheduler({ store:memoryStore(state), indexer:{ capture:async () => null }, chain:{ cluster:'devnet' }, cluster:'devnet', captureSnapshots:false });
  await scheduler.prepare(2 * P + 1);
  const first = Object.values(state.schedules).find(row => row.periodStart === P);
  assert.deepEqual(first.manifest.leaves.map(leaf => leaf.recipient).sort(), [BIG, SMALL].sort());
  assert.equal(first.carry, undefined);
}));
