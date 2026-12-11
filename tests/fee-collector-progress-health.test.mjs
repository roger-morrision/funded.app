import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectFeeCandidates} from '../scripts/fee-collector-loop.mjs';
import {WorkerStoppingError} from '../scripts/worker-lifecycle.mjs';
const api=await import('../scripts/fee-collector-health.mjs').catch(error=>{
  if(error.code==='ERR_MODULE_NOT_FOUND')return {};throw error;
});
const build='a'.repeat(40),pid=42;
function fixture(){
  assert.equal(typeof api.createFeeCollectorHealthRecorder,'function');
  let at=1_000_000,stopped=false;const rows=[];
  const lifecycle={get stopped(){return stopped;},assertRunning(){if(stopped)throw new WorkerStoppingError();}};
  const health=api.createFeeCollectorHealthRecorder({path:'unused',build,pid,cluster:'devnet',now:()=>at,lifecycle,
    persist:async(_path,row)=>rows.push(structuredClone(row))});
  const assess=(row=rows.at(-1),extra={})=>api.assessFeeCollectorHealth(row,{build,cluster:'devnet',expectedPid:pid,
    now:at,intervalMs:60_000,isAlive:()=>!stopped,...extra});
  return{health,rows,lifecycle,assess,advance:ms=>{at+=ms;},stop:()=>{stopped=true;}};
}
test('62 bounded four-second reads stay in-progress beyond 150 seconds without inventing completion',async()=>{
  const f=fixture();f.health.beginTick();let reads=0;
  const result=await collectFeeCandidates({candidates:Array.from({length:62},(_,i)=>({mint:String(i)})),
    pausedMints:new Set(),lifecycle:f.lifecycle,minimumLamports:()=>1n,onError:()=>assert.fail('No error'),
    request:async(path,body)=>{assert.equal(body,undefined);assert(path.endsWith('?view=balance'));reads++;f.advance(4000);return{overview:{available:false}};},
    onProgress:progress=>f.health.progress('candidate', {checked:progress.checked,settlementErrors:progress.errors})});
  assert.equal(reads,62);assert.deepEqual(result,{collected:0,errors:0});assert.equal(f.rows.length,62);
  assert.equal(f.rows.at(-1).status,'in-progress');assert.equal(f.rows.at(-1).lastCompletedTick,null);
  assert.equal(f.rows.at(-1).completedStageCount,62);assert(f.assess());
  f.advance(150_001);assert.equal(f.assess(),false);
});
test('progress retains the exact last completed tick and does not relabel it ready',async()=>{
  const f=fixture();f.health.beginTick();await f.health.progress('candidates',{checked:2});await f.health.complete({checked:2});
  const completed=structuredClone(f.rows.at(-1).lastCompletedTick);
  f.advance(200_000);f.health.beginTick();await f.health.progress('candidate',{checked:1});
  assert.deepEqual(f.rows.at(-1).lastCompletedTick,completed);assert.equal(f.rows.at(-1).status,'in-progress');
  assert(f.assess());assert.equal(completed.status,'ready');
});
test('current and prior degraded work stays unhealthy until an error-free full completion',async()=>{
  const f=fixture();f.health.beginTick();await f.health.progress('candidate',{settlementErrors:1});assert.equal(f.assess(),false);
  await f.health.complete({settlementErrors:1});const completed=structuredClone(f.rows.at(-1).lastCompletedTick);
  f.health.beginTick();await f.health.progress('candidates',{});assert.equal(f.assess(),false);
  assert.deepEqual(f.rows.at(-1).lastCompletedTick,completed);
  await f.health.complete({settlementErrors:0});assert(f.assess());
  f.health.beginTick();await f.health.fail();assert.equal(f.assess(),false);
  f.health.beginTick();await f.health.progress('candidate',{});assert.equal(f.assess(),false);
});
test('wrong build PID network future timestamps malformed counters and dead processes fail health',async()=>{
  const f=fixture();f.health.beginTick();await f.health.progress('candidates',{});const row=f.rows.at(-1);
  for(const changed of [{build:'b'.repeat(40)},{pid:43},{cluster:'mainnet-beta'},{at:new Date(9_000_000).toISOString()},
    {tickStartedAt:new Date(9_000_000).toISOString()},{completedStageCount:0},{settlementErrors:-1}])assert.equal(f.assess({...row,...changed}),false);
  assert.equal(f.assess(row,{isAlive:()=>false}),false);
  assert.equal(f.assess(row,{cluster:'mainnet-beta'}),false);
});
test('progress counters cannot move backwards within a tick or hide its earlier errors',async()=>{
  const f=fixture();f.health.beginTick();await f.health.progress('candidate',{checked:2,settlementErrors:1});
  await assert.rejects(f.health.progress('candidate',{checked:1,settlementErrors:1}));
  await assert.rejects(f.health.progress('candidate',{checked:2,settlementErrors:0}));
  assert.equal(f.rows.length,1);
});
test('progress persistence failure propagates after one collection without retry or next candidate',async()=>{
  const calls=[];const failure=Error('disk unavailable');
  await assert.rejects(collectFeeCandidates({candidates:[{mint:'A'},{mint:'B'}],pausedMints:new Set(),
    lifecycle:{assertRunning(){}},minimumLamports:()=>1n,onError:()=>assert.fail('Persistence is not a financial failure'),
    request:async(path,body)=>{calls.push([path,body]);return body?{scope:'per-mint-v3',status:'collected',onchainVerified:true,signature:'sig'}
      :{overview:{available:true,pump:{status:'confirmed',accruedLamports:'2'}}};},onProgress:async progress=>{if(progress.stage!=='fee-read')throw failure;}}),error=>error===failure);
  assert.deepEqual(calls.map(([path])=>path),['/api/tokens/A/fee-activity?view=balance','/api/keeper/collect']);
});
test('progress preserves request order and failed submissions are never duplicated',async()=>{
  const run=async(progress)=>{const calls=[];let events=0;const result=await collectFeeCandidates({candidates:[{mint:'A'},{mint:'B'}],
    pausedMints:new Set(),lifecycle:{assertRunning(){}},minimumLamports:()=>1n,onError(){},
    request:async(path,body)=>{calls.push([path,body]);if(body)throw Error('uncertain submission');return{overview:{available:true,pump:{status:'confirmed',accruedLamports:'2'}}};},
    ...(progress?{onProgress:async()=>{events++;}}:{})});return{calls,result,events};};
  const before=await run(false),after=await run(true);assert.deepEqual(after.calls,before.calls);assert.deepEqual(after.result,before.result);
  assert.equal(after.calls.length,4);assert.equal(after.events,4);assert.equal(after.result.errors,2);
});
test('a bounded read then collection records real read progress before the separate financial await',async()=>{
  const f=fixture();f.health.beginTick();await f.health.progress('candidates',{});
  await collectFeeCandidates({candidates:[{mint:'A'}],pausedMints:new Set(),lifecycle:f.lifecycle,
    minimumLamports:()=>1n,onError:()=>assert.fail('No errors'),request:async(_path,body)=>{
      if(body){f.advance(120_000);assert(f.assess());return{scope:'per-mint-v3',status:'collected',onchainVerified:true,signature:'sig'};}
      f.advance(60_500);return{overview:{available:true,pump:{status:'confirmed',accruedLamports:'2'}}};},
    onProgress:progress=>f.health.progress(progress.stage==='fee-read'?'fee-read':'candidate',
      {checked:progress.checked,collected:progress.collected,settlementErrors:progress.errors})});
  assert.equal(f.rows[1].stage,'fee-read');assert.equal(f.rows[1].checked,0);assert.equal(f.rows.at(-1).checked,1);
});
test('stopped workers cannot publish fresh progress or completion after an admitted request',async()=>{
  const f=fixture();f.health.beginTick();await f.health.progress('candidates',{});f.stop();
  await assert.rejects(f.health.progress('candidate',{}),WorkerStoppingError);
  await assert.rejects(f.health.complete({}),WorkerStoppingError);assert.equal(f.rows.length,1);assert.equal(f.assess(),false);
  let events=0;await assert.rejects(collectFeeCandidates({candidates:[{mint:'A'}],pausedMints:new Set(),lifecycle:f.lifecycle,
    minimumLamports:()=>1n,onError(){},request:async()=>assert.fail('Stopped worker must not request'),onProgress:async()=>{events++;}}),WorkerStoppingError);
  assert.equal(events,0);
  const g=fixture();let sends=0;
  await assert.rejects(collectFeeCandidates({candidates:[{mint:'A'}],pausedMints:new Set(),lifecycle:g.lifecycle,
    minimumLamports:()=>1n,onError:()=>assert.fail('Shutdown is not a financial failure'),
    request:async(_path,body)=>{if(!body)return{overview:{available:true,pump:{status:'confirmed',accruedLamports:'2'}}};
      sends++;g.stop();return{scope:'per-mint-v3',status:'collected',onchainVerified:true,signature:'sig'};},
    onProgress:async progress=>{if(progress.stage==='candidate')events++;}}),WorkerStoppingError);
  assert.equal(sends,1);assert.equal(events,0);
});
test('atomic heartbeat publication preserves the previous JSON when shutdown interrupts persistence',async t=>{
  assert.equal(typeof api.writeFeeCollectorHeartbeat,'function');
  const directory=await mkdtemp(join(tmpdir(),'collector-progress-health-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const path=join(directory,'health.json');await api.writeFeeCollectorHeartbeat(path,{old:true},()=>{});
  let checks=0;await assert.rejects(api.writeFeeCollectorHeartbeat(path,{new:true},()=>{if(++checks===2)throw new WorkerStoppingError();}),WorkerStoppingError);
  assert.deepEqual(JSON.parse(await readFile(path,'utf8')),{old:true});
  await api.writeFeeCollectorHeartbeat(path,{new:true},()=>{});assert.deepEqual(JSON.parse(await readFile(path,'utf8')),{new:true});
});
