import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveHintScheduler} from '../server/live/hints.mjs';
const mint='11111111111111111111111111111111';
test('price hints flush after50ms while regular topics retain250ms coalescing',()=>{
 let now=1000,id=0;const timers=new Map(),calls=[];
 const hints=createLiveHintScheduler({hub:{refreshDemanded:(path,at)=>calls.push({path,at})},now:()=>now,setTimer:(fn,ms)=>{timers.set(++id,{fn,at:now+ms});return id;},clearTimer:id=>timers.delete(id)});
 const advance=ms=>{now+=ms;for(const [id,row]of timers)if(row.at<=now){timers.delete(id);row.fn();}};
 hints.invalidate(mint);advance(10);for(let i=0;i<100;i++)hints.invalidate(mint);
 assert.equal(timers.size,2);advance(39);assert.equal(calls.length,0);advance(1);
 assert.deepEqual(calls,[{path:`/api/tokens/${mint}/onchain`,at:1010}]);
 advance(200);assert.ok(calls.some(row=>row.path.endsWith('/trades')));assert.equal(new Set(calls.map(row=>row.path)).size,calls.length);
 hints.invalidate(mint);hints.stop();assert.equal(timers.size,0);hints.invalidate(mint);assert.equal(timers.size,0);
});
