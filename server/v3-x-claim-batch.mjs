import {createHash} from 'node:crypto';

// One manual X claim can pay several collections of a token in a single payout.
// Each collection keeps its own claim and funding record; the combined payout is
// one direct schedule whose `batch.sources` lists every member in sorted order.
export const MAX_X_BATCH=20;

export const xBatchId=claimKeys=>'xb'+createHash('sha256')
  .update('funded.v3.x-claim-batch.v1:'+[...claimKeys].sort().join(',')).digest('hex').slice(0,40);

export const xClaimScheduleId=(claimKey,claim)=>`direct:x:${claim?.batchId||claimKey}`;

// What the payout record behind an X claim must show. Single claims pay their own
// amount from their own funding; batched claims pay the sum of every member.
export function xClaimPayoutExpectation(claimKey,claim,schedule){
  if(!claim?.batchId)return {ok:true,sourceId:claimKey,total:claim?.amountLamports,fundingSignature:claim?.fundingSignature};
  const list=schedule?.batch?.sources;
  if(!Array.isArray(list)||list.length<2||schedule.sourceId!==claim.batchId)return {ok:false};
  let total=0n;
  for(const item of list){
    if(!item||typeof item.source!=='string'||!/^[1-9]\d*$/.test(String(item.amount))||typeof item.fundingSignature!=='string')return {ok:false};
    total+=BigInt(item.amount);
  }
  const sources=list.map(item=>item.source);
  const mine=list.find(item=>item.source===claimKey);
  if(!mine||mine.amount!==claim.amountLamports||mine.fundingSignature!==claim.fundingSignature
    ||sources.join()!==[...sources].sort().join()||xBatchId(sources)!==claim.batchId)return {ok:false};
  return {ok:true,sourceId:claim.batchId,total:String(total),fundingSignature:list[0].fundingSignature};
}

// Claim records behind an X payout schedule: the single claim it was made for, or
// every member of a batched payout.
export function xScheduleClaims(state,schedule){
  const direct=state?.v3XClaims?.[schedule?.sourceId];
  if(direct&&!direct.batchId)return [direct];
  return Object.values(state?.v3XClaims||{}).filter(claim=>claim.batchId&&claim.batchId===schedule?.sourceId);
}
