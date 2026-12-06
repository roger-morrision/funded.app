// X ownership is checked by the server; wallet ownership uses the existing sign-in.
export async function claimXReward({session,mint,collectionSignature,amountLamports,ensureSession,assertCurrent,request}) {
  assertCurrent(session);
  if(!await ensureSession(session))throw new Error('Sign in with your receiving wallet to claim this reward.');
  assertCurrent(session);
  const result=await request(`/api/tokens/${encodeURIComponent(mint)}/v3-x-claim/${encodeURIComponent(collectionSignature)}/execute`,{method:'POST',body:{}});
  assertCurrent(session);
  const proof=result.data;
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
    if(attempt>=maxPolls)throw new Error('Still verifying this claim on-chain. Check the Rewards list again in a few minutes before retrying.');
    onVerifying(proof,attempt+1,maxPolls);
    await sleep(pollMs);
    assertCurrent(session);
  }
  onStep('finalize');
  if(!proof||proof.mint!==mint||proof.wallet!==session.address||!Array.isArray(proof.collections)
    ||!/^[1-9]\d*$/.test(String(proof.amountLamports)))
    throw new Error(proof?.error||'X reward claim verification is unavailable.');
  if(proof.status!=='paid'||!proof.payment?.signature||proof.payment.finalized!==true
    ||proof.payment.balanceDeltaVerified!==true||proof.payment.amount!==String(proof.amountLamports))
    throw new Error(proof.error||'Payment needs verification. Check the existing claim before retrying.');
  return proof;
}
