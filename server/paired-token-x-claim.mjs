import { PAIRED_X_CLAIMS } from './paired-token-claims.mjs';
import {pairedClaimExecutionError} from './paired-token-wallet-claims.mjs';

// Preserve historical rows for original-only investigation. A signature/status
// label alone cannot authorize either funding transport or a scheduler payout.
export const openPairedXClaim = (state, mint) => Object.values(state[PAIRED_X_CLAIMS] || {})
  .find(row => row?.mint === mint && ['signed', 'funded'].includes(row.status)) || null;

export async function claimPairedXReward() {
  throw pairedClaimExecutionError();
}
