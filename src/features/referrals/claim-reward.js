// A claim uses the wallet's existing sign-in. The server derives the destination
// and amount from the finalized entitlement and pays through its signer.
export async function claimReferralReward({session,claim,ensureSession,assertCurrent,request,resume=false}) {
  assertCurrent(session);
  if(resume&&!(claim.source==='app-trade-fee'&&claim.status==='resume-ready'&&claim.recipient===session.address
    &&claim.wallet===session.address&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(claim.signature||'')&&claim.payoutSignature===claim.signature)
    ||!resume&&claim.status==='resume-ready')throw new Error('Refresh this saved claim with its original receiving wallet.');
  if(!await ensureSession(session))throw new Error('Sign in with your wallet again to claim your reward.');
  assertCurrent(session);
  const trading=claim.source==='app-trade-fee';
  const path=trading?`/api/trade-referrals/claims/${encodeURIComponent(claim.quoteId)}/${claim.level}`
    :`/api/tokens/${encodeURIComponent(claim.mint)}/v3-referral-payout/${encodeURIComponent(claim.collectionSignature)}/${claim.level}`;
  const result=await request(path,{method:'POST',body:resume?{resumeSignature:claim.signature}:{}});
  assertCurrent(session);
  const proof=result.data;
  if(!proof||resume&&proof.signature!==claim.signature||proof.recipient!==session.address||proof.mint!==claim.mint
    ||proof.level!==claim.level||(trading
      ?proof.quoteId!==claim.quoteId||proof.amountRaw!==String(claim.amountRaw)||JSON.stringify(proof.asset)!==JSON.stringify(claim.asset)||proof.quoteMint!==claim.quoteMint||proof.quoteDecimals!==claim.quoteDecimals
      :proof.collectionSignature!==claim.collectionSignature||proof.amount!==String(claim.amountLamports)))
    throw new Error(proof?.error||'Referral claim verification is unavailable.');
  if(proof.status==='verification-pending'&&(proof.signature
    ||!trading&&proof.source==='standard-v3-claim'&&proof.originalOnly===true&&proof.wallet===session.address&&proof.signature===null))return proof;
  if(proof.status!=='finalized'||!proof.signature||proof.balanceDeltaVerified!==true)
    throw new Error(proof.error||'Payment needs verification. Check the existing claim before retrying.');
  return proof;
}

// Pays every claimable reward of one token and level in a single transaction.
export async function claimReferralRewardsBatch({session,mint,level,ensureSession,assertCurrent,request}) {
  assertCurrent(session);
  if(!await ensureSession(session))throw new Error('Sign in with your wallet again to claim your reward.');
  assertCurrent(session);
  const result=await request(`/api/tokens/${encodeURIComponent(mint)}/v3-referral-claim-batch/${level}`,{method:'POST',body:{}});
  assertCurrent(session);
  const proof=result.data;
  if(proof?.status==='verifying')throw new Error(proof.message||'Verification is still running. Try again in a minute.');
  if(!proof||proof.mint!==mint||proof.level!==level||!Array.isArray(proof.collections)
    ||!/^[1-9]\d*$/.test(String(proof.amountLamports)))
    throw new Error(proof?.error||'Referral claim verification is unavailable.');
  if(!['finalized','verification-pending'].includes(proof.status)||!proof.signature)
    throw new Error(proof.error||'Payment needs verification. Check the existing claim before retrying.');
  return proof;
}
