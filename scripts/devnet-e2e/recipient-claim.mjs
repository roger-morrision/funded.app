import { Transaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { pollSettings } from './poll.mjs';
import { FlowScheduledError } from './flow.mjs';
import { postRetry } from './flows/feature-support.mjs';

// Recovery POSTs refer to one durable payout; never collect again or approve a
// replacement signature while an existing payment is pending.
export async function recipientClaim(ctx, { path, wallet, cookie, identity, amount }) {
  const settings=pollSettings(ctx.env), now=ctx.now||Date.now;
  const deadline=now()+settings.timeoutMs;
  let signature=null, approvedSignature=null, approved=false, lastStatus=null;
  const sleep=ctx.sleep||(ms=>new Promise(resolve=>setTimeout(resolve,ms)));
  const unavailable=()=>new FlowScheduledError('Recipient payout request remains unavailable.',null,{...identity,signature:signature||approvedSignature,path,status:lastStatus});
  const boundedSleep=async ms=>{
    if(now()+ms>deadline)throw unavailable();
    await sleep(ms);
  };
  const requestCtx={...ctx,sleep:boundedSleep,api:{...ctx.api,post:async(...args)=>{
    const response=await ctx.api.post(...args);lastStatus=response.status;return response;
  }}};
  const request=async body=>{
    for(;;){
      try{return await postRetry(requestCtx,path,body,{cookie,timeout:Math.max(1,Math.min(120_000,deadline-now()))});}
      catch(error){
        if(error instanceof FlowScheduledError)throw error;
        if(!/\b429\b|too many requests|rate.?limit|fetch failed|timed? ?out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|HTTP 50[234]\b/i.test(String(error?.message)))throw error;
        await boundedSleep(settings.intervalMs);
      }
    }
  };
  let response=await request({});
  let expectedAmount=amount===undefined?null:BigInt(amount);
  for (;;) {
    const proof=response.data;
    if (![200,202].includes(response.status)) throw new Error(`Recipient claim HTTP ${response.status}: ${JSON.stringify(proof).slice(0,240)}`);
    // The claim job's own "still verifying, ask again" answer names no payment yet.
    if (response.status===202&&proof?.status==='verifying'&&proof.retryable===true) {
      if(now()+settings.intervalMs>deadline)throw new FlowScheduledError('Recipient payout verification remains pending.',null,{signature:signature||approvedSignature,path});
      await boundedSleep(settings.intervalMs);
      response=await request({});
      continue;
    }
    const differing=Object.entries(identity).filter(([key,value])=>proof?.[key]!==value);
    if (differing.length) throw new Error(`Recipient claim identity differs from the requested payment (HTTP ${response.status} ${proof?.status||''}: ${differing.map(([key,value])=>`${key} expected ${JSON.stringify(value)} got ${JSON.stringify(proof?.[key])}`).join('; ')}).`);
    const receivedAmount=BigInt(proof.amountLamports??proof.amount??-1);
    expectedAmount??=receivedAmount;
    if (receivedAmount<=0n||receivedAmount!==expectedAmount) throw new Error('Recipient claim amount differs from its allocation.');
    if (response.status===202&&proof.status==='awaiting-wallet-signature') {
      if (approved||signature) throw new Error('Recipient claim requested a replacement wallet approval.');
      const transaction=Transaction.from(Buffer.from(proof.transaction,'base64'));
      if (!transaction.feePayer?.equals(wallet.publicKey)) throw new Error('Recipient is not the claim fee payer.');
      transaction.partialSign(wallet);approved=true;
      approvedSignature=bs58.encode(transaction.signature);
      response=await request({walletSignedTransaction:transaction.serialize({requireAllSignatures:false}).toString('base64')});
      continue;
    }
    if (!proof.signature || signature&&proof.signature!==signature || approved&&proof.signature!==approvedSignature) throw new Error('Recipient claim payment signature changed or is missing.');
    signature=proof.signature;
    if(response.status===200){
      if(proof.status!=='finalized'||proof.balanceDeltaVerified!==true)throw new Error('Recipient claim has no finalized balance proof.');
      const replay=await request({});
      if(replay.status!==200||replay.data?.status!=='finalized'||replay.data.signature!==signature
        ||replay.data.balanceDeltaVerified!==true||Object.entries(identity).some(([key,value])=>replay.data[key]!==value)
        ||BigInt(replay.data.amount??-1)!==expectedAmount)throw new Error('Recipient claim replay changed the finalized payment.');
      return proof;
    }
    if(proof.status!=='verification-pending')throw new Error('Unexpected recipient claim state.');
    if(now()+settings.intervalMs>deadline)throw new FlowScheduledError('Recipient payout verification remains pending.',null,{signature,path});
    await boundedSleep(settings.intervalMs);
    response=await request({});
  }
}

export async function verifyRecipientTransfer(ctx, proof) {
  if(proof.balanceDeltaVerified!==true||proof.feePayer!==proof.recipient)throw new Error('Recipient payout lacks its wallet-paid balance proof.');
  const [status,transaction,credit,debit]=await Promise.all([
    ctx.chain.connection.getSignatureStatus(proof.signature,{searchTransactionHistory:true}),
    ctx.chain.connection.getTransaction(proof.signature,{commitment:'finalized',maxSupportedTransactionVersion:0}),
    ctx.chain.accountDelta(proof.signature,proof.recipient),ctx.chain.accountDelta(proof.signature,proof.vault)]);
  if(status.value?.confirmationStatus!=='finalized'||status.value.err||!transaction?.meta||transaction.meta.err)throw new Error('Recipient payout is not finalized on chain.');
  if(transaction.meta.fee!==proof.feeLamports||credit+BigInt(transaction.meta.fee)!==BigInt(proof.amount)||debit!==-BigInt(proof.amount))
    throw new Error('Recipient credit or vault debit differs from the fee-adjusted allocation.');
  return {recipientDeltaLamports:String(credit),vaultDeltaLamports:String(debit),feeLamports:String(transaction.meta.fee)};
}
