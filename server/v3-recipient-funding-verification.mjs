import {withFundingProofDeadline} from './v3-funding-proof-deadline.mjs';
import {retryUnavailableReadiness,readinessRejection} from './v3-launch-readiness.mjs';
import {reconcileV3Allocations} from './v3-allocation-reconciliation.mjs';
import {financialRecordNetwork} from './financial-network.mjs';

// The full cold proof remains read-only and abortable. Its local reconciliation
// can be committed only by the caller after every original validator passes.
export async function verifyRecipientFunding({connectionFactory,url,store,timeoutMs,verifyReadiness,
 rewardChainFactory,loadSettlement,programId,cluster,approvedHash,mint,launch,collection,collectionSignature,
 kind,residualHash,authority,state,settled}){
 return withFundingProofDeadline({connectionFactory,url,store,timeoutMs},async({connection,store:proofStore,signal})=>{
  const reject=(status,error)=>({rejection:{status,error}});
  const readiness=await retryUnavailableReadiness(()=>verifyReadiness({connection,programId,cluster,
   expectedProgramDataSha256:approvedHash,mint,creatorWallet:launch.creatorWallet,
   initialAuthority:launch.pumpFeeRoute.initialAuthority,split:launch.pumpFeeRoute.protocolSplit}));
  if(!readiness.ready||readiness.configuredRouter!==collection.router){const rejection=readinessRejection(readiness);return reject(rejection.status,rejection.error);}
  if(kind==='operations'&&!readiness.protectedPolicy)return reject(409,'Operations funds require the protected V3 on-chain approval policy.');
  if(residualHash&&!readiness.protectedPolicy)return reject(409,'Residual transfers require a protected V3 policy.');
  if(!residualHash&&readiness.protectedPolicy&&['creator-wallet','creator-reward','holder-reward'].includes(kind)){
   try{state=await reconcileV3Allocations({store:proofStore,connection,mint,loadSettlement,cluster});settled=state.v3Settlements[collectionSignature];}
   catch(error){signal.throwIfAborted();return reject(409,String(error.message||error));}
  }
  const chain=rewardChainFactory({connection,programId,authority,cluster,expectedProgramDataSha256:approvedHash});
  if(!(await chain.readiness()).constrainedPayouts)return reject(503,'The V3 reward vault program or current authority is not verified.');
  const proof=await loadSettlement({connection,signature:settled.settlementSignature,cluster,programId,mint,
   authority:launch.pumpFeeRoute.initialAuthority,creator:launch.creatorWallet,claimId:Buffer.from(collection.claimId,'hex'),
   expectedLamports:collection.collectedLamports,split:launch.pumpFeeRoute.protocolSplit,
   includePosition:Boolean(residualHash)||settled.allocationPlan?.allocationVersion===2});
  if(!financialRecordNetwork(proof,cluster,{legacyDevnet:true})||proof.claimId!==collection.claimId||proof.signature!==settled.settlementSignature)
   return reject(409,'Finalized V3 settlement proof is unavailable.');
  signal.throwIfAborted();return{readiness,proof,state,settled};
 });
}
