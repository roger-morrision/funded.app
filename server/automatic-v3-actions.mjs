import {requireSolanaCluster} from '../solana-network.js';
import {holderShareFundedByCombinedRecord} from './v3-reward-funding-records.mjs';
export function automaticV3Actions(state,cluster='devnet') {
  requireSolanaCluster(cluster);
  const actions=[];
  for(const [source,settled] of Object.entries(state.v3Settlements||{})){
    const launch=state.launches?.[settled.mint],plan=settled.allocationPlan;
    if(settled.status!=='finalized'||launch?.archivedAt||launch?.onchainVerified!==true
      ||launch.cluster!==cluster||(settled.cluster||'devnet')!==cluster||(plan?.cluster||'devnet')!==cluster||plan?.status!=='allocated-not-funded')continue;
    // Holder and X shares are both funded into the coin's reward vault when fees settle
    // (app-paid), so an X claim only needs the receiving wallet to approve its payout.
    const rows=[['holder-reward-funding','v3HolderRewardFunding',plan.creatorDirected?.holderLamports],
      ['creator-reward-funding','v3CreatorRewardFunding',plan.creatorDirected?.xLamports],
      ['community-funding','v3CommunityFunding',plan.protocol?.communityLamports],
      ['operations-payout','v3OperationsPayout',plan.protocol?.operationsLamports]];
    for(const [action,ledger,amount,level] of rows){
      const key=level?`${source}:${level}`:source;
      // A signed transfer that is still unverified is re-requested so its recovery path can finalize it;
      // batch rows are recovered by their own batch action.
      const prior=state[ledger]?.[key],recoverable=prior?.status==='verification-pending'&&!prior.batch;
      if(!/^[1-9]\d*$/.test(String(amount||''))||prior&&!recoverable)continue;
      // A wallet-paid X funding keeps its own original; only its claim may finish it.
      if(action==='creator-reward-funding'&&prior?.xWalletPreFunding)continue;
      // An older combined transfer already moved the holder share.
      if(action==='holder-reward-funding'&&holderShareFundedByCombinedRecord(state,source,plan.creatorDirected))continue;
      actions.push({mint:settled.mint,collectionSignature:source,action,...(level?{level}:{})});
    }
  }
  return actions;
}
