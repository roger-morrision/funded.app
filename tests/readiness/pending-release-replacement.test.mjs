import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join,resolve,sep} from 'node:path';
import {prepareRelease,loadRelease,replacePendingRelease,applyRelease} from '../../scripts/funded-release.mjs';
import {servicesFor} from '../../scripts/verify-deployment-readiness.mjs';

function fixture(t){
  const root=fs.mkdtempSync(join(os.tmpdir(),'funded-pending-test-')),stateDir=join(root,'state');
  t.after(()=>{assert(resolve(root).startsWith(resolve(os.tmpdir())+sep));fs.rmSync(root,{recursive:true,force:true});});
  function release(letter,extra={}){
    const frontend=join(root,'frontend-'+letter);fs.mkdirSync(frontend);
    fs.writeFileSync(join(frontend,'build-settings.json'),JSON.stringify({cluster:'devnet',mainnetEnabled:false,sourceDigest:letter.repeat(64)}));
    const config={name:'fixture',services:{},volumes:{data:{name:'fixture_data'}},networks:{default:{name:'fixture_default'}}};
    for(const name of ['app','fee-collector','buyback-worker','agency-buyback-worker','agency-worker'])config.services[name]={
      environment:{SOLANA_CLUSTER:'devnet',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:'fixture-router',FUNDED_V3_PROGRAM_DATA_SHA256:'7'.repeat(64),...extra},
      volumes:[{type:'volume',source:'data',target:'/app/data'}],networks:{default:{}}};
    config.services.app.volumes.push({type:'bind',source:frontend,target:'/app/dist',read_only:true});
    const manifest=prepareRelease({config,image:'sha256:'+letter.repeat(64),revision:letter.repeat(40),origin:'https://fixture.example',stateDir});
    return loadRelease(stateDir,manifest.id);
  }
  const a=release('a'),b=release('b'),c=release('c');let current=b,failCandidate=false,envDrift=false,upCount=0;
  const ref=r=>({id:r.id,manifestHash:r.manifestHash});
  fs.writeFileSync(join(stateDir,'state.json'),JSON.stringify({current:ref(a)}));
  fs.writeFileSync(join(stateDir,'pending.json'),JSON.stringify({operation:'deploy',target:ref(b),previous:ref(a)}));
  const io={
    image:async image=>{const r=[a,b,c].find(row=>row.image===image);assert(r);return{Id:r.image,Config:{Labels:{'org.opencontainers.image.revision':r.revision},Env:['FUNDED_BUILD_ID='+r.revision]}};},
    preflight:async()=>{},wait:async()=>{},
    containers:async()=>{
      const config=JSON.parse(fs.readFileSync(current.composeFile));
      return servicesFor(config).map(name=>({Image:current.image,State:{Status:'running',Health:{Status:current.id===b.id&&name==='buyback-worker'||failCandidate&&current.id===c.id?'unhealthy':'healthy'}},
        Config:{Env:Object.entries({...config.services[name].environment,...(envDrift&&name==='app'?{UNEXPECTED:'value',FUNDED_V3_PROGRAM_DATA_SHA256:'9'.repeat(64)}:{})}).map(([k,v])=>`${k}=${v}`),
          Labels:{'com.docker.compose.project':'fixture','com.docker.compose.service':name,'org.opencontainers.image.revision':current.revision,
            ...(name==='app'?{'vip.funded.frontend.revision':current.revision,'vip.funded.frontend.digest':current.frontendDigest}:{})}}}));
    },
    publicChecks:async()=>({status:{cluster:'devnet',build:current.revision},frontend:{cluster:'devnet',mainnetEnabled:false,sourceDigest:current.frontendDigest},
      fees:{policy:{tradeBps:100}},launch:{developerTokenLock:{ready:true,lockSeconds:43200}}}),
    up:async next=>{upCount++;current=next;},
  };
  return{a,b,c,stateDir,io,release,ref,setFail:()=>{failCandidate=true;},setEnvDrift:()=>{envDrift=true;},
    get upCount(){return upCount;},read:name=>JSON.parse(fs.readFileSync(join(stateDir,name))),
    replace:()=>replacePendingRelease({stateDir,id:c.id,reason:'Existing pending worker times out; identical runtime settings and tested replacement.'},io)};
}

test('an unhealthy pending application can be replaced without losing its journal or accepted rollback',async t=>{
  const f=fixture(t),result=await f.replace();assert.equal(result.ready,true);
  const state=f.read('state.json');assert.equal(state.current.id,f.c.id);assert.equal(state.previous.id,f.a.id);
  assert.equal(fs.existsSync(join(f.stateDir,'pending.json')),false);
  const archived=fs.readdirSync(f.stateDir).filter(name=>name.startsWith('pending-replacement-'));assert.equal(archived.length,1);
  assert.equal(f.read(archived[0]).pending.target.id,f.b.id);assert.equal(f.read(archived[0]).rollback.id,f.a.id);
});
test('a replacement that fails normal acceptance never advances the accepted state',async t=>{
  const f=fixture(t);f.setFail();await assert.rejects(f.replace(),/acceptance failed/);
  assert.equal(f.read('state.json').current.id,f.a.id);assert.equal(f.read('pending.json').target.id,f.c.id);
  assert.equal(f.read('pending.json').previous.id,f.a.id);
});
test('changed financial limits are rejected before changing the pending target',async t=>{
  const f=fixture(t),changed=f.release('d',{FUNDED_V3_BUYBACK_MAX_ORDER_LAMPORTS:'999999'});
  await assert.rejects(replacePendingRelease({stateDir:f.stateDir,id:changed.id,reason:'A concrete operator recovery reason with changed limits.'},f.io),/runtime configuration/);
  assert.equal(f.upCount,0);assert.equal(f.read('pending.json').target.id,f.b.id);
});
test('a changed program pin is rejected before any deployment',async t=>{
  const f=fixture(t),changed=f.release('d',{FUNDED_V3_PROGRAM_DATA_SHA256:'8'.repeat(64)});
  await assert.rejects(replacePendingRelease({stateDir:f.stateDir,id:changed.id,reason:'A concrete operator recovery reason with a different pin.'},f.io),/runtime configuration/);
  assert.equal(f.upCount,0);
});
test('runtime environment drift rejects replacement even when labels and images match',async t=>{
  const f=fixture(t);f.setEnvDrift();await assert.rejects(f.replace(),/Running environment differs/);
  assert.equal(f.read('pending.json').target.id,f.b.id);assert.equal(f.upCount,0);
});
test('an unavailable rollback image rejects replacement before modifying the pending journal',async t=>{
  const f=fixture(t),original=f.io.image;f.io.image=async id=>{if(id===f.a.image)throw Error('Rollback image unavailable');return original(id);};
  await assert.rejects(f.replace(),/Rollback image unavailable/);assert.equal(f.read('pending.json').target.id,f.b.id);assert.equal(f.upCount,0);
});

for(const failure of ['startup','acceptance'])test(`retrying a rollback after ${failure} failure keeps the original recovery target`,async t=>{
  const f=fixture(t);fs.unlinkSync(join(f.stateDir,'pending.json'));
  fs.writeFileSync(join(f.stateDir,'state.json'),JSON.stringify({current:f.ref(f.b),previous:f.ref(f.a)}));
  const originalUp=f.io.up,originalContainers=f.io.containers,selected=[];let fail=true;
  f.io.up=async next=>{selected.push(next.id);if(fail&&failure==='startup')throw Error('Transient startup failure');await originalUp(next);};
  f.io.containers=async()=>{const rows=await originalContainers();if(fail&&failure==='acceptance')for(const row of rows)row.State.Health.Status='unhealthy';return rows;};
  await assert.rejects(applyRelease({stateDir:f.stateDir,rollback:true},f.io),failure==='startup'?/Transient startup failure/:/acceptance failed/);
  assert.equal(f.read('state.json').current.id,f.b.id);assert.equal(f.read('pending.json').target.id,f.a.id);assert.equal(f.read('pending.json').operation,'rollback');
  fail=false;const result=await applyRelease({stateDir:f.stateDir,rollback:true},f.io);assert(result.ready);
  assert.deepEqual(selected,[f.a.id,f.a.id]);assert.equal(f.read('state.json').current.id,f.a.id);assert.equal(f.read('state.json').previous.id,f.b.id);
  assert.equal(fs.existsSync(join(f.stateDir,'pending.json')),false);
});

test('an untagged pre-acceptance journal requires reconciliation because either operation can produce it',async t=>{
  const f=fixture(t);fs.writeFileSync(join(f.stateDir,'state.json'),JSON.stringify({current:f.ref(f.b),previous:f.ref(f.a)}));
  fs.writeFileSync(join(f.stateDir,'pending.json'),JSON.stringify({target:f.ref(f.a),previous:f.ref(f.b)}));
  await assert.rejects(applyRelease({stateDir:f.stateDir,rollback:true},f.io),/verify and reconcile its journal/);assert.equal(f.upCount,0);assert.equal(f.read('state.json').current.id,f.b.id);
});

test('rolling back an unfinished forward deployment still restores its accepted predecessor',async t=>{
  const f=fixture(t);const result=await applyRelease({stateDir:f.stateDir,rollback:true},f.io);
  assert(result.ready);assert.equal(f.read('state.json').current.id,f.a.id);
});

test('an accepted rollback with a leftover journal remains on its recovery target',async t=>{
  const f=fixture(t);fs.writeFileSync(join(f.stateDir,'state.json'),JSON.stringify({current:f.ref(f.a),previous:f.ref(f.b)}));
  fs.writeFileSync(join(f.stateDir,'pending.json'),JSON.stringify({operation:'rollback',target:f.ref(f.a),previous:f.ref(f.b)}));
  const result=await applyRelease({stateDir:f.stateDir,rollback:true},f.io);assert(result.ready);assert.equal(f.read('state.json').current.id,f.a.id);assert.equal(f.read('state.json').previous.id,f.b.id);
});

test('an already accepted legacy journal requires reconciliation rather than guessing rollback direction',async t=>{
  const f=fixture(t);fs.writeFileSync(join(f.stateDir,'pending.json'),JSON.stringify({target:f.ref(f.a),previous:f.ref(f.b)}));
  await assert.rejects(applyRelease({stateDir:f.stateDir,rollback:true},f.io),/verify and reconcile its journal/);assert.equal(f.upCount,0);
});

test('a tagged normal deploy of an existing predecessor rolls back to its accepted current release',async t=>{
  const f=fixture(t);fs.writeFileSync(join(f.stateDir,'state.json'),JSON.stringify({current:f.ref(f.b),previous:f.ref(f.a)}));
  fs.writeFileSync(join(f.stateDir,'pending.json'),JSON.stringify({operation:'deploy',target:f.ref(f.a),previous:f.ref(f.b)}));
  const containers=f.io.containers;f.io.containers=async()=>{const rows=await containers();for(const row of rows)row.State.Health.Status='healthy';return rows;};
  const result=await applyRelease({stateDir:f.stateDir,rollback:true},f.io);assert(result.ready);assert.equal(f.read('state.json').current.id,f.b.id);
});

test('resuming a tagged rollback through deploy preserves its direction for a later rollback retry',async t=>{
  const f=fixture(t);fs.writeFileSync(join(f.stateDir,'state.json'),JSON.stringify({current:f.ref(f.b),previous:f.ref(f.a)}));
  fs.writeFileSync(join(f.stateDir,'pending.json'),JSON.stringify({operation:'rollback',target:f.ref(f.a),previous:f.ref(f.b)}));
  const up=f.io.up;f.io.up=async()=>{throw Error('Transient startup failure');};
  await assert.rejects(applyRelease({stateDir:f.stateDir,id:f.a.id},f.io),/Transient startup failure/);assert.equal(f.read('pending.json').operation,'rollback');
  f.io.up=up;const result=await applyRelease({stateDir:f.stateDir,rollback:true},f.io);assert(result.ready);assert.equal(f.read('state.json').current.id,f.a.id);
});
