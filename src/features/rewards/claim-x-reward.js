// X ownership is checked by the server; wallet ownership uses the existing sign-in.
const pendingProof=(proof,{mint,wallet})=>{
  // A recovered original may already be paid. It must reach the complete paid
  // receipt validation below rather than being demoted to an unknown outcome.
  if(proof?.status==='paid')return;
  if(proof?.originalOnly===true||['verification-pending','awaiting-wallet-signature'].includes(proof?.status)){
    const bound=proof.mint===mint&&proof.wallet===wallet,known=bound&&typeof proof.knownUserNetworkFeesLamports==='string'&&/^(0|[1-9]\d{0,29})$/.test(proof.knownUserNetworkFeesLamports)?proof.knownUserNetworkFeesLamports:undefined;
    const scope=bound&&proof.feeSummaryScope==='captured-outer-claim'&&/^[a-f0-9]{64}$/.test(proof.outerClaimFeeScopeHash||'');
    throw Object.assign(new Error(proof.error||'This X claim needs its wallet approval or original receipt verification. Check the same claim before retrying.'),{code:'X_WALLET_CLAIM_PENDING',originalOnly:true,
      ...(known!==undefined?{knownUserNetworkFeesLamports:known,userFeeCoverage:scope&&proof.userFeeCoverage==='complete-retained-originals'?'complete-retained-originals':'partial-lower-bound',feeSummaryScope:scope?'captured-outer-claim':'unverified-scope-lower-bound',...(scope?{outerClaimFeeScopeHash:proof.outerClaimFeeScopeHash}:{})}:{})});
  }
};
export async function claimXReward({session,mint,collectionSignature,amountLamports,ensureSession,assertCurrent,request}) {
  assertCurrent(session);
  if(!await ensureSession(session))throw new Error('Sign in with your receiving wallet to claim this reward.');
  assertCurrent(session);
  const result=await request(`/api/tokens/${encodeURIComponent(mint)}/v3-x-claim/${encodeURIComponent(collectionSignature)}/execute`,{method:'POST',body:{}});
  assertCurrent(session);
  const proof=result.data;
  pendingProof(proof,{mint,wallet:session.address});
  if(!proof||proof.mint!==mint||proof.collectionSignature!==collectionSignature
    ||proof.wallet!==session.address||proof.amountLamports!==String(amountLamports))
    throw new Error(proof?.error||'X reward claim verification is unavailable.');
  if(proof.status!=='paid'||!proof.payment?.signature||proof.payment.finalized!==true
    ||proof.payment.balanceDeltaVerified!==true||proof.payment.amount!==String(amountLamports))
    throw new Error(proof.error||'Payment needs verification. Check the existing claim before retrying.');
  return proof;
}

// Pays every ready X reward of one token in a single payout. The server selects the
// collections; the total shown to the user must match what was paid.
// The server verifies every collection of a token before paying and answers 'verifying' while that
// runs; the same request is repeated until it reports the outcome.
export async function claimXRewardsBatch({session,mint,ensureSession,assertCurrent,request,onVerifying=()=>{},onStep=()=>{},maxPolls=24,pollMs=5000,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}) {
  assertCurrent(session);
  onStep('wallet');
  if(!await ensureSession(session))throw new Error('Sign in with your receiving wallet to claim this reward.');
  assertCurrent(session);
  onStep('server');
  let proof;
  for(let attempt=0;;attempt++){
    const result=await request(`/api/tokens/${encodeURIComponent(mint)}/v3-x-claim-batch/execute`,{method:'POST',body:{}});
    assertCurrent(session);
    proof=result.data;
    if(proof?.status!=='verifying')break;
    if(attempt>=maxPolls)throw Object.assign(new Error('Still verifying this claim on-chain. Check the Rewards list again in a few minutes before retrying.'),{code:'X_WALLET_CLAIM_PENDING',originalOnly:true});
    onVerifying(proof,attempt+1,maxPolls);
    await sleep(pollMs);
    assertCurrent(session);
  }
  onStep('finalize');
  pendingProof(proof,{mint,wallet:session.address});
  if(!proof||proof.mint!==mint||proof.wallet!==session.address||!Array.isArray(proof.collections)
    ||!/^[1-9]\d*$/.test(String(proof.amountLamports)))
    throw new Error(proof?.error||'X reward claim verification is unavailable.');
  if(proof.status!=='paid'||!proof.payment?.signature||proof.payment.finalized!==true
    ||proof.payment.balanceDeltaVerified!==true||proof.payment.amount!==String(proof.amountLamports))
    throw new Error(proof.error||'Payment needs verification. Check the existing claim before retrying.');
  return proof;
}
