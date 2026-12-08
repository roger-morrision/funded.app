const LAMPORTS_PER_SOL = 1_000_000_000;
export const TRADE_COST_ALLOWANCE_LAMPORTS = 5_000_000n;
export const tradeAccountCostLamports=trade=>typeof trade?.networkCostsLamports==='string'&&/^(0|[1-9]\d*)$/.test(trade.networkCostsLamports)
  ?BigInt(trade.networkCostsLamports):TRADE_COST_ALLOWANCE_LAMPORTS;

export function buyRequiredLamports({ amountSol, slippagePercent, feeBps, trade = null }) {
  if (!Number.isFinite(amountSol) || amountSol <= 0 || !Number.isFinite(slippagePercent) || slippagePercent < 0.1 || slippagePercent > 10 || !Number.isInteger(feeBps) || feeBps < 0 || feeBps > 500) return null;
  const roundedLamports = Math.ceil(amountSol * LAMPORTS_PER_SOL);
  if (!Number.isSafeInteger(roundedLamports)) return null;
  const amountLamports = BigInt(roundedLamports);
  const slippageBps = BigInt(Math.ceil(slippagePercent * 100));
  const maximumSpend = trade?.maximumInputAmount != null
    ? BigInt(trade.maximumInputAmount.toString())
    : amountLamports + (amountLamports * slippageBps + 9_999n) / 10_000n;
  const appFee = trade?.feeLamports != null
    ? BigInt(trade.feeLamports.toString())
    : (amountLamports * BigInt(feeBps) + 9_999n) / 10_000n;
  return maximumSpend + appFee + tradeAccountCostLamports(trade);
}

export function hasBuyBalance(balanceLamports, inputs) {
  const required = buyRequiredLamports(inputs);
  if (balanceLamports == null || required == null) return false;
  return BigInt(balanceLamports) >= required;
}

export function buyRequiredQuoteUnits({ amount, quoteDecimals, slippagePercent, feeBps, trade = null }) {
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(quoteDecimals) || quoteDecimals < 0 || quoteDecimals > 12
    || !Number.isFinite(slippagePercent) || slippagePercent < 0.1 || slippagePercent > 10
    || !Number.isInteger(feeBps) || feeBps < 0 || feeBps > 500) return null;
  const rounded = Math.ceil(amount * 10 ** quoteDecimals);
  if (!Number.isSafeInteger(rounded)) return null;
  const principal = BigInt(rounded), slip = BigInt(Math.ceil(slippagePercent * 100));
  const maximum = trade?.maximumInputAmount != null ? BigInt(trade.maximumInputAmount.toString())
    : principal + (principal * slip + 9_999n) / 10_000n;
  const fee = trade?.feeLamports != null ? BigInt(trade.feeLamports.toString())
    : (principal * BigInt(feeBps) + 9_999n) / 10_000n;
  return maximum + fee;
}

export function hasBuyQuoteBalance({ quoteRaw, solLamports }, inputs) {
  const required = buyRequiredQuoteUnits(inputs);
  return required != null && quoteRaw != null && BigInt(quoteRaw) >= required
    && solLamports != null && BigInt(solLamports) >= tradeAccountCostLamports(inputs.trade);
}
