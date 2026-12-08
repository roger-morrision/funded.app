import test from 'node:test';import assert from 'node:assert/strict';
import {offerTestLockPeriod} from '../src/features/launch/test-lock-period.js';
function fixture(t){
 const prior={document:globalThis.document,location:globalThis.location,addEventListener:globalThis.addEventListener};
 const options=[],listeners=new Map(),select={querySelector:()=>options.find(x=>x.value==='300'),prepend:option=>options.unshift(option)};
 globalThis.document={querySelector:()=>select,createElement:()=>({})};globalThis.location={hash:'#overview',pathname:'/'};globalThis.addEventListener=(type,callback)=>listeners.set(type,callback);
 t.after(()=>{for(const[key,value]of Object.entries(prior))if(value===undefined)delete globalThis[key];else globalThis[key]=value;});
 return{options,listeners};
}
test('hidden launch controls do not request reserve config; opening Create loads the verified test option once',async t=>{
 const f=fixture(t);let reads=0;const app={EXPLORE_CLUSTER:'devnet',apiRequest:async()=>{reads++;return{available:true,data:{cluster:'devnet',developerTokenLock:{lockPeriodsSeconds:[300,86400]}}};}};
 await offerTestLockPeriod(app);assert.equal(reads,0);
 location.hash='#launch';await f.listeners.get('hashchange')();assert.equal(reads,1);assert.deepEqual(f.options,[{value:'300',textContent:'5 min (Devnet test)'}]);
 await f.listeners.get('hashchange')();assert.equal(reads,1);
});
test('an unavailable configuration adds no option and can recover on a later Create visit',async t=>{
 const f=fixture(t);let ready=false;location.hash='#launch';const app={EXPLORE_CLUSTER:'devnet',apiRequest:async()=>ready?{available:true,data:{cluster:'devnet',developerTokenLock:{lockPeriodsSeconds:[300]}}}:{available:false}};
 await offerTestLockPeriod(app);assert.equal(f.options.length,0);ready=true;location.hash='#docs';await f.listeners.get('hashchange')();assert.equal(f.options.length,0);location.hash='#launch';await f.listeners.get('hashchange')();assert.equal(f.options.length,1);
});
test('Mainnet never requests the Devnet test configuration',async t=>{
 const f=fixture(t);location.hash='#launch';await offerTestLockPeriod({EXPLORE_CLUSTER:'mainnet-beta',apiRequest:()=>{throw Error('must not read');}});assert.equal(f.options.length,0);assert.equal(f.listeners.size,0);
});
test('the direct pilot URL with a trailing slash can load its verified test option',async t=>{
 const f=fixture(t);location.hash='';location.pathname='/pilot/';await offerTestLockPeriod({EXPLORE_CLUSTER:'devnet',apiRequest:async()=>({available:true,data:{cluster:'devnet',developerTokenLock:{lockPeriodsSeconds:[300]}}})});assert.equal(f.options.length,1);
});
test('rapid route events share the pending configuration request',async t=>{
 const f=fixture(t);location.hash='#launch';let reads=0,release;
 const pending=new Promise(resolve=>{release=resolve;});
 const initial=offerTestLockPeriod({EXPLORE_CLUSTER:'devnet',apiRequest:()=>{reads++;return pending;}});
 await f.listeners.get('hashchange')();await f.listeners.get('hashchange')();assert.equal(reads,1);
 release({available:true,data:{cluster:'devnet',developerTokenLock:{lockPeriodsSeconds:[300]}}});await initial;assert.equal(f.options.length,1);
});
