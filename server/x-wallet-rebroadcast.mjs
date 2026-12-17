// A signed X original used to be broadcast exactly once (maxRetries 0). On Devnet a
// dropped packet then left the claim waiting for a receipt until its blockhash expired.
// Re-sending the exact archived wire is idempotent: same message, same signatures, same
// signature id, so it can never create a second original or a second payment.
const sleepMs=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function observe(connection,signature){
  const status=await connection.getSignatureStatuses([signature],{searchTransactionHistory:true});
  return status?.value?.[0]||null;
}

// Re-send only an archived original whose transport was already authorized, that the
// cluster has not seen and whose blockhash is still valid. `guard` re-runs the caller's
// current authorization checks and throws to stop the re-send.
export async function rebroadcastXOriginal({connection,attempt,guard}){
  if(typeof attempt?.transactionBase64!=='string'||attempt.transportIntent!==true||typeof attempt.signature!=='string')return false;
  if(await observe(connection,attempt.signature))return false;
  const valid=await connection.isBlockhashValid(attempt.blockhash,{commitment:'confirmed'});
  if(valid?.value!==true)return false;
  await guard();
  try{await connection.sendRawTransaction(Buffer.from(attempt.transactionBase64,'base64'),{skipPreflight:true,maxRetries:0});}
  catch{/* Unknown outcome: the same original is checked again. */}
  return true;
}

// Waits for the just-sent original to finalize, re-sending its exact bytes while the cluster
// has not seen it. Returns when finalized, failed, expired or out of time; the caller then
// runs its normal finalized receipt verification either way.
export async function awaitXOriginalLanding({connection,attempt,guard,resend=true,timeoutMs=45_000,intervalMs=2_000,now=Date.now,sleep=sleepMs}){
  const deadline=now()+timeoutMs;
  while(now()<deadline){
    await sleep(intervalMs);
    let seen;
    try{seen=await observe(connection,attempt.signature);}catch{continue;}
    if(seen?.err||seen?.confirmationStatus==='finalized')return;
    if(seen)continue;
    if(!resend)continue;
    let sent;
    try{sent=await rebroadcastXOriginal({connection,attempt,guard});}catch{return;}
    if(!sent)return;
  }
}
