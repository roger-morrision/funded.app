import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,readFile,writeFile,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {setImmediate as immediate} from 'node:timers/promises';
import {createAutomaticRewardStore} from '../../server/automatic-reward-store.mjs';
import {readLockedProjectionFixture as project} from './reward-locked-projection-fixture.mjs';

async function fixture(t,seed=true){
  const base=await realpath(tmpdir()),dir=await mkdtemp(join(base,'funded-locked-projection-')),path=join(dir,'ledger.json');
  t.after(async()=>{const target=await realpath(dir);assert.equal(target,resolve(dir));assert(target.startsWith(base+sep));await rm(target,{recursive:true,force:true});});
  const store=createAutomaticRewardStore(path);
  if(seed)await store.transaction(s=>{s.schedules.projection={marker:true,values:[1,2,3]};});
  return{path,store,reopen:()=>createAutomaticRewardStore(path)};
}

test('proposed locked projection returns detached equal results without ledger encoding',async t=>{
  const f=await fixture(t),before=await readFile(f.path),inode=(await stat(f.path,{bigint:true})).ino;
  const stringify=JSON.stringify;let encoded=0;
  JSON.stringify=function(value,...args){if(value?.version===2&&value.schedules?.projection)encoded++;return stringify(value,...args);};
  try{
    const original=await f.store.transaction(s=>structuredClone(s.schedules.projection));assert.equal(encoded,1);
    encoded=0;const selected=await project(f.store,s=>s.schedules.projection);assert.equal(encoded,0);assert.deepEqual(selected,original);
    selected.values.push(999);assert.deepEqual((await f.reopen().read()).schedules.projection.values,[1,2,3]);
  }finally{JSON.stringify=stringify;}
  assert.deepEqual(await readFile(f.path),before);assert.equal((await stat(f.path,{bigint:true})).ino,inode);
});

test('proposed locked projection still publishes a missing-store bootstrap',async t=>{
  const f=await fixture(t,false);assert.equal(await project(f.store,s=>s.version),2);
  assert.equal(JSON.parse(await readFile(f.path,'utf8')).version,2);
});

test('proposed locked projection still publishes version-one migration and preserves data',async t=>{
  const f=await fixture(t,false);await writeFile(f.path,JSON.stringify({version:1,schedules:{},custom:{retained:7}}));
  assert.deepEqual(await project(f.store,s=>({version:s.version,custom:s.custom})),{version:2,custom:{retained:7}});
  assert.equal(JSON.parse(await readFile(f.path,'utf8')).version,2);
});

test('proposed locked projection waits for a competing writer and reads its committed value',async t=>{
  const f=await fixture(t);let entered,release,done=false;
  const writing=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const writer=f.store.transaction(async s=>{s.schedules.projection.values=[42];entered();await gate;});
  await writing;
  const reader=project(f.reopen(),s=>s.schedules.projection.values).then(value=>{done=true;return value;});
  await immediate();assert.equal(done,false);release();await writer;assert.deepEqual(await reader,[42]);
});

test('proposed locked projection preserves falsey values and propagates selector errors',async t=>{
  const f=await fixture(t),before=await readFile(f.path);
  for(const value of [undefined,null,false,0,''])assert.equal(await project(f.store,()=>value),value);
  const error=Error('Selection refused');await assert.rejects(project(f.store,()=>{throw error;}),e=>e===error);
  assert.deepEqual(await readFile(f.path),before);
});

test('proposed locked projection never returns a value after unacknowledged publication',async t=>{
  const f=await fixture(t,false),error=Error('Published but unacknowledged');let dependent=0;
  const store={transaction:async mutate=>{await f.store.transaction(mutate);throw error;}};
  await assert.rejects((async()=>{await project(store,s=>s.version);dependent++;})(),e=>e===error);
  assert.equal(dependent,0);assert.equal(JSON.parse(await readFile(f.path,'utf8')).version,2);
});

test('proposed locked projection refuses an asynchronous selector without publishing',async t=>{
  const f=await fixture(t),before=await readFile(f.path);
  await assert.rejects(project(f.store,async()=>42));assert.deepEqual(await readFile(f.path),before);
});
