// The Rewards overview reads each category's latest list from here. The existing
// panels (creator fees, referral rewards, X rewards) publish what they already
// loaded, so the overview makes no extra requests and shows the same numbers.
//
// A payload is { status, rows, tokens } where status is one of
//   'ready' | 'loading' | 'wallet' (no wallet) | 'signin' (wallet sign-in needed)
//   | 'x-signin' (X sign-in needed) | 'unavailable'
// and each row is { state:'unclaimed'|'upcoming'|'claimed', label, at, lamports }.
// tokens lists pair-token amounts as text ({ unclaimed:[], upcoming:[], claimed:[] }).
const latest = new Map();

export function publishRewardCategory(kind, payload) {
  latest.set(kind, { rows: [], tokens: {}, ...payload });
  globalThis.dispatchEvent?.(new CustomEvent('funded:reward-category', { detail: { kind } }));
}

export const rewardCategory = kind => latest.get(kind) || null;

// Server claim statuses: paid = claimed, claimable = unclaimed, verification-pending =
// a claim on its way (shown as Upcoming: the amount is known and being confirmed).
export const CLAIM_STATE = { paid: 'claimed', claimable: 'unclaimed', 'verification-pending': 'upcoming' };

export function coinLabel(mint, coins = {}) {
  const meta = coins?.[mint] || {};
  return meta.symbol ? `$${meta.symbol}` : meta.name || `${String(mint || '').slice(0, 4)}…${String(mint || '').slice(-4)}`;
}

const lamportsOf = value => { try { return BigInt(value || '0'); } catch { return 0n; } };

// Rows for creator fees and referral rewards (SOL claims with a status).
export function claimRows(claims = [], coins = {}, describe = () => '') {
  return claims.map(claim => {
    const state = CLAIM_STATE[claim?.status];
    if (!state) return null;
    const detail = describe(claim);
    return { state, label: `${coinLabel(claim.mint, coins)}${detail ? ` · ${detail}` : ''}`,
      at: (state === 'claimed' && claim.paidAt) || claim.recordedAt || claim.paidAt || claim.createdAt || null, lamports: lamportsOf(claim.amountLamports) };
  }).filter(Boolean);
}

// Pair-token totals (already formatted with their own symbol) per state.
export function tokenTotals(coins = [], totals) {
  return { unclaimed: totals(coins, 'claimable'), upcoming: totals(coins, 'pending'), claimed: totals(coins, 'paid') };
}

// X rewards: one row per coin from the X claim list (scoped to the signed-in X account).
export function xRows(claims = [], labelFor = () => null) {
  return claims.map(claim => {
    let lamports; try { lamports = BigInt(claim.amountLamports); } catch { return null; }
    const state = claim.receiptVerified ? 'claimed' : claim.canPrepare ? 'unclaimed' : 'upcoming';
    const policy = labelFor(claim.mint);
    const label = policy?.symbol ? `$${String(policy.symbol).replace(/^\$/, '')}` : policy?.name || coinLabel(claim.mint);
    return { state, label, at: claim.paidAt || claim.recordedAt || null, lamports };
  }).filter(Boolean);
}
