// Display-only spot prices for holdings the Explore index does not cover (older
// launches, test coins). Reads the token's own Pump bonding curve, or its
// canonical PumpSwap pool once the curve completed. Only SOL-quoted markets are
// priced; the result is an implied spot ratio, not an executable quote.
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const cache = new Map(); // mint -> { at, priceSol }
const CACHE_MS = 60_000;

async function readBatches(rpc, keys) {
  const out = [];
  for (let start = 0; start < keys.length; start += 100) out.push(...await rpc.getMultipleAccountsInfo(keys.slice(start, start + 100)));
  return out;
}

export function cachedHoldingPriceSol(mint) {
  const hit = cache.get(mint);
  return hit && Date.now() - hit.at < CACHE_MS ? hit.priceSol : undefined;
}

export async function enrichHoldingsOnchainPrice({ holdings, needsPrice, getSolana, getConnection, readCurveMetrics, readPumpSwapMetrics, isCurrent, onUpdate }) {
  const rows = holdings.filter(row => MINT.test(row.mint) && Number.isInteger(row.decimals) && needsPrice(row));
  for (const row of rows) { const hit = cachedHoldingPriceSol(row.mint); if (hit !== undefined) row.priceSol = hit; }
  const pending = rows.filter(row => cachedHoldingPriceSol(row.mint) === undefined);
  if (!pending.length) { if (rows.some(row => row.priceSol > 0)) onUpdate(); return; }
  try {
    const { PublicKey, NATIVE_MINT, unpackAccount } = await getSolana();
    const { PUMP_PROGRAM_ID, PUMP_SDK, bondingCurvePda } = await import('@pump-fun/pump-sdk');
    const rpc = await getConnection();
    const mints = pending.map(row => new PublicKey(row.mint));
    const curves = await readBatches(rpc, mints.map(mint => bondingCurvePda(mint)));
    if (!isCurrent()) return;
    const priced = new Map();
    const completed = [];
    pending.forEach((row, index) => {
      const info = curves[index];
      const curve = info?.owner?.equals(PUMP_PROGRAM_ID) ? PUMP_SDK.decodeBondingCurveNullable(info) : null;
      if (!curve) return;
      const quote = curve.quoteMint;
      if (quote && !quote.equals?.(NATIVE_MINT) && !quote.equals?.(PublicKey.default)) return;
      if (curve.complete) { completed.push({ row, mint: mints[index] }); return; }
      const price = readCurveMetrics(curve, { supply: 0, decimals: row.decimals }).curvePriceSol;
      if (price > 0) priced.set(row.mint, price);
    });
    if (completed.length) {
      const { PUMP_AMM_PROGRAM_ID, PUMP_AMM_SDK, canonicalPumpPoolPda } = await import('@pump-fun/pump-swap-sdk');
      const pools = await readBatches(rpc, completed.map(({ mint }) => canonicalPumpPoolPda(mint)));
      const found = completed.flatMap((item, index) => {
        try {
          const pool = pools[index]?.owner?.equals(PUMP_AMM_PROGRAM_ID) ? PUMP_AMM_SDK.decodePool(pools[index]) : null;
          return pool?.baseMint?.equals(item.mint) && pool.quoteMint?.equals(NATIVE_MINT) ? [{ ...item, pool }] : [];
        } catch { return []; }
      });
      const vaults = found.length ? await readBatches(rpc, found.flatMap(({ pool }) => [pool.poolBaseTokenAccount, pool.poolQuoteTokenAccount])) : [];
      found.forEach(({ row, pool }, index) => {
        try {
          const base = unpackAccount(pool.poolBaseTokenAccount, vaults[index * 2], vaults[index * 2]?.owner);
          const quote = unpackAccount(pool.poolQuoteTokenAccount, vaults[index * 2 + 1], vaults[index * 2 + 1]?.owner);
          const price = readPumpSwapMetrics({ baseAmount: base.amount, quoteAmount: quote.amount, virtualQuoteAmount: pool.virtualQuoteReserves ?? 0, baseDecimals: row.decimals, quoteDecimals: 9, supply: 0 }).poolPriceSol;
          if (price > 0) priced.set(row.mint, price);
        } catch {}
      });
    }
    if (!isCurrent()) return;
    const now = Date.now();
    for (const row of pending) { const price = priced.get(row.mint) ?? null; cache.set(row.mint, { at: now, priceSol: price }); if (price) row.priceSol = price; }
    if (priced.size || rows.some(row => row.priceSol > 0)) onUpdate();
  } catch { /* Prices are optional display data; balances stay as read. */ }
}
