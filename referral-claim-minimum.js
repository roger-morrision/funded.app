// The smallest creator-fee referral payout one claim transaction may pay.
// The referrer's wallet pays the network fee to claim, so smaller amounts keep
// adding up (they never expire) until a coin's level total reaches this.
// Shared by the server routes and the browser claim buttons. The Devnet test
// deployment may lower it (server/devnet-qa-minimums.mjs); the claims list
// reports the minimum in force and the browser adopts it from there.
export const REFERRAL_MIN_CLAIM_LAMPORTS = 1_000_000n;

let current = REFERRAL_MIN_CLAIM_LAMPORTS;
const solText = lamports => (Number(lamports) / 1e9).toFixed(9).replace(/0+$/, '').replace(/\.$/, '');

export const referralMinimumSol = (minimum = current) => solText(minimum);
export const referralMinimumMessage = (minimum = current) => `Referral rewards can be claimed once a coin's level total reaches ${solText(minimum)} SOL. Smaller amounts keep adding up and never expire.`;
export const belowReferralClaimMinimum = (lamports, minimum = current) => BigInt(lamports || 0) < BigInt(minimum);

// Only a lower minimum is ever adopted from a response; anything else keeps the standard one.
export function referralMinimumFrom(data) {
  const raw = String(data?.minimumClaimLamports ?? '');
  return /^[1-9]\d{0,15}$/.test(raw) && BigInt(raw) < REFERRAL_MIN_CLAIM_LAMPORTS ? BigInt(raw) : REFERRAL_MIN_CLAIM_LAMPORTS;
}
export function adoptReferralMinimum(data) { current = referralMinimumFrom(data); return current; }
