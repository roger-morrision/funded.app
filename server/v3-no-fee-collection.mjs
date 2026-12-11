// A finalized Pump collect that found nothing to collect moves no SOL, so it has
// no router credit to prove. Recognize that exact shape so the pending record can
// be closed instead of failing reconciliation on every keeper cycle.
export async function isFinalizedNoFeeCollection({connection,signature}){
  const tx=await connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
  return verifyNoFeeCollectionReceipt(tx,signature);
}

export function verifyNoFeeCollectionReceipt(tx,signature){
  const meta=tx?.meta;
  if(!meta||meta.err||!tx.transaction?.signatures?.includes(signature))return false;
  const logs=meta.logMessages||[];
  if(!logs.some(line=>/Instruction: CollectCreatorFeeV2/.test(line))
    ||!logs.some(line=>/No creator fee to collect/.test(line)))return false;
  // Only the fee payer may change, and only by the network fee.
  const {preBalances,postBalances}=meta;
  if(!Array.isArray(preBalances)||preBalances.length!==postBalances?.length)return false;
  for(let i=0;i<preBalances.length;i++){
    const delta=postBalances[i]-preBalances[i];
    if(i===0?delta!==-meta.fee:delta!==0)return false;
  }
  return Number.isSafeInteger(tx.slot)&&tx.slot>0?{slot:tx.slot}:false;
}
