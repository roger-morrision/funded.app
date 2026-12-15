// Only a matching authenticated, still-unreserved claim can ask for a
// signature. Keep a delayed wallet response even if its session has changed.
const pending=()=>new Error('Check this saved referral approval with the original wallet before continuing.');
const sameBytes=(a,b)=>a.length===b.length&&a.every((byte,i)=>byte===b[i]);
const sameInstruction=(a,b)=>String(a.programId)===String(b.programId)&&sameBytes(a.data,b.data)&&a.keys.length===b.keys.length
 &&a.keys.every(({pubkey,isSigner,isWritable},i)=>String(pubkey)===String(b.keys[i].pubkey)&&isSigner===b.keys[i].isSigner&&isWritable===b.keys[i].isWritable);
// The signed transfer and quote/level memo identify the claim even when a
// newly prepared transaction adds or removes the optional ATA creation.
function claimInstructions(tx,data){
 const instructions=tx.instructions,transfer=instructions.at(-2),memo=instructions.at(-1);
 if(String(tx.feePayer)!==data.wallet||tx.signatures.length!==2||!transfer
  ||String(memo.programId)!=='MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'
  ||!sameBytes(memo.data,new TextEncoder().encode('app-trade-referral-claim:'+data.quoteId+':'+data.level)))throw pending();
 if(instructions.length===3){
  const create=instructions[0];
  if(String(create.programId)!=='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'||!sameBytes(create.data,[1])
   ||create.keys.length!==6||transfer.keys.length!==4||String(create.keys[0].pubkey)!==data.wallet||String(create.keys[2].pubkey)!==data.wallet
   ||String(create.keys[1].pubkey)!==String(transfer.keys[2].pubkey)||String(create.keys[3].pubkey)!==String(transfer.keys[1].pubkey)
   ||String(create.keys[4].pubkey)!=='11111111111111111111111111111111'||String(create.keys[5].pubkey)!==String(transfer.programId))throw pending();
 }else if(instructions.length!==2)throw pending();
 return [transfer,memo];
}
export async function restoreTradeApproval(entry,app,connection,Transaction){
 const {data}=entry;
 if(data.source!=='app-trade-fee')return;
 const storage=app.tradeClaimApprovalStorage??globalThis.localStorage;
 if(!storage)throw pending();
 const key='funded.trade-claim.v1:'+data.wallet+':'+data.custodyPreparationId;
 const prior=storage.getItem(key);
 entry.tradeOutbox={key,storage};
 if(prior===null){
  const probe=key+':check';storage.setItem(probe,'ok');
  if(storage.getItem(probe)!=='ok')throw pending();
  storage.removeItem(probe);return;
 }
 const saved=JSON.parse(prior),original=Transaction.from(app.base64ToBytes(saved.transaction));
 const expected=Transaction.from(app.base64ToBytes(data.transaction));
 if(data.status!=='awaiting-wallet-signature'||data.recipient!==data.wallet
  ||Object.keys(saved).sort().join('|')!=='lastValidBlockHeight|transaction'
  ||!Number.isSafeInteger(saved.lastValidBlockHeight)||saved.lastValidBlockHeight<1
  ||!original.signatures[0]?.signature||original.signatures.slice(1).some(item=>item.signature)||!original.verifySignatures(false))throw pending();
 const scope=claimInstructions(expected,data);
 if(!claimInstructions(original,data).every((ix,i)=>sameInstruction(ix,scope[i])))throw pending();
 const [height,valid]=await Promise.all([connection.getBlockHeight('finalized'),connection.isBlockhashValid(original.recentBlockhash,{commitment:'finalized'})]);
 if(storage.getItem(key)!==prior||!Number.isSafeInteger(height)||height<0)throw pending();
 if(valid?.value===false&&height>saved.lastValidBlockHeight){
  storage.removeItem(key);
  if(storage.getItem(key)!==null)throw pending();
  return;
 }
 if(valid?.value!==true||height>saved.lastValidBlockHeight)throw pending();
 expected.recentBlockhash=original.recentBlockhash;
 if(!sameBytes(original.serializeMessage(),expected.serializeMessage()))throw pending();
 entry.retained=saved.transaction;
}
export function retainTradeApproval(entry,transaction){
 if(!entry.tradeOutbox)return;
 const {key,storage}=entry.tradeOutbox;
 const value=JSON.stringify({transaction,lastValidBlockHeight:entry.data.lastValidBlockHeight}),prior=storage.getItem(key);
 if(prior!==null&&prior!==value)throw pending();
 if(prior===null)storage.setItem(key,value);
 if(storage.getItem(key)!==value)throw pending();
}
