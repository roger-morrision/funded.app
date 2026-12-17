// The smallest creator-fee referral payout one claim transaction may pay.
// The referrer's wallet pays the network fee to claim, so smaller amounts keep
// adding up (they never expire) until a coin's level total reaches this.
// Shared by the server routes and the browser claim buttons.
export const REFERRAL_MIN_CLAIM_LAMPORTS = 1_000_000n;
export const REFERRAL_MIN_CLAIM_SOL = '0.001';
export const REFERRAL_MIN_CLAIM_MESSAGE = `Referral rewards can be claimed once a coin's level total reaches ${REFERRAL_MIN_CLAIM_SOL} SOL. Smaller amounts keep adding up and never expire.`;

export const belowReferralClaimMinimum = lamports => BigInt(lamports || 0) < REFERRAL_MIN_CLAIM_LAMPORTS;
