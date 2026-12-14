// The route validates its action and referral level before selecting the existing
// native category and persistence ledger. This selector grants no admission.
export function v3RewardFundingDestination(kind,level){
 const category=kind==='community'?5:kind==='operations'?1:kind==='referral'?level+1:0;
 const ledger=kind==='community'?'v3CommunityFunding'
  :kind==='creator-reward'?'v3CreatorRewardFunding'
  :kind==='holder-reward'?'v3HolderRewardFunding'
  :kind==='referral'?'v3ReferralPayouts'
  :kind==='operations'?'v3OperationsPayout':'v3CreatorWalletPayout';
 return{category,ledger};
}
