// Keep the persisted-row comparison and signed-attempt hash on the exact same
// scalar intent. The leaf count is bound without copying every saved attempt.
export const payoutIntentFields=(plan,leaf)=>({cluster:plan.cluster,genesisHash:plan.genesisHash,mint:plan.mint,
  cycle:plan.cycle,cutoffAt:plan.cutoffAt,payoutAt:plan.payoutAt,originalAuthority:plan.originalAuthority,receiptMode:plan.receiptMode||'legacy',
  cycleId:plan.manifest?.cycleId,root:plan.manifest?.root,asset:plan.manifest?.asset,totalAmount:plan.manifest?.totalAmount,
  leafCount:plan.manifest?.leaves?.length,leaf});
