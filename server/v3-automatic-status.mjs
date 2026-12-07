import {holderFunding} from './v3-reward-funding-records.mjs';
import { automaticRewardStatus } from './automatic-rewards.mjs';

const verifiedMints=state=>new Set(Object.values(state.launches||{}).filter(row=>row?.cluster==='devnet'
  &&row.onchainVerified===true&&row.pumpFeeRoute?.scope==='per-mint-v3'&&row.pumpFeeRoute?.verified===true).map(row=>row.mint));
export function v3CommunityExecutionHistory(state={},rewards={}){
  const allowed=verifiedMints(state),indexed=rewards.communityClaimIndex?.status==='verified'?rewards.communityClaimIndex:null;
  const paid=(indexed?.drops||[]).filter(row=>allowed.has(row.mint)&&Number(row.claimCount)>0
    &&/^[1-9]\d*$/.test(String(row.claimedBaseUnits||'')));
  return {migrationVerified:paid.some(row=>rewards.communityDrops?.[row.mint]?.snapshotBasis==='pump-migration'),
    qaClaimVerified:paid.some(row=>rewards.communityDrops?.[row.mint]?.snapshotBasis==='devnet-qa-cutoff')};
}

// The automatic ledger predates V3. Only schedules belonging to a verified V3
// launch may appear in the public status, even if old records survive a reset.
export function v3AutomaticRewardStatus(state = {}, rewards = {}, now = new Date()) {
  const allowedMints = verifiedMints(state);
  const schedules = Object.fromEntries(Object.entries(rewards.schedules || {})
    .filter(([, row]) => allowedMints.has(row?.mint) && row.kind === 'holder'
      && row.asset === 'SOL'));
  const status = automaticRewardStatus(now, { ...rewards, schedules });
  status.policy = { ...status.policy, creatorDelivery:'manual-claim',referralDelivery:'manual-claim',
    communityDelivery:'automatic-at-migration',communityAllocation:'proportional-funded-holdings' };
  const paidHolder = Object.values(schedules).some(row => row.status === 'paid'
    && (row.poolIds || []).some(id => id.startsWith('v3:')
      && holderFunding(state, id.slice(3))?.status === 'finalized'));
  const creatorPaid = Object.values(state.v3CreatorWalletPayout || {}).some(row =>
    row.status === 'finalized' && row.balanceDeltaVerified === true
    && allowedMints.has(row.mint));
  status.scope = 'per-mint-v3';
  status.modes.creator = creatorPaid ? 'v3-creator-wallet-payout-recorded'
    : 'v3-creator-wallet-payout-pending';
  status.modes.holders = paidHolder ? 'v3-holder-payout-recorded'
    : 'v3-holder-payout-pending';
  const communityHistory=v3CommunityExecutionHistory(state,rewards);
  status.modes.community = communityHistory.migrationVerified
    ? 'verified-token-airdrop-cycle'
    : communityHistory.qaClaimVerified
      ? 'v3-community-qa-claim-recorded' : 'v3-community-claim-unverified';
  status.modes.referrals = Object.values(state.v3ReferralPayouts || {}).some(row =>
    row.status === 'finalized' && row.balanceDeltaVerified === true
    && row.signature && allowedMints.has(row.mint))
    ? 'v3-referral-payout-recorded' : 'v3-referral-payout-pending';
  return status;
}
