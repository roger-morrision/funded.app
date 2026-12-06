// The Rewards list shows one row per coin with its totals: what has been claimed and what is
// still unclaimed. A coin's ready rewards are claimed together in one payout, so the individual
// collections are never listed.
const toSol = lamports => {
  const whole = lamports / 1_000_000_000n, fraction = String(lamports % 1_000_000_000n).padStart(9, '0');
  return `${whole}.${fraction}`;
};
const lamportsOf = claim => { try { return BigInt(claim.amountLamports); } catch { return null; } };

export function groupXClaimsByCoin(claims) {
  const coins = new Map();
  for (const claim of claims) {
    let coin = coins.get(claim.mint);
    if (!coin) { coin = { mint: claim.mint, ready: [], waiting: [], paid: [] }; coins.set(claim.mint, coin); }
    (claim.receiptVerified === true ? coin.paid : claim.canPrepare ? coin.ready : coin.waiting).push(claim);
  }
  const sum = list => { let total = 0n, complete = true; for (const claim of list) { const value = lamportsOf(claim); if (value == null) complete = false; else total += value; } return { total, complete }; };
  const rows = [];
  for (const coin of coins.values()) {
    const ready = sum(coin.ready), waiting = sum(coin.waiting), paid = sum(coin.paid);
    const unclaimed = ready.total + waiting.total, complete = ready.complete && waiting.complete && paid.complete;
    const lead = coin.ready[0] || coin.waiting[0] || coin.paid[0];
    const latest = [...coin.paid].sort((a, b) => Date.parse(b.paidAt || 0) - Date.parse(a.paidAt || 0))[0];
    const fullyPaid = coin.ready.length + coin.waiting.length === 0;
    rows.push({ ...lead, mint: coin.mint, rewardCount: coin.ready.length || 1,
      canPrepare: coin.ready.length > 0, receiptVerified: fullyPaid,
      status: fullyPaid ? 'paid' : lead.status,
      amountLamports: String(fullyPaid ? paid.total : unclaimed),
      amountSol: complete ? toSol(fullyPaid ? paid.total : unclaimed) : null,
      claimedLamports: String(paid.total), claimedSol: complete ? toSol(paid.total) : null,
      pendingSol: coin.ready.length && waiting.total > 0n ? toSol(waiting.total) : null,
      ...(latest ? { payoutWallet: latest.payoutWallet, payoutSignature: latest.payoutSignature, paidAt: latest.paidAt } : {}) });
  }
  // Coins with something to claim first, then fully claimed coins.
  return rows.sort((a, b) => Number(a.receiptVerified) - Number(b.receiptVerified));
}
