import assert from'node:assert/strict';
import{createHash}from'node:crypto';
import{VersionedTransaction,PublicKey}from'@solana/web3.js';
import bs58 from'bs58';import nacl from'tweetnacl';
const digest=value=>createHash('sha256').update(value).digest('hex');
const unsigned=value=>{assert(/^(0|[1-9]\d*)$/.test(String(value)),'Invalid compensation amount');return BigInt(value);};
export function verifyCompensationReceipt({receipt,wire,batch,owner,decimals,sourceTokenOwner=owner}){
 const tx=VersionedTransaction.deserialize(Buffer.from(wire,'base64')),message=tx.message.serialize(),signer=new PublicKey(owner);
 assert.equal(tx.signatures.length,1);assert(tx.message.getAccountKeys().get(0).equals(signer));
 assert(nacl.sign.detached.verify(message,tx.signatures[0],signer.toBytes()),'Invalid saved compensation signature');
 const signature=bs58.encode(tx.signatures[0]);assert.equal(receipt?.transaction?.signatures?.[0],signature);
 assert(Buffer.from(receipt.transaction.message.serialize()).equals(Buffer.from(message)),'Receipt signed message differs');
 assert.equal(receipt.meta?.err,null);assert(Number.isSafeInteger(receipt.slot)&&receipt.slot>0);
 const keys=tx.message.getAccountKeys(),index=address=>{
  const i=Array.from({length:keys.length},(_,at)=>String(keys.get(at))).indexOf(String(address));assert(i>=0);return i;
 };
 const token=(rows,at,expectedOwner)=>{
  const matches=(rows||[]).filter(row=>row.accountIndex===at);assert(matches.length<=1,'Repeated token account balance');
  const row=matches[0];if(!row)return null;
  assert.equal(row.mint,batch.mint);if(row.owner)assert.equal(row.owner,String(expectedOwner));
  if(decimals!==undefined)assert.equal(row.uiTokenAmount?.decimals,decimals);
  return unsigned(row.uiTokenAmount?.amount);
 };
 const source=index(batch.sourceTokenAccount),before=token(receipt.meta.preTokenBalances,source,sourceTokenOwner),after=token(receipt.meta.postTokenBalances,source,sourceTokenOwner);
 assert(before!==null&&after!==null,'Source token balance proof missing');
 const total=batch.recipients.reduce((sum,row)=>sum+unsigned(row.amountBaseUnits),0n);assert.equal(before-after,total);
 const payments=batch.recipients.map(row=>{
  const at=index(row.destinationTokenAccount),pre=token(receipt.meta.preTokenBalances,at,row.recipient),post=token(receipt.meta.postTokenBalances,at,row.recipient);
  assert(post!==null);if(pre===null)assert.equal(receipt.meta.preBalances?.[at],0,'Recipient pre-state unavailable');
  assert.equal(post-(pre??0n),unsigned(row.amountBaseUnits),'Recipient token delta differs');
  return{id:row.id,recipient:row.recipient,mint:row.mint,amountBaseUnits:row.amountBaseUnits,balanceDeltaVerified:true};
 });
 assert(Number.isSafeInteger(receipt.meta.fee)&&receipt.meta.fee>=0);
 const cost=unsigned(receipt.meta.preBalances?.[0])-unsigned(receipt.meta.postBalances?.[0]);assert(cost>=BigInt(receipt.meta.fee));
 return{signature,slot:receipt.slot,costLamports:String(cost),payments,balanceDeltaVerified:true};
}

export function validateCompensationPlan(plan,{expectedHash,sourceOwner,expectedAllocations}){
 assert.equal(plan.compensationPlanHash,expectedHash);assert.equal(plan.sourceOwner,sourceOwner);
 assert(Array.isArray(plan.batches)&&plan.batches.length>0);
 const rows=plan.batches.flatMap(batch=>{
  assert(Array.isArray(batch.recipients)&&batch.recipients.length>0&&batch.recipients.length<=5);
  assert.equal(batch.batchId,digest(batch.recipients.map(r=>r.id).join('|')));
  for(const row of batch.recipients){assert(row.id&&row.recipient&&row.mint===batch.mint);assert(unsigned(row.amountBaseUnits)>0n);}
  return batch.recipients;
 }).sort((a,b)=>a.id.localeCompare(b.id));
 assert.equal(rows.length,expectedAllocations);assert.equal(plan.missingAllocations,expectedAllocations);
 assert.equal(new Set(rows.map(row=>row.id)).size,rows.length,'Original allocation repeated');
 assert.equal(digest(JSON.stringify(rows)),expectedHash,'Approved recipients or amounts changed');
 return rows;
}
export function checkCompensationBudget({spent,next,cap}){
 const total=unsigned(spent)+unsigned(next);assert(total<=unsigned(cap),'Approved compensation SOL ceiling exceeded');return total;
}

// A saved signed attempt owns its original allocation IDs even when finality is
// unavailable. Recovery can resend only those exact bytes, never sign a new one.
export async function runCompensationBatch({record,prepare,sign,save,send,verify}){
 let row=record;
 if(row){assert(row.signature&&row.wire,'Incomplete signed compensation journal');}
 else{
  row=await sign(await prepare());assert(row.signature&&row.wire);row={...row,status:'signed'};
  await save(row);
 }
 if(row.status!=='finalized'){
  try{await send(row.wire);}catch{/* An ambiguous send is resolved only by this exact receipt. */}
 }
 let proof;
 try{proof=await verify(row);assert.equal(proof.signature,row.signature);}
 catch(error){await save({...row,status:'verification-pending'});throw error;}
 const finalized={...row,...proof,status:'finalized'};await save(finalized);return finalized;
}
