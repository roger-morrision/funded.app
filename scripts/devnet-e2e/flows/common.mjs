import { FlowBlockedError } from '../flow.mjs';

export const RECEIVER_IDS = ['creator', 'holders', 'community', 'operations', 'referral-1', 'referral-2', 'referral-3', 'buyback', 'x'];

export function targetMint(ctx) {
  const mint = ctx.state.launch?.mint || ctx.env.FUNDED_E2E_MINT;
  if (!mint) throw new FlowBlockedError('Needs a launched mint: run launch-standard first in this invocation, or set FUNDED_E2E_MINT.');
  return mint;
}

export async function feeActivity(ctx, mint) {
  const r = await ctx.api.get(`/api/tokens/${mint}/fee-activity`);
  if (!r.ok) throw new Error(`fee-activity returned HTTP ${r.status}.`);
  return r.data;
}

// The app indexes a settlement shortly after it finalizes on-chain. Payout checks wait
// (read-only, bounded by the poll settings) until the app shows the allocations.
export async function indexedFeeActivity(ctx, mint) {
  const { pollUntil } = await import('../poll.mjs');
  return pollUntil(ctx, async () => {
    const activity = await feeActivity(ctx, mint);
    return sumAllocated(activity) > 0n ? { done: true, value: activity } : { done: false, info: 'settlement not indexed yet' };
  }, { label: `fee-activity allocations for ${mint}` });
}

export const receiverRows = activity => Object.fromEntries((activity.overview?.receivers || []).map(row => [row.id, row]));

export const sumAllocated = activity => (activity.overview?.receivers || []).reduce((total, row) => total + BigInt(row.allocatedLamports || 0), 0n);

export const sumCollected = activity => (activity.collections || []).reduce((total, row) => total + BigInt(row.collectedLamports || 0), 0n);

export function assertPaidWithinAllocation(activity) {
  for (const row of activity.overview?.receivers || []) {
    if (BigInt(row.confirmedPaidLamports || 0) > BigInt(row.allocatedLamports || 0)) throw new Error(`Receiver ${row.id} paid more than allocated.`);
  }
}

export async function apiCheck(ctx, name, path, predicate = () => true) {
  try {
    const r = await ctx.api.get(path);
    return { name, ok: r.ok && Boolean(predicate(r.data)), detail: `http ${r.status}` };
  } catch (error) { return { name, ok: false, detail: String(error.message || error) }; }
}

export const hasEnv =(ctx, name) => ({ name: `env-${name}`, ok: Boolean(ctx.env[name]), detail: ctx.env[name] ? 'set' : 'not set' });
