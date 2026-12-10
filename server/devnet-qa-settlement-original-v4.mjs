import assert from'node:assert/strict';import{Transaction}from'@solana/web3.js';import bs58 from'bs58';
import{submitCreatorSettlement}from'./creator-settlement-transaction.mjs';
// Selected-source route only: a signed standard journal already exists. This
// helper has no authority/key argument and never calls a signing constructor.
export async function submitQaSourceSettlement({connection,transaction,automatic=true,timeoutMs=90000,pollMs=1000}){
 assert(Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=90000&&Number.isSafeInteger(pollMs)&&pollMs>=0&&pollMs<=1500);
 const wire=Buffer.from(transaction.serialize()),original=Transaction.from(wire),signature=bs58.encode(original.signature);assert(wire.length<=1232&&original.verifySignatures()&&Buffer.from(original.serialize()).equals(wire));const deadline=Date.now()+timeoutMs;
 const sent=await submitCreatorSettlement({connection,transaction:original,automatic,waitForFinalization:false,timeoutMs});assert.equal(sent,signature,'Original settlement signature changed.');
 while(Date.now()<deadline){const status=(await connection.getSignatureStatuses([signature],{searchTransactionHistory:true})).value?.[0];if(status?.confirmationStatus==='finalized'){assert.equal(status.err,null,'Original settlement failed; retain it for reconciliation.');return signature;}const left=deadline-Date.now();if(left>0)await new Promise(resolve=>setTimeout(resolve,Math.min(pollMs,left)));}
 throw Object.assign(Error('Exact original settlement finality is pending; no replacement or repeat send.'),{code:'V3_CLAIM_PENDING',pendingSignature:signature});
}
