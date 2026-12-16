import {automaticV3Actions} from './automatic-v3-actions.mjs';
import {MAX_RECIPIENT_BATCH} from './v3-batch-funding.mjs';

export const AUTOMATIC_BATCH_LEDGERS={'holder-reward-funding':'v3HolderRewardFunding',
  'community-funding':'v3CommunityFunding','operations-payout':'v3OperationsPayout'};

// One disbursement per token and category covers every unfunded settlement, so
// fee collections never create a payout transaction each. A lone settlement keeps
// the single-collection action. An interrupted combined transfer is re-queued
// with its exact saved members so it is finished before anything new starts.
export function batchedAutomaticV3Actions(state,cluster='devnet'){
  const groups=new Map(),out=[];
  for(const item of automaticV3Actions(state,cluster)){
    // An already signed single transfer is re-requested alone so its recovery can finish it.
    // X-share funding stays one settlement per transfer, matching its claim-side withdrawal id.
    if(!AUTOMATIC_BATCH_LEDGERS[item.action]||state[AUTOMATIC_BATCH_LEDGERS[item.action]]?.[item.collectionSignature]){out.push(item);continue;}
    const key=`${item.mint}|${item.action}`;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(item);
  }
  const open=new Set();
  for(const [action,ledger] of Object.entries(AUTOMATIC_BATCH_LEDGERS)){
    for(const row of Object.values(state[ledger]||{})){
      if(!row?.batch||row.status==='finalized'||!row.mint)continue;
      const key=`${row.mint}|${action}`;
      if(open.has(key))continue;
      open.add(key);
      out.push({mint:row.mint,action,collectionSignatures:row.batch.sources.map(item=>item.source).sort()});
    }
  }
  for(const [key,items] of groups){
    if(open.has(key))continue;
    if(items.length<2){out.push(items[0]);continue;}
    const sources=items.map(item=>item.collectionSignature).sort();
    for(let at=0;at<sources.length;at+=MAX_RECIPIENT_BATCH){
      const part=sources.slice(at,at+MAX_RECIPIENT_BATCH);
      out.push(part.length<2?{mint:items[0].mint,action:items[0].action,collectionSignature:part[0]}
        :{mint:items[0].mint,action:items[0].action,collectionSignatures:part});
    }
  }
  return out;
}
