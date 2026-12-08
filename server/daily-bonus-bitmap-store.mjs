import assert from 'node:assert/strict';
import {expiryObjectHash} from './reward-expiry-attempt.mjs';

// A transaction-scoped view of one genuine source payout. No evidence or other
// ledger bucket is projected into a replacement persisted state.
export function dailyBonusBitmapStore({rewardStore,day,source,snapshot,plan,cluster}){
 source=structuredClone(source);snapshot=structuredClone(snapshot);plan=structuredClone(plan);
 const frozen=structuredClone({day,source,snapshot,plan}),snapshotHash=expiryObjectHash(snapshot);
 const view=state=>{
  const parent=state.dailyBonusSnapshots?.[day],payout=parent?.payouts?.[source.collectionSignature];
  assert(parent?.status==='snapshotted'&&parent.snapshot?.day===day&&parent.snapshot.hash===snapshot.hash
   &&expiryObjectHash(parent.snapshot)===snapshotHash&&snapshot.sources?.some(row=>expiryObjectHash(row)===expiryObjectHash(source))
   &&(snapshot.cluster===cluster||cluster==='devnet'&&snapshot.cluster==null),'Daily bonus immutable source or network changed.');
  assert(payout&&expiryObjectHash(payout.manifest)===expiryObjectHash(frozen.plan.manifest)
   &&payout.cycle===plan.cycle&&payout.receiptMode==='bitmap'&&(payout.payoutAt??plan.payoutAt)===plan.payoutAt
   &&plan.cluster===cluster&&plan.manifest.asset==='SOL','Daily bonus bitmap commitment changed.');
  if(Object.hasOwn(payout,'payments'))assert(payout.payments!==null&&typeof payout.payments==='object'
   &&!Array.isArray(payout.payments)&&Object.getPrototypeOf(payout.payments)===Object.prototype,'Corrupt daily bonus payments container.');
  return{payout,row:{...plan,...payout,id:plan.id,asset:plan.manifest.asset,kind:'bonus',cutoffAt:plan.cutoffAt,payoutAt:plan.payoutAt}};
 };
 return{
  read:async()=>({schedules:{[plan.id]:structuredClone(view(await rewardStore.read()).row)}}),
  readSchedule:async id=>{assert.equal(id,plan.id);return structuredClone(view(await rewardStore.read()).row);},
  transaction:change=>rewardStore.transaction(async state=>{
   const {payout,row}=view(state),result=await change({schedules:{[plan.id]:row}});view(state);
   for(const name of ['bitmapPayoutAttempts','payoutAttempts','payments','bitmapPreparation']){
    if(Object.hasOwn(row,name))payout[name]=row[name];else delete payout[name];}
   return result;
  }),
 };
}
