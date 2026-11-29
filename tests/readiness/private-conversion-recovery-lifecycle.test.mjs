import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rename,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createBoundedRecoveryPageLoop,createPrivateConversionRecoveryLifecycle} from '../../server/private-conversion-recovery-lifecycle.mjs';
import {prepareTokenConversionRuntime} from '../../server/token-conversion-bootstrap.mjs';
import {createAutomaticRewardStore} from '../../server/automatic-reward-store.mjs';
import {createTokenConversionJournal} from '../../server/token-conversion-journal.mjs';
import {tokenPricePolicyHash} from '../../server/token-conversion-sell-review.mjs';
import {sellReviewFixture} from './token-sell-review-fixture.mjs';

function clock(){let id=0;const jobs=new Map();return {jobs,
  schedule:callback=>{jobs.set(++id,callback);return id;},cancel:key=>jobs.delete(key),
  async fire(){assert.equal(jobs.size,1);const [key,callback]=jobs.entries().next().value;jobs.delete(key);callback();await new Promise(setImmediate);}};}

test('capability-free recovery loop pages 65 modeled saved hashes at32 and cancels permanently before drain/close',async()=>{
  const hashes=Array.from({length:65},(_,i)=>createHash('sha256').update('saved-'+i).digest('hex')).sort();
  const seen=[],events=[],c=clock();
  const loop=createBoundedRecoveryPageLoop({...c,page:async()=>{const page=hashes.slice(seen.length,seen.length+32);
    seen.push(...page);return {attempts:page.map(messageHash=>({messageHash,status:'reconciliation-pending'})),remaining:65-seen.length};},
    drain:async()=>{events.push('drain');assert.equal(c.jobs.size,0);},close:async()=>events.push('close')});
  assert.equal(c.jobs.size,0);assert.equal(seen.length,0);
  assert.equal((await loop.start()).attempts.length,32);await c.fire();assert.equal(seen.length,64);
  await c.fire();assert.deepEqual(seen,hashes);assert.equal(loop.status().lastResult.attempts,1);
  await loop.stop();assert.deepEqual(events,['drain','close']);assert.equal(c.jobs.size,0);
  await assert.rejects(loop.tick(),/not running/);assert.throws(()=>loop.start(),/restarted/);
  await loop.stop();assert.deepEqual(events,['drain','close']);
});

test('recovery loop coalesces active ticks and shutdown awaits admitted page before ledger drain/runtime close',async()=>{
  const c=clock(),events=[];let release,calls=0;
  const loop=createBoundedRecoveryPageLoop({...c,page:async()=>{calls++;events.push('page');return new Promise(resolve=>{release=resolve;});},
    drain:async()=>events.push('drain'),close:async()=>events.push('close')});
  const started=loop.start();await Promise.resolve();const a=loop.tick(),b=loop.tick();assert.equal(a,b);
  const stopped=loop.stop();await Promise.resolve();assert.deepEqual(events,['page']);assert.equal(calls,1);
  await assert.rejects(loop.tick());release({attempts:[],remaining:0});await Promise.all([started,stopped]);
  assert.deepEqual(events,['page','drain','close']);assert.equal(c.jobs.size,0);assert.equal(loop.status().phase,'stopped');
});

test('error callback can request stop without self-awaiting the rejecting page', {timeout:2000},async()=>{
  const c=clock(),events=[];let loop,stopped;
  loop=createBoundedRecoveryPageLoop({...c,page:async()=>{events.push('page');throw Error('Read-only proof unavailable');},
    onError:()=>{events.push('error');stopped=loop.stop();},drain:async()=>events.push('drain'),close:async()=>events.push('close')});
  await assert.rejects(loop.start(),/proof unavailable/);await stopped;
  assert.deepEqual(events,['page','error','drain','close']);assert.equal(c.jobs.size,0);
  assert.equal(loop.status().running,false);assert.equal(loop.status().faulted,true);
  await assert.rejects(loop.tick());assert.throws(()=>loop.start());
});

test('recovery loop latches failures and oversized pages',async()=>{
  for(const failure of ['missing journal','changed context','oversized page']){
    const c=clock();let calls=0,errors=0;
    const loop=createBoundedRecoveryPageLoop({...c,page:async()=>{calls++;if(failure==='oversized page')return {attempts:Array(33).fill({})};throw Error(failure);},onError:()=>errors++});
    await assert.rejects(loop.start());await assert.rejects(loop.tick());assert.equal(calls,1);assert.equal(errors,1);
    assert.equal(c.jobs.size,0);assert.equal(loop.status().faulted,true);await loop.stop();assert.throws(()=>loop.start());
  }
});

test('failed ledger drain still closes runtime exactly once and preserves the original error',async()=>{
  const c=clock(),events=[],original=Error('Unconfirmed ledger drain');
  const loop=createBoundedRecoveryPageLoop({...c,page:async()=>({attempts:[]}),
    drain:async()=>{events.push('drain');throw original;},close:async()=>events.push('close')});
  await loop.start();const stopped=loop.stop();await assert.rejects(stopped,error=>error===original);
  assert.equal(loop.stop(),stopped);await assert.rejects(loop.stop(),error=>error===original);
  assert.deepEqual(events,['drain','close']);assert.equal(c.jobs.size,0);
  await assert.rejects(loop.tick(),error=>error===original);assert.throws(()=>loop.start());
  assert.equal(loop.status().phase,'stopped');assert.equal(loop.status().faulted,true);
});

test('failed ledger drain and failed runtime close retain both errors without reopening recovery',async()=>{
  const c=clock(),events=[],original=Error('Unconfirmed ledger drain'),secondary=Error('Unconfirmed runtime close');
  const loop=createBoundedRecoveryPageLoop({...c,page:async()=>({attempts:[]}),
    drain:async()=>{events.push('drain');throw original;},close:async()=>{events.push('close');throw secondary;}});
  await loop.start();let combined;
  await assert.rejects(loop.stop(),error=>{combined=error;return error instanceof AggregateError
    &&error.errors.length===2&&error.errors[0]===original&&error.errors[1]===secondary;});
  assert.deepEqual(events,['drain','close']);assert.equal(c.jobs.size,0);
  await assert.rejects(loop.tick(),error=>error===combined);assert.throws(()=>loop.start());
  assert.equal(loop.status().phase,'stopped');assert.equal(loop.status().faulted,true);
});

test('private recovery registration rejects missing configuration, wrong role/mode and lookalike capabilities',()=>{
  for(const runtime of [undefined,{admission:{role:'operator',mode:'recovery-only'}},
    {admission:{role:'controller',mode:'signing'}},{admission:{role:'controller',mode:'recovery-only'},recoveryWorker:{tick:()=>{throw Error('raw worker selected');}}}])
    assert.throws(()=>createPrivateConversionRecoveryLifecycle({runtime}));
});

async function prepared(t){
  const base=await realpath(tmpdir()),root=await mkdtemp(join(base,'funded-private-recovery-'));
  t.after(async()=>{const target=await realpath(root);assert.equal(target,resolve(root));assert(target.startsWith(base+sep));
    await rm(target,{recursive:true,force:true});});
  const f=sellReviewFixture(),roles=['controller','operator','price-attestation'],stores={},paths={};
  for(const role of roles){paths[role]=join(root,role+'.json');stores[role]=createAutomaticRewardStore(paths[role]);
    await createTokenConversionJournal({store:stores[role],connection:f.connection,config:f.config,release:f.release,now:()=>f.now}).initialize({firstProvisioningRole:role});}
  const counters={authentication:0,custody:0,nonce:0,sign:0,send:0,request:0};
  f.connection.getLatestBlockhash=async()=>{counters.nonce++;throw Error('Forbidden fresh nonce');};
  f.connection.sendRawTransaction=async()=>{counters.send++;throw Error('Forbidden broadcast');};
  const refs=kind=>Object.fromEntries(roles.map(role=>[role,kind+'-'+role]));
  const spec={schemaVersion:1,cluster:'mainnet-beta',role:'controller',mode:'recovery-only',programId:f.config.programId,
    programDataSha256:f.config.programDataSha256,policyHash:tokenPricePolicyHash(f.config),journalReferences:refs('journal'),
    rpcReferences:refs('rpc'),authenticationReferences:refs('auth'),origins:{operator:'https://operator.invalid/','price-attestation':'https://price.invalid/'}};
  const runtime=await prepareTokenConversionRuntime({spec,policy:f.config,release:f.release,now:()=>f.now,
    connectionFactory:async()=>f.connection,storeFactory:async reference=>stores[roles.find(role=>spec.journalReferences[role]===reference)],
    loadAuthentication:async reference=>{counters.authentication++;return ['a','b','c'][roles.findIndex(role=>spec.authenticationReferences[role]===reference)].repeat(64);},
    loadCustody:async()=>{counters.custody++;throw Error('Forbidden custody');},request:async()=>{counters.request++;throw Error('Forbidden service request');}});
  return {runtime,counters,stores,paths};
}

for(const fault of ['missing journal','changed context'])test('real branded recovery page revalidates '+fault+' and remains read-only',async t=>{
  const {runtime,counters,stores,paths}=await prepared(t),c=clock(),before={...counters};let rawStarts=0;
  runtime.recoveryWorker.start=()=>{rawStarts++;throw Error('Raw start bypass');};
  const loop=createPrivateConversionRecoveryLifecycle({runtime,...c});
  assert.equal((await loop.start()).attempts.length,0);assert.deepEqual(counters,before);
  if(fault==='missing journal')await rename(paths.operator,paths.operator+'.missing');
  else await stores.operator.transaction(s=>{s.tokenConversionPriceJournalV1.context.programDataSha256='0'.repeat(64);});
  await assert.rejects(loop.tick());assert.equal(loop.status().faulted,true);assert.equal(c.jobs.size,0);
  await assert.rejects(loop.tick());await loop.stop();assert.equal(rawStarts,0);assert.deepEqual(counters,before);
  assert.equal(counters.custody+counters.nonce+counters.sign+counters.send+counters.request,0);
});

test('explicit CLI recover refuses absent configuration without listeners or private error details',()=>{
  const run=spawnSync(process.execPath,[resolve('scripts/run-production-conversion-service.mjs'),'recover'],{encoding:'utf8',timeout:20000});
  assert.equal(run.status,1);assert.equal(run.stdout,'');assert.match(run.stderr,/Production conversion startup refused/);
  assert(!/Error:| at |listening|recovery-started/.test(run.stderr));
});
