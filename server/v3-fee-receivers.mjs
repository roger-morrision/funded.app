import {holderShareFundedByCombinedRecord} from './v3-reward-funding-records.mjs';
const units = value => {
  try { return BigInt(value ?? 0); } catch { return 0n; }
};
const verified = entry => entry?.status === 'finalized' && entry.balanceDeltaVerified === true;

const definitions = launch => {
  const shares = launch?.feeDistribution?.creatorDirected?.shares || {};
  const fixed = launch?.feeDistribution?.fixedFunded;
  return [
    { id:'creator', label:'Coin creator', percent:Number(shares.creatorWalletPercent || 0), path:'automatic verified payout' },
    { id:'holders', label:'Token holders', percent:Number(shares.holderAirdropPercent || 0), path:'automatic verified funding' },
    { id:'x', label:'X recipient', percent:Number(shares.solClaimPercent || 0), path:'automatic verified funding' },
    { id:'operations', label:'Operations', percent:Number(fixed?.operations?.effectivePercentOfCreatorFees ?? 14), path:'automatic verified payout' },
    { id:'referral-1', label:'Direct referral', percent:Number(fixed?.appReferral?.levels?.[0]?.effectivePercentOfCreatorFees ?? 2), path:'automatic verified payout' },
    { id:'referral-2', label:'Second referral', percent:Number(fixed?.appReferral?.levels?.[1]?.effectivePercentOfCreatorFees ?? 0.6), path:'automatic verified payout' },
    { id:'referral-3', label:'Third referral', percent:Number(fixed?.appReferral?.levels?.[2]?.effectivePercentOfCreatorFees ?? 0.4), path:'automatic verified payout' },
    { id:'community', label:'Community programs reserve', percent:Number(fixed?.communityRewards?.effectivePercentOfCreatorFees ?? 2), path:'automatic verified funding' },
    { id:'buyback', label:'Buyback and burn', percent:Number(fixed?.fundedBuyback?.effectivePercentOfCreatorFees ?? 1), path:'protocol allocation' },
  ];
};

export function v3FeeReceivers({ collections, state, launch }) {
  const entries = definitions(launch).map(row => ({ ...row, recipient:null, allocated:0n, paid:0n, statuses:new Set(), signatures:new Set() }));
  const byId = Object.fromEntries(entries.map(row => [row.id, row]));
  byId.creator.recipient = launch?.creatorWallet || null;
  byId.x.recipient = launch?.feeDistribution?.creatorDirected?.recipients?.xAccount || null;
  const record = (bucket, row) => {
    const entry = state[bucket]?.[row.signature];
    return entry && entry.mint === row.mint && entry.collectionSignature === row.signature ? entry : null;
  };
  const credit = (entry, id, allocated, paidAmount) => {
    byId[id].allocated += allocated;
    if (paidAmount == null) return;
    byId[id].paid += paidAmount;
    byId[id].statuses.add('paid');
    if (entry?.signature) byId[id].signatures.add(entry.signature);
  };
  for (const row of collections) {
    const settlement = state.v3Settlements?.[row.signature];
    if (settlement?.status !== 'finalized' || settlement.mint !== row.mint) continue;
    const plan = settlement.allocationPlan || {};
    const cd = plan.creatorDirected || {};
    const protocol = plan.protocol || {};
    const payout = record('v3CreatorWalletPayout', row);
    credit(payout, 'creator', units(cd.walletLamports), verified(payout) ? units(payout.amount) : null);
    const funding = record('v3CreatorRewardFunding', row);
    const fundingPaid = verified(funding);
    // Holder and X shares are separate transfers; older records covered both.
    const holderRecord = record('v3HolderRewardFunding', row)
      || (holderShareFundedByCombinedRecord(state, row.signature, cd) ? funding : null);
    credit(holderRecord, 'holders', units(cd.holderLamports), verified(holderRecord) ? units(cd.holderLamports) : null);
    credit(funding, 'x', units(cd.xLamports), fundingPaid ? units(cd.xLamports) : null);
    if (cd.xLamports && byId.x.recipient == null) byId.x.recipient = cd.xHandle || null;
    const operations = record('v3OperationsPayout', row);
    credit(operations, 'operations', units(protocol.operationsLamports), verified(operations) ? units(operations.amount) : null);
    const community = record('v3CommunityFunding', row);
    credit(community, 'community', units(protocol.communityLamports), verified(community) ? units(community.amount) : null);
    const buyback = record('v3BuybackOrders', row);
    credit(buyback, 'buyback', units(protocol.buybackLamports), buyback?.status === 'finalized' ? units(protocol.buybackLamports) : null);
    [1, 2, 3].forEach(level => {
      const id = `referral-${level}`;
      const entry = state.v3ReferralPayouts?.[`${row.signature}:${level}`];
      const allocated = units(protocol.referralLamports?.[level - 1]);
      if (!byId[id].recipient) byId[id].recipient = settlement.referralUpline?.[level - 1] || null;
      credit(entry, id, allocated, verified(entry) ? units(entry.amount) : null);
    });
  }
  return entries.filter(row => row.percent > 0 || row.allocated > 0n).map(row => {
    const allocated = row.allocated;
    return {
      id:row.id, label:row.label, percent:row.percent, recipient:row.recipient, path:row.path,
      allocatedLamports:String(allocated), confirmedPaidLamports:String(row.paid),
      withoutConfirmedPayoutLamports:String(allocated > row.paid ? allocated - row.paid : 0n),
      deliveryStatus:[...row.statuses], payoutSignatures:[...row.signatures],
    };
  });
}
