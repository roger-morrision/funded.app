import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';import {createAutomaticRewardStore} from '../server/automatic-reward-store.mjs';
import {createQaBonusLockRetryStore} from '../scripts/devnet-e2e/fresh-qa-bonus-lock-retry.mjs';
const storeUrl=new URL('../server/automatic-reward-store.mjs',import.meta.url).href;
const busy=path=>Object.assign(Error('lock busy'),{code:'EEXIST',syscall:'open',path:path+'.lock'});
async function fixture(t){const dir=await mkdtemp(join(tmpdir(),'qa-bonus-lock-retry-'));t.after(()=>rm(dir,{recursive:true,force:true}));const path=join(dir,'ledger.json'),store=createAutomaticRewardStore(path);await store.transaction(()=>{});return{path,store};}
test('a real cross-process lock held beyond two seconds is waited out and its committed unknown wire blocks replacement',{timeout:15000},async t=>{
 const f=await fixture(t),wire={signature:'offline-original-attempt',transactionBase64:Buffer.from('original opaque offline wire; not a financial proof').toString('base64')};
 const code=`const watchdog=setTimeout(()=>process.exit(1),10000);const released=new Promise(resolve=>process.on('message',message=>{if(message.type==='release')resolve();}));const {createAutomaticRewardStore}=await import(${JSON.stringify(storeUrl)});const store=createAutomaticRewardStore(${JSON.stringify(f.path)});await store.transaction(async state=>{state.qaUnknown=${JSON.stringify(wire)};process.send({type:'locked',pid:process.pid});await Promise.all([new Promise(r=>setTimeout(r,3100)),released]);});process.send({type:'committed'});clearTimeout(watchdog);process.disconnect();`;
 const child=spawn(process.execPath,['--input-type=module','-e',code],{stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});
 t.after(()=>{if(child.exitCode===null)child.kill('SIGTERM');});
 const exited=new Promise((res,rej)=>{child.on('exit',code=>code===0?res():rej(Error('Lock fixture child failed.')));child.on('error',rej);});
 exited.catch(()=>{});
 await Promise.race([new Promise((res,rej)=>{child.on('message',message=>{if(message.type==='locked')res();});child.on('error',rej);}),exited.then(()=>{throw Error('Lock fixture exited before acquiring its lock.');})]);
 const owner=await readFile(f.path+'.lock','utf8');assert(owner.includes(`pid=${child.pid} `));
 // Release only after the first outer attempt exhausts its inner lock retries.
 // A fixed sleep alone can finish before the parent is scheduled under load.
 let entered=0,signs=0,sends=0,attempts=0;const base={...f.store,transaction:fn=>{attempts++;if(attempts===2)child.send({type:'release'});return f.store.transaction(fn);}};
 const retry=createQaBonusLockRetryStore(base,{path:f.path,maxWaitMs:8000}),started=Date.now();
 await assert.rejects(retry.transaction(state=>{entered++;assert.deepEqual(state.qaUnknown,wire);if(state.qaUnknown)throw Error('Original wire is uncertain; no replacement.');signs++;sends++;}),/Original wire is uncertain/);
 await exited;assert(Date.now()-started>=2000);assert(attempts>=2);assert.equal(entered,1);assert.equal(signs,0);assert.equal(sends,0);assert.deepEqual((await f.store.read()).qaUnknown,wire);
});
test('even an exact EEXIST after a real committed mutator is never replayed',async t=>{
 const f=await fixture(t);let calls=0,entries=0;
 const base={...f.store,transaction:async fn=>{calls++;await f.store.transaction(fn);throw busy(f.path);}};
 const retry=createQaBonusLockRetryStore(base,{path:f.path});
 await assert.rejects(retry.transaction(state=>{entries++;state.originalWire='durably-committed-original';}),{code:'EEXIST'});
 assert.equal(calls,1);assert.equal(entries,1);assert.equal((await f.store.read()).originalWire,'durably-committed-original');
});
test('aggregate, callback, other path, other syscall and queue errors are never retried',async()=>{
 const path=resolve('tmp/qa-lock-contract.json');
 for(const variant of ['aggregate','callback','path','syscall','queue']){
  let calls=0,entries=0;const error=busy(path);
  if(variant==='aggregate'){const aggregate=new AggregateError([error]);Object.assign(aggregate,{code:'EEXIST',syscall:'open',path:path+'.lock'});error.aggregate=aggregate;}
  if(variant==='path')error.path=path+'.other.lock';if(variant==='syscall')error.syscall='unlink';if(variant==='queue')error.code='BUSY';
  const retry=createQaBonusLockRetryStore({transaction:async fn=>{calls++;if(variant==='callback')await fn({});throw error.aggregate||error;}},{path,maxWaitMs:10,retryMs:1});
  await assert.rejects(retry.transaction(()=>{entries++;}));assert.equal(calls,1);assert.equal(entries,variant==='callback'?1:0);
 }
});
test('retry waiting has a thirty-second ceiling and never enters a mutator after its deadline',async()=>{
 const path=resolve('tmp/qa-lock-budget.json');let now=0,calls=0,entries=0;
 const store={transaction:async fn=>{calls++;throw busy(path);}};
 const retry=createQaBonusLockRetryStore(store,{path,maxWaitMs:30000,retryMs:100,now:()=>now,sleep:async ms=>{now+=ms;}});
 await assert.rejects(retry.transaction(()=>{entries++;}),{code:'EEXIST'});assert(now<=30000);assert(calls<=301);assert.equal(entries,0);
 assert.throws(()=>createQaBonusLockRetryStore(store,{path,maxWaitMs:30001}));
 const late=createQaBonusLockRetryStore({transaction:async fn=>{now+=31000;return fn({});}},{path,now:()=>now});
 await assert.rejects(late.transaction(()=>{entries++;}),/deadline/);assert.equal(entries,0);
});
