import {requireSolanaCluster} from '../solana-network.js';
import {holderShareFundedByCombinedRecord} from './v3-reward-funding-records.mjs';
import {isPooledReferralMint,referralPoolLedger,REFERRAL_POOL_LEVELS} from './v3-referral-pool.mjs';
export function automaticV3Actions(state,cluster='devnet',env=process.env) {
  requireSolanaCluster(cluster);
  const actions=[];
  for(const [source,settled] of Object.entries(state.v3Settlements||{})){
    const launch=state.launches?.[settled.mint],plan=settled.allocationPlan;
    if(settled.status!=='finalized'||launch?.archivedAt||launch?.onchainVerified!==true
      ||launch.cluster!==cluster||(settled.cluster||'devnet')!==cluster||(plan?.cluster||'devnet')!==cluster||plan?.status!=='allocated-not-funded')continue;
    // The holder share is funded automatically. The X share is funded when its
    // owner claims, so a settlement never creates an X reward transaction itself.
    const rows=[['holder-reward-funding','v3HolderRewardFunding',plan.creatorDirected?.holderLamports],
      ['community-funding','v3CommunityFunding',plan.protocol?.communityLamports],
      ['operations-payout','v3OperationsPayout',plan.protocol?.operationsLamports],
      // Pooled referral coins sweep each referral vault to the pool wallet; others keep per-level claims.
      ...(env.FUNDED_V3_REFERRAL_POOL_ENABLED==='true'&&isPooledReferralMint(state,settled.mint)?REFERRAL_POOL_LEVELS.map(level=>
        [`referral-pool-${level}`,referralPoolLedger(level),plan.protocol?.referralLamports?.[level-1]]):[])];
    for(const [action,ledger,amount,level] of rows){
      const key=level?`${source}:${level}`:source;
      // A signed transfer that is still unverified is re-requested so its recovery path can finalize it;
      // batch rows are recovered by their own batch action.
      const prior=state[ledger]?.[key],recoverable=prior?.status==='verification-pending'&&!prior.batch;
      if(!/^[1-9]\d*$/.test(String(amount||''))||prior&&!recoverable)continue;
      // An older combined transfer already moved the holder share.
      if(action==='holder-reward-funding'&&holderShareFundedByCombinedRecord(state,source,plan.creatorDirected))continue;
      actions.push({mint:settled.mint,collectionSignature:source,action,...(level?{level}:{})});
    }
  }
  return actions;
}
