// A token's unpaid X rewards are claimed together in one payout, so the list shows
// one row per token and readiness instead of one row per collection.
const toSol = lamports => {
  const whole = lamports / 1_000_000_000n, fraction = String(lamports % 1_000_000_000n).padStart(9, '0');
  return `${whole}.${fraction}`;
};

export function groupUnpaidXClaims(claims) {
  const paid = [], groups = new Map();
  for (const claim of claims) {
    if (claim.receiptVerified === true) { paid.push(claim); continue; }
    const key = `${claim.mint}:${claim.canPrepare ? 'ready' : 'pending'}`;
    const group = groups.get(key);
    if (!group) { groups.set(key, { ...claim, rewardCount: 1 }); continue; }
    group.rewardCount += 1;
    try {
      const total = BigInt(group.amountLamports) + BigInt(claim.amountLamports);
      group.amountLamports = String(total);
      group.amountSol = toSol(total);
    } catch { group.amountSol = null; }
  }
  return [...groups.values(), ...paid];
}
