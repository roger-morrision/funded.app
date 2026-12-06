// These browser-facing routes enforce their own Devnet origin, finalized
// collection, approved program, and wallet signature checks before writing.
const walletSignedV3Path = /^\/api\/tokens\/[1-9A-HJ-NP-Za-km-z]{32,44}\/v3-(?:settlement|community-funding|creator-reward-funding|holder-reward-funding|creator-wallet-payout|referral-payout|operations-payout)\/[1-9A-HJ-NP-Za-km-z]{64,88}(?:\/[1-3])?$/;

const recipientBatchPath = /^\/api\/tokens\/[1-9A-HJ-NP-Za-km-z]{32,44}\/v3-(?:creator-wallet-claim-batch|referral-claim-batch\/[1-3])$/;

// Pair-token claims check the app origin, the wallet session and (for X) the X session themselves.
const pairedClaimPath = /^\/api\/tokens\/[1-9A-HJ-NP-Za-km-z]{32,44}\/paired-claim\/(?:creator|referral|x)$/;

export function publicWalletSignedV3Post(path) {
  return walletSignedV3Path.test(path) || recipientBatchPath.test(path) || pairedClaimPath.test(path);
}
