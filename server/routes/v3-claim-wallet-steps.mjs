import {isDeepStrictEqual} from 'node:util';
import {resumedClaimState} from '../v3-wallet-claim-jobs.mjs';

// Steps shared by the wallet-paid V3 payout routes. Each returns null to continue, or the
// [status, body] answer that ends the claim.

// The deployment the payout will run against is the verified one.
export async function claimReadinessAnswer({claimRead,verifyReadiness,programId,solanaCluster,approvedHash,mint,launch,router}){
 try{
  const ready=await claimRead(({connection})=>verifyReadiness({connection,programId,cluster:solanaCluster,
   expectedProgramDataSha256:approvedHash,mint,creatorWallet:launch.creatorWallet,
   initialAuthority:launch.pumpFeeRoute.initialAuthority,split:launch.pumpFeeRoute.protocolSplit}));
  if(!ready.ready||ready.configuredRouter!==router)return[503,{error:'The current claim deployment is not verified.',retryable:true}];
  return null;
 }catch{return[503,{error:'Current claim readiness is unavailable. Retry this claim.',retryable:true}];}
}

// After the wallet approved: the claim's sources and any original payment are unchanged.
export async function claimOriginalAnswer({store,state,mint,ledger,ledgerKey,recover}){
 const fresh=await resumedClaimState({store,state,mint,ledger,keys:[ledgerKey]});
 if(fresh.original){
  const original=await recover(fresh.current);
  if(original)return[original.status,original.data];
  if(!isDeepStrictEqual(fresh.current[ledger][ledgerKey],state[ledger]?.[ledgerKey]))
   return[409,{error:'The original claim changed. Review its payment before preparing again.'}];
 }
 if(fresh.changed)return[409,{error:'The frozen claim source changed. Review this claim again.'}];
 return null;
}
