import test from 'node:test';
import assert from 'node:assert/strict';
import { createRewardStatusRoutes, STATUS_SNAPSHOT_GRACE_MS } from '../server/routes/reward-status.mjs';
import {processLifecycle} from '../server/process-lifecycle.mjs';
import {ownProcessStore} from '../server/process-store-ownership.mjs';
import {createV3LaunchConfig} from '../server/v3-launch-config.mjs';
import {createXIdentityRoutes} from '../server/routes/x-identity.mjs';
import {createBuybackHistoryReader} from '../server/buyback-history-cache.mjs';
import {readV3BuybackDashboard} from '../server/v3-buyback-dashboard.mjs';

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

test('reward status joins program and custody continuations beneath both response budgets',{timeout:3000},async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const program=Promise.withResolvers(),dashboard=Promise.withResolvers(),started=Promise.withResolvers();
  const {status}=harness({cluster:'devnet',readProgramReadiness:()=>program.promise,
    readBuybackDashboard:()=>{started.resolve();return dashboard.promise;}});
  const response=processLifecycle.runRoot({group:'http',name:'reward-status-request'},status);
  await started.promise;
  t.mock.timers.tick(10);
  assert.equal((await response).refreshing,true);
  let drained=false;
  const retirement=processLifecycle.drain('http').then(()=>{drained=true;});
  try {
    await new Promise(setImmediate);
    assert.equal(drained,false);
    program.resolve({ready:false});
    t.mock.timers.tick(25_000);
    await new Promise(setImmediate);
    assert.equal(drained,false);
  } finally {program.resolve({ready:false});dashboard.resolve({status:'unavailable'});}
  await retirement;
});

test('dashboard history and cache scan remain joined after their own deadlines',{timeout:3000},async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const chain=Promise.withResolvers(),started=Promise.withResolvers();
  let signal;
  const readHistory=createBuybackHistoryReader({connectionFactory:()=>({}),
    read:options=>{signal=options.signal;started.resolve();return chain.promise;}});
  const response=processLifecycle.runRoot({group:'http',name:'buyback-dashboard-request'},()=>readV3BuybackDashboard({
    state:{},programId:PROGRAM,reserveLamports:0,connection:{getProgramAccounts:async()=>[]},readHistory,
  }));
  await started.promise;
  t.mock.timers.tick(5000);
  assert.equal((await response).historyStatus,'unavailable');
  let drained=false;
  const retirement=processLifecycle.drain('http').then(()=>{drained=true;});
  try {
    t.mock.timers.tick(115_000);
    await new Promise(setImmediate);
    assert.equal(signal.aborted,true);
    assert.equal(drained,false);
  } finally {chain.resolve(null);}
  await retirement;
});

test('a stale X readiness response joins the Devnet refresh through its final policy read',{timeout:3000},async t=>{
  t.mock.timers.enable({apis:['Date']});
  const health=Promise.withResolvers(),policy=Promise.withResolvers(),policyStarted=Promise.withResolvers();
  let healthReads=0,policyReads=0,closed=false;
  const store=ownProcessStore({
    async read(){
      if(++policyReads===2){policyStarted.resolve();await policy.promise;assert.equal(closed,false);}
      return {};
    },
    async close(){closed=true;},
  });
  const env={FUNDED_V3_HOLDER_WORKER_ENABLED:'true'};
  const v3LaunchConfig=createV3LaunchConfig({env,solanaCluster:'devnet',store,
    automaticRewardStore:{readWorkerHealth:async()=>++healthReads===1?{}:health.promise}});
  const handle=createXIdentityRoutes({env,solanaCluster:'devnet',v3LaunchConfig,respond:(res,_status,body)=>{res.body=body;}});
  const request=()=>processLifecycle.runRoot({group:'http',name:'x-status-request'},async()=>{
    const res={};
    await handle({method:'GET'},res,new URL('http://fixture.local/api/x-fee/status'));
    return res.body;
  });
  const first=await request();
  t.mock.timers.tick(16_000);
  assert.deepEqual((await request()).reasons,first.reasons);
  assert.equal(healthReads,2);
  const retirement=processLifecycle.drain('http').then(()=>store.close());
  try{
    await new Promise(setImmediate);
    assert.equal(closed,false);
    health.resolve({});
    await policyStarted.promise;
    assert.equal(closed,false);
  }finally{health.resolve({});policy.resolve();}
  await retirement;
  assert.equal(policyReads,2);
  assert.equal(closed,true);
});
