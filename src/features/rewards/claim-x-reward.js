// X ownership is checked by the server; wallet ownership uses the existing sign-in.
import {unusableXWalletApproval,UNUSABLE_X_WALLET_APPROVAL_MESSAGE} from '../shared/wallet-claim.js';
import {lamportsToSol} from '../shared/claim-all-loop.js';
const boundUnusable=(value,identity)=>{
  if(!unusableXWalletApproval(value,identity))return null;
  const known=typeof value.knownUserNetworkFeesLamports==='string'&&/^(0|[1-9]\d{0,29})$/.test(value.knownUserNetworkFeesLamports)?value.knownUserNetworkFeesLamports:null;
  const complete=value.feeSummaryScope==='captured-outer-claim'&&/^[a-f0-9]{64}$/.test(value.outerClaimFeeScopeHash||'')&&value.userFeeCoverage==='complete-retained-originals';
  return Object.assign(new Error(UNUSABLE_X_WALLET_APPROVAL_MESSAGE+(known===null?'':` Known verified receiving-wallet network fees${complete?'':' (partial lower bound)'}: ${lamportsToSol(known)} SOL. The final reward and remaining costs remain unverified.`)),{
    code:'X_WALLET_CLAIM_PENDING',originalOnly:true,mint:identity.mint,wallet:identity.wallet,
    blockingOriginalStatus:'wallet-approval-unusable',retryable:false,walletSignatureRetained:true,authoritySigningStarted:false,
    ...(known===null?{}:{knownUserNetworkFeesLamports:known,userFeeCoverage:complete?'complete-retained-originals':'partial-lower-bound'}),
  });
};
async function requestClaim(request,path,identity,assertWalletCurrent,onClaimProgress){
  assertWalletCurrent();
  try{return await request(path,{method:'POST',body:{expectedReceivingWallet:identity.wallet},assertWalletCurrent,...(onClaimProgress?{onClaimProgress}:{})});}
  catch(error){
    const blocked=boundUnusable(error,identity);if(blocked)throw blocked;
    // An unbound or contradictory diagnostic remains an unknown pending outcome.
    if(error&&typeof error==='object'&&['blockingOriginalStatus','walletSignatureRetained','authoritySigningStarted'].some(key=>key in error)){
      const unknown=new Error(typeof error.message==='string'?error.message:'X reward claim verification is unavailable.');
      if(Number.isInteger(error.status)&&error.status>=100&&error.status<=599)unknown.status=error.status;
      if(['WALLET_CLAIM_PENDING','X_WALLET_CLAIM_PENDING','X_WALLET_APPROVAL_STOPPED','X_WALLET_ORIGINAL_PENDING','X_WALLET_PREFUNDING_REFUSED','X_WALLET_PUBLIC_RESPONSE_REFUSED','X_LEGACY_ORIGINAL_RECONCILIATION_REQUIRED','V3_PROOF_TIMEOUT','WALLET_CLAIM_CHANGED'].includes(error.code))unknown.code=error.code;
      if(typeof error.originalOnly==='boolean')unknown.originalOnly=error.originalOnly;
      throw unknown;
    }
    throw error;
  }
}
const pendingProof=(proof,{mint,wallet})=>{
  // A recovered original may already be paid. It must reach the complete paid
  // receipt validation below rather than being demoted to an unknown outcome.
  if(proof?.status==='paid')return;
  const blocked=boundUnusable(proof,{mint,wallet});if(blocked)throw blocked;
  if(proof?.originalOnly===true||['verification-pending','awaiting-wallet-signature'].includes(proof?.status)){
    const bound=proof.mint===mint&&proof.wallet===wallet,known=bound&&typeof proof.knownUserNetworkFeesLamports==='string'&&/^(0|[1-9]\d{0,29})$/.test(proof.knownUserNetworkFeesLamports)?proof.knownUserNetworkFeesLamports:undefined;
    const scope=bound&&proof.feeSummaryScope==='captured-outer-claim'&&/^[a-f0-9]{64}$/.test(proof.outerClaimFeeScopeHash||'');
    throw Object.assign(new Error(proof.error||'This X claim needs its wallet approval or original receipt verification. Check the same claim before retrying.'),{code:'X_WALLET_CLAIM_PENDING',originalOnly:true,
      ...(known!==undefined?{knownUserNetworkFeesLamports:known,userFeeCoverage:scope&&proof.userFeeCoverage==='complete-retained-originals'?'complete-retained-originals':'partial-lower-bound',feeSummaryScope:scope?'captured-outer-claim':'unverified-scope-lower-bound',...(scope?{outerClaimFeeScopeHash:proof.outerClaimFeeScopeHash}:{})}:{})});
  }
};
export async function claimXReward({session,mint,collectionSignature,amountLamports,ensureSession,assertCurrent,request}) {
  const assertWalletCurrent=()=>assertCurrent(session);
  assertWalletCurrent();
  const identity={mint,wallet:session.address};
  if(!await ensureSession(session))throw new Error('Sign in with your receiving wallet to claim this reward.');
  const result=await requestClaim(request,`/api/tokens/${encodeURIComponent(mint)}/v3-x-claim/${encodeURIComponent(collectionSignature)}/execute`,identity,assertWalletCurrent);
  assertWalletCurrent();
  const proof=result.data;
  pendingProof(proof,identity);
  if(!proof||proof.mint!==mint||proof.collectionSignature!==collectionSignature
    ||proof.wallet!==identity.wallet||proof.amountLamports!==String(amountLamports))
    throw new Error(proof?.error||'X reward claim verification is unavailable.');
  if(proof.status!=='paid'||!proof.payment?.signature||proof.payment.finalized!==true
    ||proof.payment.balanceDeltaVerified!==true||proof.payment.amount!==String(amountLamports))
    throw new Error(proof.error||'Payment needs verification. Check the existing claim before retrying.');
  return proof;
}

// Pays every ready X reward of one token in a single payout. The server selects the
// collections; the total shown to the user must match what was paid.
// The server verifies every collection of a token before paying and answers 'verifying' while that runs.
export async function claimXRewardsBatch({session,mint,ensureSession,assertCurrent,request,onProgress,onVerifying=()=>{},onStep=()=>{},maxPolls=24,pollMs=5000,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}) {
  const assertWalletCurrent=()=>assertCurrent(session);
  assertWalletCurrent();
  const identity={mint,wallet:session.address};
  onStep('wallet');
  if(!await ensureSession(session))throw new Error('Sign in with your receiving wallet to claim this reward.');
  assertWalletCurrent();
  onStep('server');
  const path=`/api/tokens/${encodeURIComponent(mint)}/v3-x-claim-batch`;
  let proof,endpoint='execute';
  for(let attempt=0;;attempt++){
    const result=await requestClaim(request,`${path}/${endpoint}`,identity,assertWalletCurrent,onProgress);
    assertWalletCurrent();
    proof=result.data;
    if(proof?.status!=='verifying')break;
    if(proof.retryable===true)endpoint='status';
    if(attempt>=maxPolls)throw Object.assign(new Error('Still verifying this claim on-chain. Check the Rewards list again in a few minutes before retrying.'),{code:'X_WALLET_CLAIM_PENDING',originalOnly:true});
    onVerifying(proof,attempt+1,maxPolls);
    await sleep(pollMs);
    assertWalletCurrent();
  }
  pendingProof(proof,identity);
  if(!proof||proof.mint!==mint||proof.wallet!==identity.wallet||!Array.isArray(proof.collections)
    ||!/^[1-9]\d*$/.test(String(proof.amountLamports)))
    throw new Error(proof?.error||'X reward claim verification is unavailable.');
  if(proof.status!=='paid'||!proof.payment?.signature||proof.payment.finalized!==true
    ||proof.payment.balanceDeltaVerified!==true||proof.payment.amount!==String(proof.amountLamports))
    throw new Error(proof.error||'Payment needs verification. Check the existing claim before retrying.');
  onStep('finalize');
  assertWalletCurrent();
  return proof;
}
