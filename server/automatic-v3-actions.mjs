import {requireSolanaCluster} from '../solana-network.js';
export function automaticV3Actions(state,cluster='devnet') {
  requireSolanaCluster(cluster);
  const actions=[];
  for(const [source,settled] of Object.entries(state.v3Settlements||{})){
    const launch=state.launches?.[settled.mint],plan=settled.allocationPlan;
    if(settled.status!=='finalized'||launch?.archivedAt||launch?.onchainVerified!==true
      ||launch.cluster!==cluster||(settled.cluster||'devnet')!==cluster||(plan?.cluster||'devnet')!==cluster||plan?.status!=='allocated-not-funded')continue;
    // The creator reward (holder + X) is funded on demand when the X user claims,
    // so fee settlements do not each create a reward transaction.
    const rows=[['community-funding','v3CommunityFunding',plan.protocol?.communityLamports],
      ['operations-payout','v3OperationsPayout',plan.protocol?.operationsLamports]];
    for(const [action,ledger,amount,level] of rows){
      const key=level?`${source}:${level}`:source;
      if(!/^[1-9]\d*$/.test(String(amount||''))||state[ledger]?.[key])continue;
      actions.push({mint:settled.mint,collectionSignature:source,action,...(level?{level}:{})});
    }
  }
  return actions;
}
