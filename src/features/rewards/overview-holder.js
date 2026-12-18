import { getJSON, nextUtcHour } from '../growth/format.js';
import { coinLabel, publishRewardCategory } from './overview-feed.js';

// Holder rewards are paid automatically, so there is nothing to claim. Claimed = verified
// SOL holder payouts to this wallet (public payment history) plus token airdrops it
// received (/api/rewards/totals). Upcoming = the next hourly cycle, which has a time but
// no per-wallet estimate.
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function tokenAmount(baseUnits, decimals) {
  const value = BigInt(baseUnits), scale = 10n ** BigInt(decimals || 0);
  const fraction = decimals ? String(value % scale).padStart(decimals, '0').replace(/0+$/, '') : '';
  return `${(value / scale).toLocaleString('en-US')}${fraction ? `.${fraction}` : ''}`;
}

export function holderRows({ wallet, history, totals, holderActive, labelFor = () => null, now = Date.now() }) {
  const rows = [];
  const label = mint => {
    const policy = labelFor(mint);
    return policy?.symbol ? `$${String(policy.symbol).replace(/^\$/, '')}` : policy?.name || coinLabel(mint);
  };
  for (const row of history?.verifiedPayouts || []) {
    if (row?.to !== wallet || row.source !== 'automatic-holder' || !Number.isSafeInteger(row.actualReceivedLamports)) continue;
    rows.push({ state:'claimed', label:`${label(row.mint)} holder SOL`, lamports:BigInt(row.actualReceivedLamports),
      at:Number.isFinite(row.blockTime) && row.blockTime > 0 ? new Date(row.blockTime * 1000).toISOString() : null });
  }
  for (const drop of Array.isArray(totals?.airdrops) ? totals.airdrops : []) {
    if (!ADDRESS.test(String(drop?.mint || '')) || !/^[1-9]\d*$/.test(String(drop.amountBaseUnits || ''))) continue;
    const symbol = String(drop.symbol || 'tokens');
    rows.push({ state:'claimed', label:`$${symbol.replace(/^\$/, '')} airdrop`, lamports:null,
      text:`${tokenAmount(drop.amountBaseUnits, Number(drop.decimals) || 0)} ${symbol}`, at:null });
  }
  if (holderActive) rows.push({ state:'upcoming', label:'Next holder cycle', lamports:null, at:new Date(nextUtcHour(now)).toISOString(),
    when:'next UTC hour' });
  return rows;
}

// Loads and publishes the holder category for the connected wallet. Re-reads at most once a minute.
export function createHolderLoader(app) {
  let loadedFor = null, loadedAt = 0, serial = 0, holderActive = null;
  void getJSON('/api/rewards/automatic').then(data => { holderActive = data ? data.status === 'active' : null; });
  return async function loadHolder({ force = false } = {}) {
    const wallet = app.connectedWalletAddress || '';
    if (!wallet) { serial++; loadedFor = null; publishRewardCategory('holder', { status:'wallet' }); return; }
    if (!force && loadedFor === wallet && Date.now() - loadedAt < 60_000) return;
    loadedFor = wallet; loadedAt = Date.now(); const id = ++serial;
    publishRewardCategory('holder', { status:'loading' });
    const [history, totals] = await Promise.all([getJSON('/api/evidence/payment-history'),
      getJSON(`/api/rewards/totals?wallet=${encodeURIComponent(wallet)}`)]);
    if (id !== serial || app.connectedWalletAddress !== wallet) return;
    if (!Array.isArray(history?.verifiedPayouts) || history.status === 'unavailable') {
      loadedFor = null; publishRewardCategory('holder', { status:'unavailable' }); return;
    }
    const rows = holderRows({ wallet, history, totals, holderActive, labelFor:mint => app.verifiedLaunchPolicyForMint?.(mint) });
    publishRewardCategory('holder', { status:'ready', rows,
      note:history.status === 'partial' ? 'Payment history is partial right now; claimed totals may be higher.' : '',
      empty:'No holder payouts to this wallet yet.' });
  };
}
