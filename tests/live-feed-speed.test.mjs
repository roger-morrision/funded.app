import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveHub} from '../server/live/hub.mjs';
const mint='11111111111111111111111111111111',path=`/api/tokens/${mint}/onchain`;
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const clock=()=>{let at=1000,id=0;const timers=new Map();return {now:()=>at,setTimer:(fn,ms)=>{timers.set(++id,{fn,at:at+ms});return id;},clearTimer:id=>timers.delete(id),advance:ms=>{at+=ms;for(const [id,row]of timers)if(row.at<=at){timers.delete(id);row.fn();}},pending:()=>timers.size};};

test('onchain snapshots proceed while history is blocked without adding token concurrency',async t=>{
 let release;const blocked=new Promise(resolve=>{release=resolve;});
 const hub=createLiveHub({maxTokenConcurrent:4,read:async p=>{if(!p.endsWith('/onchain'))await blocked;return {status:200,body:'{}'};}});
 t.after(()=>{release();hub.stop();});
 const history=['overview','trades','holders','chat'].map(suffix=>hub.load(`/api/tokens/${mint}/${suffix}`,{waitMs:20}));
 await turn();
 const result=await hub.load(path,{waitMs:40});
 assert.equal(result?.status,200,'a price snapshot must not wait for a history slot');
 const s=hub.stats();assert.equal(s.lanes.token.active,3);assert.ok(s.activeRefreshes<=4);
 release();await Promise.all(history);
});

test('dirty onchain refreshes retain the latest state and a250ms start floor',async t=>{
 const timer=clock(),reads=[];let version=1;
 const hub=createLiveHub({...timer,read:async()=>{reads.push(timer.now());return {status:200,body:JSON.stringify({version})};}});t.after(()=>hub.stop());
 await hub.load(path);version=2;timer.advance(10);hub.refreshDemanded(path,1010);await turn();
 version=3;timer.advance(10);hub.refreshDemanded(path,1020);await turn();
 assert.equal(reads.length,1,'burst invalidations must wait for the start floor');assert.equal(timer.pending(),1);
 timer.advance(229);await turn();assert.equal(reads.length,1);
 timer.advance(1);await turn();assert.deepEqual(reads,[1000,1250]);assert.equal(JSON.parse(hub.snapshot(path).body).version,3);
});

test('inflight onchain invalidations pace one followup and shutdown cancels pending work',async()=>{
 const timer=clock();let reads=0,finish;
 const hub=createLiveHub({...timer,read:()=>{reads++;return new Promise(resolve=>{finish=resolve;});}});
 const loading=hub.load(path);await turn();timer.advance(20);hub.refreshDemanded(path,1020);hub.refreshDemanded(path,1020);
 finish({status:200,body:'{}'});await loading;await turn();assert.equal(reads,1);assert.equal(timer.pending(),1);
 hub.stop();assert.equal(timer.pending(),0);timer.advance(1000);await turn();assert.equal(reads,1);
});

test('a one-slot token override never adds a second price slot',async t=>{
 let release;const blocked=new Promise(resolve=>{release=resolve;});
 const hub=createLiveHub({maxTokenConcurrent:1,read:async()=>{await blocked;return {status:200,body:'{}'};}});t.after(()=>{release();hub.stop();});
 const a=hub.load(`/api/tokens/${mint}/overview`,{waitMs:20}),b=hub.load(path,{waitMs:20});await turn();assert.equal(hub.stats().activeRefreshes,1);release();await Promise.all([a,b]);
});

test('repeated bursts stay bounded to four starts per second plus the initial read',async t=>{
 const timer=clock(),starts=[];let version=0;
 const hub=createLiveHub({...timer,read:async()=>{starts.push(timer.now());return {status:200,body:JSON.stringify({version})};}});t.after(()=>hub.stop());await hub.load(path);
 for(let cycle=0;cycle<4;cycle++){
  for(let i=0;i<1000;i++){version++;hub.refreshDemanded(path,timer.now());}
  assert.equal(timer.pending(),1);timer.advance(250);await turn();
 }
 assert.deepEqual(starts,[1000,1250,1500,1750,2000]);assert.equal(JSON.parse(hub.snapshot(path).body).version,4000);
 assert.equal(hub.stats().queuedRefreshes,0);
});

test('a slow price reader does not block other prices from idle token capacity',async t=>{
 let release;const blocked=new Promise(resolve=>{release=resolve;});const other=`/api/tokens/${mint.slice(0,-1)}2/onchain`;
 const hub=createLiveHub({read:async p=>{if(p===path)await blocked;return {status:200,body:'{}'};}});t.after(()=>{release();hub.stop();});
 const slow=hub.load(path,{waitMs:50});await turn();
 assert.equal((await hub.load(other,{waitMs:30}))?.status,200);assert.ok(hub.stats().activeRefreshes<=4);release();await slow;
});

test('queued history gets a turn while prices are borrowing all token slots',async t=>{
 const waiting=new Map(),started=[];
 const hub=createLiveHub({read:p=>{started.push(p);return new Promise(resolve=>waiting.set(p,resolve));}});t.after(()=>{hub.stop();for(const resolve of waiting.values())resolve({status:200,body:'{}'});});
 const prices=[2,3,4,5,6].map(n=>`/api/tokens/${mint.slice(0,-1)}${n}/onchain`);
 const reads=prices.map(p=>hub.load(p,{waitMs:50}));await turn();assert.equal(hub.stats().lanes.onchain.active,4);
 const history=`/api/tokens/${mint}/overview`;const readHistory=hub.load(history,{waitMs:50});await turn();
 waiting.get(prices[0])({status:200,body:'{}'});await turn();
 assert.ok(started.includes(history));assert.ok(!started.includes(prices[4]));assert.ok(hub.stats().activeRefreshes<=4);
 for(const resolve of waiting.values())resolve({status:200,body:'{}'});await turn();for(const resolve of waiting.values())resolve({status:200,body:'{}'});await Promise.all([...reads,readHistory]);
});

test('stopped hubs discard queued reads before they reach the handler',async()=>{
 let finish,reads=0;const hub=createLiveHub({maxTokenConcurrent:1,read:()=>{reads++;return new Promise(resolve=>{finish=resolve;});}});
 const first=hub.load(path),second=hub.load(`/api/tokens/${mint.slice(0,-1)}2/onchain`);await turn();hub.stop();finish({status:200,body:'{}'});await Promise.all([first,second]);
 assert.equal(reads,1);assert.equal(hub.stats().activeRefreshes,0);assert.equal(hub.stats().snapshots,0);
});

test('manual refresh still warms a previously undemanded shared topic',async()=>{
 const hub=createLiveHub({now:()=>500000,read:async()=>({status:200,body:'{}'})});hub.refreshNow('/api/callouts');await turn();assert.equal(hub.snapshot('/api/callouts')?.status,200);hub.stop();
});
