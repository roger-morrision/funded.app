import {PublicKey} from '@solana/web3.js';
import {financialRecordNetwork} from './financial-network.mjs';
import {v3ReferralEntitlement} from './v3-referral-entitlement.mjs';
import {v3DisbursementId} from './v3-disbursement-id.mjs';
import {isDeepStrictEqual} from 'node:util';
import {loadRowFunding} from './v3-batch-funding.mjs';

export const pendingV3Claim=({row,mint,collectionSignature,category,level,cluster})=>({
  status:'verification-pending',signature:row.signature,mint,collectionSignature,category,
  ...(level?{level}:{}),recipient:row.recipient,amount:row.amount,cluster,retryable:true,
  message:'Payment verification is pending. Check this existing claim again.',
});

// Only frozen entitlement and exact finalized funding evidence can complete a
// replay. A bounded unavailable/ambiguous proof always keeps the saved signature.
export async function recoverRecipientV3Claim({recipientClaim,kind,level,claimSession,settled,
  collectionSignature,state,store,ledger,solanaCluster,mint,programId,launch,authority,claimRead,
  loadFunding,retryState}){
  const result=(status,data)=>({status,data});
  const category=kind==='referral'?level+1:0;
    // Frozen attribution rejects other wallets before any RPC work.
    if(recipientClaim&&kind==='referral'){
      let entitlement;
      try{entitlement=v3ReferralEntitlement({settlement:settled,plan:settled.allocationPlan,level});}
      catch{return result(409,{error:'The V3 referral attribution is invalid.'});}
      if(!entitlement)return result(409,{error:'No payable referral entitlement exists for this level.'});
      if(claimSession.wallet!==entitlement.recipient)return result(403,{error:'This referral reward belongs to a different wallet.'});
    }
    const savedKey=kind==='referral'?`${collectionSignature}:${level}`:collectionSignature;
    const savedClaim=recipientClaim?state[ledger]?.[savedKey]:null;
    if(savedClaim?.signature){
      const expectedAmount=kind==='referral'
        ?v3ReferralEntitlement({settlement:settled,plan:settled.allocationPlan,level}).amount
        :settled.allocationPlan.creatorDirected?.walletLamports;
      const expectedRecipient=kind==='referral'?settled.referralUpline[level-1]:launch.creatorWallet;
      if(!financialRecordNetwork(savedClaim,solanaCluster,{legacyDevnet:true})
        ||savedClaim.mint!==mint||savedClaim.programId!==programId||savedClaim.collectionSignature!==collectionSignature
        ||savedClaim.category!==category||savedClaim.recipient!==expectedRecipient||savedClaim.amount!==expectedAmount
        ||kind==='referral'&&savedClaim.level!==level)
        return result(409,{error:'The saved claim conflicts with its immutable entitlement.'});
      // Recovery needs this exact payout's proof, not unrelated readiness or
      // cumulative allocation scans. No ambiguous payment authorizes a send.
      let funded,retry;
      try{
        ({funded,retry}=await claimRead(async({connection})=>{
          const funded=await loadRowFunding(loadFunding,savedClaim,{connection,signature:savedClaim.signature,programId,mint,cluster:solanaCluster,
            authority:authority.publicKey,creator:launch.creatorWallet,initialAuthority:launch.pumpFeeRoute.initialAuthority,
            withdrawalId:v3DisbursementId(kind==='referral'?`referral-${level}`:kind,settled.settlementSignature),
            category,amount:BigInt(expectedAmount),recipient:new PublicKey(expectedRecipient),split:launch.pumpFeeRoute.protocolSplit,
            protectedPolicy:true,beneficiary:kind==='creator-wallet'?0:category+2,holderAmount:0n},collectionSignature);
          if(funded&&financialRecordNetwork(funded,solanaCluster,{legacyDevnet:true})
            &&funded.signature===savedClaim.signature&&funded.mint===mint&&funded.programId===programId
            &&funded.recipient===expectedRecipient&&funded.amount===expectedAmount
            &&funded.category===category&&funded.balanceDeltaVerified===true)return{funded};
          if(savedClaim.status==='finalized')return{};
          return{retry:await retryState({connection,signatures:[savedClaim.signature],blockhash:savedClaim.blockhash,
            receiptAddress:savedClaim.receiptAddress,lastValidBlockHeight:savedClaim.lastValidBlockHeight})};
        }));
      }catch{return result(202,pendingV3Claim({row:savedClaim,mint,collectionSignature,category,level,cluster:solanaCluster}));}
      if(funded){
        const result=await store.update(current=>{
          const row=current[ledger]?.[savedKey];
          if(row?.signature!==savedClaim.signature||row.recipient!==expectedRecipient||row.amount!==expectedAmount
            ||!isDeepStrictEqual(row.batch,savedClaim.batch))return null;
          if(!isDeepStrictEqual(current.v3Settlements?.[collectionSignature]?.allocationPlan,settled.allocationPlan)
            ||current.v3Settlements[collectionSignature].status!=='finalized'
            ||kind==='creator-wallet'&&current.launches?.[mint]?.creatorWallet!==claimSession.wallet
            ||kind==='referral'&&current.v3Settlements[collectionSignature].referralUpline?.[level-1]!==claimSession.wallet)return null;
          return current[ledger][savedKey]={...funded,...(savedClaim.batch?{batch:savedClaim.batch}:{}),collectionSignature,...(level?{level}:{}),status:'finalized',
            finalizedAt:row.finalizedAt||new Date().toISOString()};
        });
        return result?{status:200,data:result}:{status:409,data:{error:'Claim state changed during recovery.'}};
      }
      if(savedClaim.status==='finalized')return result(409,{error:'Saved V3 funding lacks exact finalized proof.'});
      if(!retry?.retry)return result(202,pendingV3Claim({row:savedClaim,mint,collectionSignature,category,level,cluster:solanaCluster}));
    }
  return null;
}
