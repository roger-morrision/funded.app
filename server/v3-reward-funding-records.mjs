// Holder and X shares of a creator-directed allocation are funded separately:
// the holder share automatically, the X share when its owner claims. Records
// written before the split cover both shares in one transfer.

// Holder funding for a source: the dedicated record, else the legacy combined one.
export const holderFunding=(state,source)=>state?.v3HolderRewardFunding?.[source]||state?.v3CreatorRewardFunding?.[source];

// Holder lamports carried by a creator-reward (X-ledger) record: its stored
// holderAmount, or the plan holder share for older unprotected combined records.
export function creatorRewardHolderLamports(funding,creatorDirected){
  if(funding?.holderAmount!==undefined&&/^\d+$/.test(String(funding.holderAmount)))return BigInt(funding.holderAmount);
  return BigInt(creatorDirected?.holderLamports||0);
}

// Exact amount a creator-reward record must have moved for this allocation.
export const expectedCreatorRewardAmount=(funding,creatorDirected)=>
  BigInt(creatorDirected?.xLamports||0)+creatorRewardHolderLamports(funding,creatorDirected);

// True when an older combined transfer already moved the holder share, so a
// separate holder funding must never be created for the same settlement.
export function holderShareFundedByCombinedRecord(state,source,creatorDirected){
  const row=state?.v3CreatorRewardFunding?.[source];
  if(!row||!/^[1-9]\d*$/.test(String(row.amount||'')))return false;
  return BigInt(creatorDirected?.holderLamports||0)>0n&&BigInt(row.amount)>BigInt(creatorDirected?.xLamports||0);
}
