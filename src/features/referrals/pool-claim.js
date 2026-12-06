// Pooled referral rewards: the app collects each coin's referral share into its referral
// wallet, and one claim pays everything this wallet has not claimed yet.
export async function claimReferralPool({session,ensureSession,assertCurrent,request}) {
  assertCurrent(session);
  if(!await ensureSession(session))throw new Error('Sign in with your wallet again to claim your rewards.');
  assertCurrent(session);
  const result=await request('/api/referral-pool/claim',{method:'POST',body:{}});
  assertCurrent(session);
  const proof=result.data;
  if(proof?.status==='paid'&&proof.claim?.wallet===session.address&&proof.claim.payoutSignature)return proof;
  if(proof?.status==='verification-pending'&&proof.signature)return proof;
  throw new Error(proof?.error||'Referral claim verification is unavailable.');
}

// One row at the top of the payout list with the unclaimed total and a single claim button.
export function referralPoolRow({pool,format,onClaim}) {
  if(!pool?.enabled)return null;
  const claimable=BigInt(pool.claimableLamports||'0'),pending=BigInt(pool.pendingLamports||'0');
  if(claimable<=0n&&pending<=0n)return null;
  const row=document.createElement('div');row.className='referral-ledger-row';row.id='referral-pool-claim';
  const label=document.createElement('strong');
  label.textContent=pending>0n?`Referral payout pending · ${format(pool.pendingLamports)} SOL`
    :`Unclaimed referral rewards · ${format(pool.claimableLamports)} SOL`;
  const hint=document.createElement('small');
  hint.textContent='New fee collections keep adding to this balance. It never expires and is paid only when you claim.';
  label.append(document.createElement('br'),hint);
  const actions=document.createElement('div');actions.className='referral-receipt-actions';
  const button=document.createElement('button');button.type='button';button.className='primary-button';
  const idle=pending>0n?'Check pending payout':'Claim all referral rewards';
  button.textContent=idle;
  button.addEventListener('click',async()=>{
    button.disabled=true;button.textContent='Claiming rewards…';
    try{await onClaim();}
    finally{if(button.isConnected){button.disabled=false;button.textContent=idle;}}
  });
  actions.append(button);row.append(label,actions);
  return row;
}
