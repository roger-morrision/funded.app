// Only a matching authenticated, still-unreserved claim can ask for a
// signature. Keep a delayed wallet response even if its session has changed.
const pending=()=>new Error('Check this saved referral approval with the original wallet before continuing.');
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
 const expected=Transaction.from(app.base64ToBytes(data.transaction));expected.recentBlockhash=original.recentBlockhash;
 const bytes=original.serializeMessage(),match=expected.serializeMessage();
 if(!Number.isSafeInteger(saved.lastValidBlockHeight)||saved.lastValidBlockHeight<1||bytes.length!==match.length||bytes.some((v,i)=>v!==match[i])
  ||!original.signatures[0]?.signature||original.signatures.slice(1).some(item=>item.signature)||!original.verifySignatures(false))throw pending();
 const [height,valid]=await Promise.all([connection.getBlockHeight('finalized'),connection.isBlockhashValid(original.recentBlockhash,{commitment:'finalized'})]);
 if(storage.getItem(key)!==prior||!Number.isSafeInteger(height)||height<0)throw pending();
 if(valid?.value===true&&height<=saved.lastValidBlockHeight){entry.retained=saved.transaction;return;}
 if(valid?.value!==false||height<=saved.lastValidBlockHeight)throw pending();
 // A new approval is only possible after the old transaction cannot land.
 storage.removeItem(key);
}
export function retainTradeApproval(entry,transaction){
 if(!entry.tradeOutbox)return;
 const {key,storage}=entry.tradeOutbox;
 const value=JSON.stringify({transaction,lastValidBlockHeight:entry.data.lastValidBlockHeight}),prior=storage.getItem(key);
 if(prior!==null&&prior!==value)throw pending();
 if(prior===null)storage.setItem(key,value);
 if(storage.getItem(key)!==value)throw pending();
}
