import test from 'node:test';
import assert from 'node:assert/strict';
import {fullPositiveCommunityDelivery} from '../scripts/devnet-e2e/community-positive-proof.mjs';
const fixture=count=>({leaves:Array.from({length:count},(_,index)=>({index,recipient:'wallet'+index,amount:'10'})),
 payments:Array.from({length:count},(_,index)=>({index,recipient:'wallet'+index,amount:'10',signature:'signature'+index,payment:'payment'+index,slot:100+index,finalized:true,balanceDeltaVerified:true})),
 claimedBaseUnits:String(count*10),reservedBaseUnits:String(count*10+7)});
test('positive delivery uses actual leaf count, including current 28-recipient manifests rather than legacy 26',()=>{
 for(const count of [1,26,28,37])assert.equal(fullPositiveCommunityDelivery(fixture(count)).recipientCount,count);
});
test('no payment count, duplicate entitlement or invented aggregate can replace exact finalized recipient proofs',()=>{
 for(const mutate of [f=>f.payments.pop(),f=>{f.payments[1].recipient=f.payments[0].recipient;},f=>{f.payments[1].payment=f.payments[0].payment;},
  f=>{f.payments[1].signature=f.payments[0].signature;},f=>{f.payments[1].amount='9';},f=>{f.payments[1].finalized=false;},
  f=>{f.payments[1].balanceDeltaVerified=false;},f=>{f.claimedBaseUnits='259';},f=>{f.reservedBaseUnits='1';},f=>{f.leaves=[];}]){
  const f=fixture(28);mutate(f);assert.throws(()=>fullPositiveCommunityDelivery(f));
 }
});
