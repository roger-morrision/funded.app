import launchStandard from './launch-standard.mjs';
import launchPromotion from './launch-promotion.mjs';
import buyAndSell from './buy-and-sell.mjs';
import collectAndSettle from './collect-and-settle.mjs';
import creatorPayout from './creator-payout.mjs';
import holderRewards from './holder-rewards.mjs';
import dailyBonus from './daily-bonus.mjs';
import xPayout from './x-payout.mjs';
import protocolPayouts from './protocol-payouts.mjs';
import buybackBurn from './buyback-burn.mjs';
import communityClaim from './community-claim.mjs';
import developerUnlock from './developer-unlock.mjs';
import referralLifecycle from './referral-lifecycle.mjs';
import boostPurchase from './boost-purchase.mjs';
import listingPurchase from './listing-purchase.mjs';
import airdropClaims from './airdrop-claims.mjs';
import recovery from './recovery.mjs';
import adminOperationsWithdrawal from './admin-operations-withdrawal.mjs';

// Canonical order: flows that create or settle a mint run before the ones that observe it.
export const FLOWS = Object.freeze([launchStandard, buyAndSell, collectAndSettle, protocolPayouts, creatorPayout, holderRewards,
  buybackBurn, dailyBonus, launchPromotion, developerUnlock, communityClaim, xPayout, adminOperationsWithdrawal,
  referralLifecycle, listingPurchase, boostPurchase, airdropClaims, recovery]);

export function selectFlows(ids) {
  if (!ids || ids === 'all') return FLOWS;
  const wanted = String(ids).split(',').map(id => id.trim()).filter(Boolean);
  const unknown = wanted.filter(id => !FLOWS.some(flow => flow.id === id));
  if (unknown.length) throw new Error(`Unknown flows: ${unknown.join(', ')}`);
  return FLOWS.filter(flow => wanted.includes(flow.id));
}
