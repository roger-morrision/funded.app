import test from 'node:test';
import assert from 'node:assert/strict';
import {markClaimInProgress,claimInProgress,claimProgressLocked,clearClaimInProgress,CLAIM_PROGRESS_TTL_MS,CLAIM_PROGRESS_LOCK_MS} from '../src/features/shared/claim-progress-store.js';

const memory=()=>{const m=new Map();return{getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v))};};
test('an approved claim shows as in progress, then offers claim again, then expires',()=>{
 const storage=memory(),claim={kind:'x',wallet:'W',key:'M'},t=1_000_000;
 assert.equal(claimInProgress(claim,{storage,now:t}),false);
 markClaimInProgress(claim,{storage,now:t});
 assert.equal(claimProgressLocked(claim,{storage,now:t+1000}),true);
 assert.equal(claimProgressLocked(claim,{storage,now:t+CLAIM_PROGRESS_LOCK_MS+1}),false);
 assert.equal(claimInProgress(claim,{storage,now:t+CLAIM_PROGRESS_LOCK_MS+1}),true);
 assert.equal(claimInProgress(claim,{storage,now:t+CLAIM_PROGRESS_TTL_MS+1}),false);
 assert.equal(claimInProgress({...claim,wallet:'other'},{storage,now:t+1}),false);
 clearClaimInProgress(claim,{storage,now:t+2});assert.equal(claimInProgress(claim,{storage,now:t+3}),false);
});
test('broken storage never blocks a claim',()=>{
 const storage={getItem(){throw Error('x');},setItem(){throw Error('x');}};
 markClaimInProgress({kind:'x',wallet:'W',key:'M'},{storage});
 assert.equal(claimProgressLocked({kind:'x',wallet:'W',key:'M'},{storage}),false);
});
