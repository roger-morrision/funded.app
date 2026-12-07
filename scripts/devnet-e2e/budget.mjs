export class BudgetError extends Error {}

// Lamports a flow may be funded with. Estimates from the 24 and 25 Nov Devnet runs.
export const FLOW_BUDGETS_LAMPORTS = Object.freeze({
  'admin-operations-withdrawal': 5_000_000n, 'launch-standard': 260_000_000n,
  'launch-promotion': 300_000_000n, 'buy-and-sell': 120_000_000n,
  'collect-and-settle': 20_000_000n, 'creator-payout': 10_000_000n,
  'holder-rewards': 30_000_000n, 'daily-bonus': 30_000_000n, 'x-payout': 10_000_000n,
  'protocol-payouts': 20_000_000n, 'buyback-burn': 150_000_000n,
  'community-claim': 1_250_000_000n, 'developer-unlock': 260_000_000n, 'recovery': 20_000_000n,
  'referral-lifecycle': 330_000_000n, 'boost-purchase': 850_000_000n, 'listing-purchase': 15_000_000n, 'airdrop-claims': 0n,
});

export function createBudget({ capLamports }) {
  let committed = 0n;
  const perFlow = new Map();
  return {
    reserve(flowId, lamports) {
      const amount = BigInt(lamports);
      if (amount < 0n) throw new BudgetError('Budget amounts cannot be negative.');
      if (committed + amount > capLamports) throw new BudgetError(`Funding ${flowId} would exceed the ${capLamports} lamport total cap.`);
      committed += amount;
      perFlow.set(flowId, (perFlow.get(flowId) || 0n) + amount);
    },
    summary: () => ({ capLamports: String(capLamports), committedLamports: String(committed),
      perFlow: Object.fromEntries([...perFlow].map(([id, value]) => [id, String(value)])) }),
  };
}
