import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,realpath,rm,stat,open} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {getHeapStatistics} from 'node:v8';
import {Keypair} from '@solana/web3.js';
import {buildRewardManifest} from '../reward-merkle.js';
import {createAutomaticRewardStore,REWARD_LEDGER_UNCHANGED} from '../server/automatic-reward-store.mjs';
import {createRewardScheduler} from '../server/reward-scheduler.mjs';
import {mixedCapacityCohort} from '../tests/readiness/reward-capacity-mixed-fixture.mjs';
import {capacityProgram,assertCapacityRecords} from '../tests/readiness/reward-capacity-workload.mjs';
import {writeCapacityBundle,readCapacityBundle} from '../tests/readiness/reward-capacity-bundle.mjs';

const values=new Map();for(const arg of process.argv.slice(2)){
  if(arg==='--require-cgroup'){assert(!values.has('require-cgroup'),'Duplicate workload option.');values.set('require-cgroup',true);continue;}
  const match=/^--(count|prepare-bundle|bundle-in|bundle-index)=(.+)$/.exec(arg);
  assert(match&&!values.has(match[1]),'Unknown or duplicate workload option.');values.set(match[1],match[2]);
}
const count=Number(values.get('count')),prepareBundle=values.get('prepare-bundle'),bundleIn=values.get('bundle-in');
assert(/^\d+$/.test(values.get('count')||'')&&Number.isSafeInteger(count)&&count>=33&&count<=1001,'Use --count=33..1001.');
assert(!(prepareBundle&&bundleIn),'Prepare and replay are separate process modes.');
assert(bundleIn?(/^[a-f0-9]{64}$/.test(values.get('bundle-index')||'')):!values.has('bundle-index'),
  'Replay requires an externally retained bundle index SHA256; other modes cannot supply it.');
const cgroup=async()=>{
  const out={};for(const name of ['memory.max','memory.swap.max','memory.peak','memory.events','cpu.max','cpu.stat']){
    try{out[name]=(await readFile('/sys/fs/cgroup/'+name,'utf8')).trim();}catch(error){if(error.code!=='ENOENT')throw error;out[name]=null;}
  }return out;
};
const beforeCgroup=await cgroup();if(values.has('require-cgroup')){
  assert.equal(process.platform,'linux');assert.equal(beforeCgroup['memory.max'],'536870912');
  assert.equal(beforeCgroup['memory.swap.max'],'0');assert.equal(beforeCgroup['cpu.max'],'75000 100000');
}
const base=await realpath(tmpdir()),dir=await mkdtemp(join(base,'funded-normal-worker-'));
try{
  const inputStarted=performance.now();let cohorts=[],restored=null,cohortConstructionMs=0,bundleLoadMs=0;
  if(bundleIn){
    process.stderr.write(JSON.stringify({stage:'bundle-load-start',count})+'\n');
    restored=await readCapacityBundle(resolve(bundleIn),values.get('bundle-index'));cohorts=restored.cohorts;
    assert.deepEqual(cohorts.map(c=>c.profile.asset).sort(),['SOL','USDC'],'Normal worker requires exactly SOL and USDC cohorts.');
    assert(cohorts.every(c=>c.profile.count===count&&c.plan.manifest.leaves.length===count),'Bundle count differs from requested workload.');
    // Keep the canonical asset order used by the unchanged default workload.
    cohorts.sort((a,b)=>['SOL','USDC'].indexOf(a.profile.asset)-['SOL','USDC'].indexOf(b.profile.asset));
    bundleLoadMs=performance.now()-inputStarted;
    process.stderr.write(JSON.stringify({stage:'bundle-load-end',count,bundleLoadMs})+'\n');
  }else for(const assetName of ['SOL','USDC']){
    const began=performance.now();process.stderr.write(JSON.stringify({stage:'cohort-construction-start',assetName,count})+'\n');
    cohorts.push(await mixedCapacityCohort({count,assetName}));const elapsedMs=performance.now()-began;cohortConstructionMs+=elapsedMs;
    process.stderr.write(JSON.stringify({stage:'cohort-construction-end',assetName,count,elapsedMs})+'\n');
  }
  if(prepareBundle){
    const preparationStore=createAutomaticRewardStore(join(dir,'prepared-ledger.json'));
    await preparationStore.transaction(s=>{s.schedules=Object.fromEntries(cohorts.map(c=>[c.plan.id,c.plan]));
      s.programs[cohorts[0].plan.mint]=capacityProgram(cohorts[0].plan.mint);});
    const indexSha=await writeCapacityBundle(resolve(prepareBundle),await readFile(join(dir,'prepared-ledger.json')),cohorts);
    process.stdout.write(JSON.stringify({scope:'public-synthetic-normal-worker-input-preparation-only',count,
      exportedIndexSha:indexSha,cohortConstructionMs,elapsedMs:performance.now()-inputStarted,
      workerExecuted:false,networkCalls:0,onChainTransactions:0,
      limits:'Fixture construction and public checksum export only; this is not normal-worker latency or live financial acceptance.'},null,2)+'\n');
  }else{
  const original=cohorts[0].plan,cycleId=createHash('sha256').update('normal-worker-fresh:'+count).digest('hex');
  const allocations=Array.from({length:count},(_,i)=>({recipient:String(Keypair.fromSeed(createHash('sha256')
    .update('normal-worker-fresh-recipient:'+i).digest()).publicKey),amount:String(100+i%17)}));
  const manifest=buildRewardManifest({cycleId,asset:'SOL',allocations});
  const fresh={...structuredClone(original),id:'normal-worker-fresh',cycle:String(Keypair.fromSeed(createHash('sha256')
    .update('normal-worker-fresh-cycle').digest()).publicKey),asset:'SOL',manifest,payments:{},payoutAttempts:{}};
  const path=join(dir,'ledger.json'),store=createAutomaticRewardStore(path),byId=new Map(cohorts.map(c=>[c.plan.id,c]));
  if(restored){const file=await open(path,'wx');try{await file.writeFile(restored.ledgerBytes);await file.sync();}finally{await file.close();}}
  await store.transaction(s=>{if(restored){assert(!s.schedules[fresh.id],'Bundle already includes the fresh normal-worker schedule.');
      assertCapacityRecords(s,cohorts);s.schedules[fresh.id]=fresh;
    }else s.schedules={...Object.fromEntries(cohorts.map(c=>[c.plan.id,c.plan])),[fresh.id]:fresh};
    s.programs[original.mint]=capacityProgram(original.mint);});
  const initialBytes=Number((await stat(path)).size),metrics={transactions:0,reads:0,financialSnapshotReads:0,
    candidateSerializedBytes:0,hintedUnchanged:0,instrumentationSerializationMs:0,mutatorInsideLockMs:0,transactionElapsedMs:0};
  const measured={...store,read:async()=>{metrics.reads++;return store.read();},
    readFinancialSnapshot:async()=>{metrics.financialSnapshotReads++;return store.readFinancialSnapshot();},
    transaction:async mutate=>{const start=performance.now();try{return await store.transaction(async state=>{
      const began=performance.now(),result=await mutate(state);metrics.mutatorInsideLockMs+=performance.now()-began;
      if(result===REWARD_LEDGER_UNCHANGED){metrics.hintedUnchanged++;return result;}
      const serialize=performance.now();metrics.candidateSerializedBytes+=Buffer.byteLength(JSON.stringify(state));
      metrics.instrumentationSerializationMs+=performance.now()-serialize;return result;
    });}finally{metrics.transactions++;metrics.transactionElapsedMs+=performance.now()-start;}}};
  const primary=cohorts[0],originalSends=cohorts.map(c=>c.f.sends),originalNonces=cohorts.map(c=>c.f.latestCalls);
  let freshCalls=0,mixedCalls=0,captures=0;
  const chain={...primary.chain,
    ensureCycle:(plan,options)=>plan.id===fresh.id?{address:fresh.cycle,receiptMode:'legacy'}:byId.get(plan.id).chain.ensureCycle(plan,options),
    submitLeaf:async(plan,leaf,options)=>{
      if(plan.id===fresh.id){freshCalls++;return{signature:'synthetic-result-'+leaf.index,finalized:true,
        balanceDeltaVerified:true,amountReceived:leaf.amount};}
      mixedCalls++;return byId.get(plan.id).chain.submitLeaf(plan,leaf,options);
    }};
  const scheduler=createRewardScheduler({store:measured,chain,cluster:'devnet',indexer:{capture:async(mint,at)=>{
    captures++;const row={at:Math.floor(at/1000),slot:primary.f.slot,
      accounts:original.manifest.leaves.map(leaf=>({wallet:leaf.recipient,balance:'1000'}))};
    await measured.transaction(s=>{s.holderSnapshots[mint]||=[];s.holderSnapshots[mint].push(row);});return row;
  }}});
  process.stderr.write(JSON.stringify({stage:'normal-worker-start',count,inputMode:restored?'public-bundle-replay':'construct-inline'})+'\n');
  const started=performance.now(),capture=await scheduler.captureDue(200010),prepared=await scheduler.prepare(200010);
  assert.equal(capture.failures.length,0);assert.equal(prepared.length,0);
  let rounds=0,submitted=0;const selected=[...cohorts.map(c=>c.plan.id),fresh.id];
  while(submitted<count){const result=await scheduler.execute(200010,selected);submitted+=result.submitted;rounds++;
    assert(rounds<=Math.ceil(count/32)&&result.submitted>0&&result.submitted<=32,'Normal worker did not make bounded progress.');
    if(rounds%4===0||submitted===count)process.stderr.write(JSON.stringify({progress:true,rounds,submitted,
      elapsedMs:performance.now()-started,candidateSerializedBytes:metrics.candidateSerializedBytes,
      peakRssKiB:process.resourceUsage().maxRSS})+'\n');}
  const status=await scheduler.status(new Date(200010000));
  const snapshot=await measured.readFinancialSnapshot();
  const reopened=createAutomaticRewardStore(path),saved=await reopened.read();assertCapacityRecords(saved,cohorts);
  assert.equal(Object.values(saved.schedules[fresh.id].payments).filter(row=>row.status==='paid').length,count);
  for(const [i,c] of cohorts.entries()){assert.equal(c.f.sends,originalSends[i]);assert.equal(c.f.latestCalls,originalNonces[i]);}
  assert.equal(freshCalls,count);assert(mixedCalls>0);
  const scheduleDigest=createHash('sha256').update(JSON.stringify(saved.schedules)).digest('hex');
  const restarted=await promisify(execFile)(process.execPath,[fileURLToPath(new URL('./verify-reward-normal-worker-restart.mjs',import.meta.url)),
    path,String(count),scheduleDigest],{maxBuffer:1024*1024});
  const restart=JSON.parse(restarted.stdout);
  process.stdout.write(JSON.stringify({scope:'synthetic-normal-selected-worker-with-mixed-signed-attempts-and-mocked-fresh-outcomes',
    node:process.version,platform:process.platform,count,rounds,submitted,freshCalls,mixedCalls,captures,
    inputMode:restored?'public-bundle-replay':'construct-inline',bundleIndexSha:restored?.indexSha??null,
    cohortConstructionMs,bundleLoadMs,elapsedIncludingInputMs:performance.now()-inputStarted,
    initialLedgerBytes:initialBytes,finalLedgerBytes:Number((await stat(path)).size),
    schedules:status.schedules.length,financialSnapshotBytes:Buffer.byteLength(JSON.stringify(snapshot)),
    elapsedMs:performance.now()-started,metrics,restart,resource:{peakRssKiB:process.resourceUsage().maxRSS,
      heapLimitBytes:getHeapStatistics().heap_size_limit,constrainedMemoryBytes:process.constrainedMemory(),
      beforeCgroup,afterCgroup:await cgroup()},networkCalls:0,onChainTransactions:0,
    limits:'Mocked finalized result interfaces and synthetic bank/finality. Bundle mode includes loading in elapsedIncludingInputMs; elapsedMs separately measures worker/status/restart, and inline construction has its own timing. This exercises real scheduler/store/selected paging, not authoritative receipts, full HTTP/background service, production disk restore, live financial throughput or cap admission.'},null,2)+'\n');
  }
}finally{const target=await realpath(dir);assert.equal(target,resolve(dir));assert(target.startsWith(base+sep));await rm(target,{recursive:true,force:true});}
