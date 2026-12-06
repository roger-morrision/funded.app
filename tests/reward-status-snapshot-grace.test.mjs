import test from 'node:test';
import assert from 'node:assert/strict';
import { createRewardStatusRoutes, STATUS_SNAPSHOT_GRACE_MS } from '../server/routes/reward-status.mjs';

const PROGRAM = 'Program1111111111111111111111111111111111111';
const UNAVAILABLE = 'Current V3 program and RPC readiness are unavailable.';
const CUSTODY = 'Fresh buyback custody and RPC verification are unavailable.';

function harness({ cluster = 'mainnet-beta', readProgramReadiness, readBuybackDashboard }) {
  const clock = { t: 1_000_000 };
  const handle = createRewardStatusRoutes({
    store:{ read:async () => ({}) }, automaticRewardStore:{ readWorkerHealth:async () => ({}) },
    solanaCluster:cluster, clientKey:() => 'test', respond:(res, status, body) => { res.status = status; res.body = body; },
    env:{ FUNDED_V3_FEE_ROUTER_PROGRAM_ID:PROGRAM, FUNDED_V3_BUYBACK_ENABLED:'true' },
    solanaRpcUrl:'http://127.0.0.1:1', readProgramReadiness, readBuybackDashboard,
    now:() => clock.t, statusTimeoutMs:10,
  });
  const status = async () => {
    const res = {};
    assert.equal(await handle({ method:'GET' }, res, new URL('http://x/api/buyback/status')), true);
    assert.equal(res.status, 200);
    return res.body;
  };
  return { clock, status };
}

function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }

test('a slow program refresh keeps the last verified program result within the grace window', async () => {
  const hanging = deferred();
  let calls = 0;
  const { clock, status } = harness({ readProgramReadiness:() => (++calls === 1
    ? Promise.resolve({ ready:true, programId:PROGRAM }) : hanging.promise) });

  assert.ok(!(await status()).executionReasons.includes(UNAVAILABLE));

  clock.t += 20_000; // past the 15 s freshness, refresh hangs beyond the 10 ms status wait
  const during = await status();
  assert.equal(calls, 2);
  assert.ok(!during.executionReasons.includes(UNAVAILABLE), 'in-flight refresh must not flip readiness');
  assert.equal(during.refreshing, true);

  clock.t += STATUS_SNAPSHOT_GRACE_MS; // the last result is now too old to stand in
  assert.ok((await status()).executionReasons.includes(UNAVAILABLE));

  // A refresh that completes with a real failure replaces the old result.
  hanging.resolve({ ready:false, programId:PROGRAM, reasons:['Program hash mismatch.'] });
  await new Promise(resolve => setImmediate(resolve));
  clock.t += 1_000;
  const failed = await status();
  assert.ok(failed.executionReasons.includes('Program hash mismatch.'));
  assert.equal(failed.priceSignerReady, false);
});

test('a slow custody refresh keeps the last verified dashboard within the grace window', async () => {
  const hanging = deferred();
  let scans = 0;
  const verified = { status:'verified', unindexedStatus:'verified', triggerReached:false, vaults:[], lastBurn:null };
  const { clock, status } = harness({ cluster:'devnet',
    readProgramReadiness:async () => ({ ready:true, programId:PROGRAM }),
    readBuybackDashboard:() => (++scans === 1 ? Promise.resolve({ ...verified }) : hanging.promise) });

  const first = await status();
  assert.equal(first.dashboard.status, 'verified');
  assert.ok(!first.executionReasons.includes(CUSTODY));

  clock.t += 25_000; // past the 20 s dashboard freshness
  const during = await status();
  assert.equal(scans, 2);
  assert.equal(during.dashboard.status, 'verified');
  assert.ok(!during.executionReasons.includes(CUSTODY));

  clock.t += STATUS_SNAPSHOT_GRACE_MS;
  const stale = await status();
  assert.equal(stale.dashboard.status, 'unavailable');
  assert.ok(stale.executionReasons.includes(CUSTODY));
  hanging.resolve({ ...verified });
});
