// Creator fee rows for one creator wallet across all of its V3 coins. The creator share of
// every finalized collection stays in the coin's on-chain vault until the creator claims, so
// unclaimed amounts keep adding up; each row is one collection and its payout state.
export function creatorClaimRows(state,wallet) {
  const rows=[];
  for(const [source,settlement] of Object.entries(state?.v3Settlements||{})){
    const launch=state.launches?.[settlement.mint],collection=state.collections?.[source];
    const plan=settlement.allocationPlan,amount=plan?.creatorDirected?.walletLamports;
    if(launch?.creatorWallet!==wallet||!launch.onchainVerified||launch.cluster!=='devnet'||launch.archivedAt
      ||launch.pumpFeeRoute?.scope!=='per-mint-v3'||settlement.status!=='finalized'||plan?.status!=='allocated-not-funded'
      ||collection?.mint!==settlement.mint||collection.status!=='collected'||collection.onchainVerified!==true
      ||!/^[1-9]\d*$/.test(String(amount||'')))continue;
    const payout=state.v3CreatorWalletPayout?.[source];
    const status=payout?.status==='finalized'&&payout.balanceDeltaVerified===true?'paid':payout?'verification-pending':'claimable';
    rows.push({id:source,mint:settlement.mint,collectionSignature:source,amountLamports:String(amount),status,recordedAt:collection.recordedAt||null,
      ...(status==='paid'&&payout.signature?{payoutSignature:payout.signature}:{}),
      ...(status==='paid'&&Number.isFinite(Date.parse(payout.finalizedAt||''))?{paidAt:payout.finalizedAt}:{})});
  }
  return rows.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
}

export const coinLabels=(state,rows)=>Object.fromEntries([...new Set(rows.map(row=>row.mint))].map(mint=>
  [mint,{name:String(state.launches?.[mint]?.name||'').slice(0,64),symbol:String(state.launches?.[mint]?.symbol||'').slice(0,16)}]));
