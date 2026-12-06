// The coin the review scripts open. richpad.fun (Mainnet) uses $BILL; any other site, such as
// the funded.vip Devnet test site or a local build, uses the newest coin it lists, so the
// checks exercise real pages there instead of a Mainnet coin it does not have.
// REVIEW_MINT and REVIEW_SYMBOL pick one explicitly.
const MAINNET = { mint: '85RhcSEMy15SNhFLmSArNm7udPKXVagVgsq4YmSopump', symbol: 'BILL' };

export async function reviewCoin(base, env = process.env, fetchJson = async url => (await fetch(url)).json()) {
  if (env.REVIEW_MINT) return { mint: env.REVIEW_MINT, symbol: String(env.REVIEW_SYMBOL || '').replace(/^\$/, '') || null };
  if (new URL(base).hostname.replace(/^www\./, '') === 'richpad.fun') return MAINNET;
  try {
    const listed = await fetchJson(new URL('/api/launches', base).href);
    const rows = (Array.isArray(listed) ? listed : listed?.launches || listed?.items || [])
      .filter(row => typeof row?.mint === 'string' && /^[A-Za-z0-9]{2,12}$/.test(String(row.symbol || '')));
    if (rows.length) return { mint: rows[0].mint, symbol: rows[0].symbol };
  } catch { /* Fall back to the Mainnet coin; its checks then report what is missing. */ }
  return MAINNET;
}

export const symbolPattern = symbol => new RegExp(String(symbol).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
