// Selected X ledger releases transfer to a vault, not necessarily the wallet.
// When the archive is unavailable, leave every released unit unverified.
export function projectPairedReceipts(row,receipts){
 const matches=receipts.filter(r=>r.mint===row.mint&&r.kind===row.kind&&r.level===(row.level??null)
  &&r.quoteMint===row.quoteMint&&r.decimals===row.decimals);
 let result=row;
 if(row.kind==='x'){
  const released=BigInt(row.releasedUnits??(BigInt(row.claimedUnits)+BigInt(row.pendingUnits||0)));
  const verified=new Map(matches.filter(r=>r.state==='paid').map(r=>[r.intentId,BigInt(r.intendedAmountUnits)]));
  const total=[...verified.values()].reduce((amount,value)=>amount+value,0n);
  const paid=total<=released?total:0n;
  result={...row,claimedUnits:String(paid),pendingUnits:String(released-paid)};
  if(matches.some(r=>r.state==='funded'))result.receiptPending=true;
 }
 const active=matches.filter(r=>r.state==='recoverable');
 if(active.length!==1)return result;
 const {generationId,intentId,quoteMint,decimals,intendedAmountUnits}=active[0];
 return{...result,recovery:{generationId,intentId,quoteMint,decimals,amountUnits:intendedAmountUnits}};
}
