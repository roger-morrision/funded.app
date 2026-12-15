export async function claimCreatorFees({session,mint,collectionSignature,amountLamports,ensureSession,assertCurrent,request}) {
  assertCurrent(session);
  if(!await ensureSession(session))throw new Error('Sign in with your creator wallet again to claim your fees.');
  assertCurrent(session);
  const result=await request(`/api/tokens/${encodeURIComponent(mint)}/v3-creator-wallet-payout/${encodeURIComponent(collectionSignature)}`,{method:'POST',body:{}});
  assertCurrent(session);
  const proof=result.data;
  if(!proof||proof.mint!==mint||proof.collectionSignature!==collectionSignature
    ||proof.recipient!==session.address||proof.amount!==String(amountLamports))
    throw new Error(proof?.error||'Creator fee claim verification is unavailable.');
  if(proof.status==='verification-pending'&&(proof.signature
    ||proof.source==='standard-v3-claim'&&proof.originalOnly===true&&proof.wallet===session.address&&proof.signature===null))return proof;
  if(proof.status!=='finalized'||!proof.signature||proof.balanceDeltaVerified!==true)
    throw new Error(proof.error||'Payment needs verification. Check the existing claim before retrying.');
  return proof;
}

// Pays every payable collection of this token to the creator wallet in one transaction.
export async function claimCreatorFeesBatch({session,mint,ensureSession,assertCurrent,request}) {
  assertCurrent(session);
  if(!await ensureSession(session))throw new Error('Sign in with your creator wallet again to claim your fees.');
  assertCurrent(session);
  const result=await request(`/api/tokens/${encodeURIComponent(mint)}/v3-creator-wallet-claim-batch`,{method:'POST',body:{}});
  assertCurrent(session);
  const proof=result.data;
  if(proof?.status==='verifying')throw new Error(proof.message||'Verification is still running. Try again in a minute.');
  if(!proof||proof.mint!==mint||proof.wallet!==session.address&&proof.status!=='verification-pending'
    ||!Array.isArray(proof.collections)||!/^[1-9]\d*$/.test(String(proof.amountLamports)))
    throw new Error(proof?.error||'Creator fee claim verification is unavailable.');
  if(!['finalized','verification-pending'].includes(proof.status)||!proof.signature)
    throw new Error(proof.error||'Payment needs verification. Check the existing claim before retrying.');
  return proof;
}
