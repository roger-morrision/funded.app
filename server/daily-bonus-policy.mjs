import {DAILY_BONUS_POLICY} from '../config/daily-bonus.js';

// Preserve property order and legacy omissions: frozen snapshot hashes include this object.
export function dailyBonusPolicy({eligibilityBasis='collection-time-v1',scoringBasis='lamports-v1',
  traderEligibility=DAILY_BONUS_POLICY.traderEligibility,referralScoring,qa=false}){
  const commonUsd=scoringBasis==='common-usd-v2',settlementTime=eligibilityBasis==='settlement-time-v1';
  const basePolicy={...DAILY_BONUS_POLICY};
  if(traderEligibility==='all-wallets-v1')delete basePolicy.traderEligibility;
  let policy=commonUsd?{...basePolicy,scoringBasis,metrics:{creators:'settled-creator-fee-usd-micros',
    referrals:'direct-referred-settled-fee-usd-micros',traders:'finalized-trading-volume-usd-micros'},
    ...(settlementTime?{eligibilityBasis}:{})}:settlementTime?{...basePolicy,eligibilityBasis,metrics:{...basePolicy.metrics,
    creators:'settled-creator-fee-lamports',referrals:'direct-referred-settled-fee-lamports'}}:basePolicy;
  if(referralScoring)policy={...policy,referralScoring,metrics:{...policy.metrics,
    referrals:commonUsd?'three-level-full-fees-usd-micros':'three-level-full-fees-lamports'}};
  return qa?{...policy,periodSeconds:300,qa:true}:policy;
}
