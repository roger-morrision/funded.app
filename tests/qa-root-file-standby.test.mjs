import test from'node:test';import assert from'node:assert/strict';import{mkdtemp,rm,access}from'node:fs/promises';import{tmpdir}from'node:os';import{join,resolve}from'node:path';
import{createAutomaticRewardStore,requireAutomaticRewardStoreIdentity}from'../server/automatic-reward-store.mjs';
import{createAutomaticRewardFileRepository}from'../server/automatic-reward-file-repository.mjs';
import{rootControlFixture,digest}from'./helpers/qa-root-control-fixture.mjs';
test('enabled standby preserves actual FILE objects and unrelated writes, denies selected deltas, and cannot bootstrap missing history',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qa-root-standby-'));t.after(()=>rm(dir,{recursive:true,force:true}));const path=join(dir,'rewards.json'),store=createAutomaticRewardFileRepository(path);await store.transaction(()=>{});
 const f=rootControlFixture(t,{missing:true,rewardFilePathSha256:digest(resolve(path))}),old=Object.fromEntries(Object.keys(f.env).map(k=>[k,process.env[k]]));Object.assign(process.env,f.env);t.after(()=>{for(const[k,v]of Object.entries(old))if(v===undefined)delete process.env[k];else process.env[k]=v;});
 const guarded=createAutomaticRewardStore(path),identity=requireAutomaticRewardStoreIdentity(guarded);assert.equal(typeof guarded.then,'undefined');assert.equal(requireAutomaticRewardStoreIdentity(guarded),identity);
 await guarded.transaction(s=>{s.schedules.other={id:'other',mint:'11111111111111111111111111111111',status:'prepared'};});assert.equal((await guarded.read()).schedules.other.status,'prepared');
 await assert.rejects(guarded.transaction(s=>{s.schedules.selected={id:'selected',mint:f.manifest.descriptor.mint,kind:'holder',status:'prepared'};}),/Readonly|selected/i);assert.equal((await guarded.read()).schedules.selected,undefined);
 await assert.rejects(guarded.transaction(s=>{s.schedules.selected={id:'selected',mint:f.manifest.descriptor.mint,kind:'holder',status:'indexing',payments:{}};s.schedules.other.status='paid';}),/Readonly|selected/i);assert.equal((await guarded.read()).schedules.other.status,'prepared');
 await rm(path);let missingMutator=0;await assert.rejects(guarded.transaction(()=>{missingMutator++;}),/published|missing|history/i);assert.equal(missingMutator,0);await assert.rejects(access(path),e=>e.code==='ENOENT');
});
