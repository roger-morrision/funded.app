// Reward-vault funding kinds the custody signer may fund from a settled V3 allocation.
// holder-reward and creator-reward (the X share) both pay into the coin's reward vault
// (category 0, beneficiary 1); holderAmount tells the program how much is the holder share.
export const CUSTODY_FUNDING_KINDS=Object.freeze(['community','holder-reward','creator-reward']);
export const isCustodyFundingKind=kind=>CUSTODY_FUNDING_KINDS.includes(kind);

export function custodyFundingShares(kind,plan){
  if(kind==='community')return{category:5,beneficiary:7,amount:plan.protocol.communityLamports,holderAmount:'0'};
  if(kind==='holder-reward'){const amount=plan.creatorDirected.holderLamports;return{category:0,beneficiary:1,amount,holderAmount:amount};}
  if(kind==='creator-reward')return{category:0,beneficiary:1,amount:plan.creatorDirected.xLamports,holderAmount:'0'};
  throw Error('A fixed native V3 funding category is required.');
}

// Env flag that enables automatic funding of each kind.
export const custodyFundingFlag=kind=>kind==='community'?'FUNDED_V3_COMMUNITY_FUNDING_ENABLED':'FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED';

// A freshly settled X share is funded by the keeper within minutes. Until then the claim
// waits instead of asking the receiving wallet to fund it; after the grace period the
// wallet-paid funding stays available as a fallback.
export const AUTO_X_FUNDING_GRACE_MS=15*60*1000;
export function awaitingAutomaticXFunding(env,settled,now=Date.now()){
  return env.FUNDED_V3_AUTO_DISBURSEMENT_ENABLED==='true'&&env[custodyFundingFlag('creator-reward')]==='true'
    &&now-Date.parse(settled?.finalizedAt)<AUTO_X_FUNDING_GRACE_MS;
}
