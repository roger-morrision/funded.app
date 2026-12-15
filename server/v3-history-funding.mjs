import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {financialRecordNetwork} from './financial-network.mjs';
import {v3RewardFundingDestination} from './v3-reward-funding-destination.mjs';
import {batchWithdrawalId,validBatchRow,MAX_RECIPIENT_BATCH} from './v3-batch-funding.mjs';
import {MAX_X_BATCH} from './v3-x-claim-batch.mjs';
import {v3ReferralEntitlement} from './v3-referral-entitlement.mjs';

const signature=/^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

function share(kind,row,settlement,launch){
  const plan=settlement.allocationPlan;
  if(kind==='referral'){
    const entitlement=v3ReferralEntitlement({settlement,plan,level:row.level});
    assert(entitlement&&entitlement.recipient===row.recipient);
    return entitlement.amount;
  }
  if(kind==='operations')return plan.protocol.operationsLamports;
  if(kind==='community')return plan.protocol.communityLamports;
  if(kind==='holder-reward')return plan.creatorDirected.holderLamports;
  if(kind==='creator-reward'){
    assert(String(plan.creatorDirected.xUserId)===String(launch.xUserId)&&row.holderAmount==='0');
    return plan.creatorDirected.xLamports;
  }
  assert(kind==='creator-wallet'&&row.recipient===launch.creatorWallet);
  return plan.creatorDirected.walletLamports;
}

// A native withdrawal proves the total, not the per-collection breakdown.
// Rejoin the entire frozen membership before even a cached receipt can count.
// Direct payout readers need only load the first member's shared transaction.
export function checkHistoryFundingBatch({state,kind,row,cluster}){
  if(!row?.batch)return {first:true,members:[]};
  const {batch,mint,programId,level}=row;
  const launch=state.launches?.[mint],route=launch?.pumpFeeRoute;
  const {ledger,category}=v3RewardFundingDestination(kind,level);
  const network=record=>financialRecordNetwork(record,cluster,{legacyDevnet:true});
  // Direct recipient claims historically grouped every payable collection.
  // Preserve those above the keeper limit within the 128-row history bound.
  const limit=kind==='creator-reward'?MAX_X_BATCH:kind==='creator-wallet'||kind==='referral'?128:MAX_RECIPIENT_BATCH;
  assert(Array.isArray(batch.sources)&&batch.sources.length<=limit
    &&validBatchRow(row,row.collectionSignature)&&!row.residualPlanHash);
  assert(financialRecordNetwork(launch,cluster)&&launch.onchainVerified===true
    &&route.scope==='per-mint-v3'&&route.programId===programId&&signature.test(row.signature));
  const settlements=new Set(),members=[];
  for(const {source,amount} of batch.sources){
    const key=kind==='referral'?source+':'+level:source;
    const member=state[ledger]?.[key],collection=state.collections?.[source],settlement=state.v3Settlements?.[source];
    assert(network(member)&&member.status==='finalized'&&member.balanceDeltaVerified===true
      &&member.collectionSignature===source&&member.signature===row.signature
      &&member.amount===amount&&member.recipient===row.recipient&&member.category===category
      &&member.mint===mint&&member.programId===programId&&member.protectedPolicy===row.protectedPolicy
      &&!member.residualPlanHash&&(kind!=='referral'||member.level===level)
      &&(member.batchTotalAmount===undefined||member.batchTotalAmount===batch.totalAmount)
      &&isDeepStrictEqual(member.batch,batch));
    assert(signature.test(source)&&financialRecordNetwork(collection,cluster)&&collection.signature===source
      &&collection.mint===mint&&collection.scope==='per-mint-v3'&&collection.programId===programId
      &&(collection.router===undefined||collection.router===route.router)
      &&collection.status==='collected'&&collection.onchainVerified===true);
    const plan=settlement?.allocationPlan;
    assert(network(settlement)&&settlement.mint===mint&&settlement.collectionSignature===source
      &&(settlement.programId===undefined||settlement.programId===programId)
      &&(settlement.router===undefined||settlement.router===route.router)
      &&settlement.status==='finalized'&&signature.test(settlement.settlementSignature)
      &&!settlements.has(settlement.settlementSignature)&&network(plan)&&plan.status==='allocated-not-funded'
      &&(plan.sourceCollectionSignature===undefined||plan.sourceCollectionSignature===source)
      &&(plan.settlementSignature===undefined||plan.settlementSignature===settlement.settlementSignature)
      &&(plan.programId===undefined||plan.programId===programId)&&(plan.mint===undefined||plan.mint===mint)
      &&share(kind,member,settlement,launch)===amount);
    settlements.add(settlement.settlementSignature);
    members.push({member,collection,settlement});
  }
  const domain=kind==='referral'?'referral-'+level:kind;
  assert.equal(batchWithdrawalId(domain,settlements).toString('hex'),batch.withdrawalId);
  return {first:batch.sources[0].source===row.collectionSignature,members};
}

// Check retained receipt facts against native evidence, including on a cache
// hit. A later settlement cannot supply an earlier withdrawal.
export function checkHistoryFundingProof(members,proof){
  for(const {member,collection,settlement} of members){
    for(const field of ['beneficiary','withdrawal','vault','feePayer','feeLamports','slot','blockTime','approval','authorization','holderAmount']){
      if(Object.hasOwn(member,field))assert.equal(member[field],proof[field]);
    }
    for(const [earlier,later] of [[collection,settlement],[collection,proof],[settlement,proof]]){
      if(earlier.slot!==undefined)assert(Number.isSafeInteger(earlier.slot)&&earlier.slot>0
        &&(later.slot===undefined||earlier.slot<=later.slot));
      if(earlier.blockTime!=null)assert(Number.isSafeInteger(earlier.blockTime)&&earlier.blockTime>0
        &&(later.blockTime==null||earlier.blockTime<=later.blockTime));
    }
  }
}
