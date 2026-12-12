import { apiRequest } from '../../../client.js';

// Figures for a call card or share banner, from the call's recorded market cap
// (SOL), the current market cap and the caller's held share of supply.
export function callFigures({ calledCapSol, currentCapSol, holdingPercent, solUsd, purchase = null }) {
  const usd = Number(solUsd) > 0 ? Number(solUsd) : null;
  const called = Number(calledCapSol) > 0 ? Number(calledCapSol) : null, current = Number(currentCapSol) > 0 ? Number(currentCapSol) : null;
  const share = Number(holdingPercent) > 0 ? Number(holdingPercent) / 100 : null;
  const multiple = called && current ? current / called : null;
  // Mark the original buy to its own entry MC, independently of wallet holdings.
  // This is an estimate, not a record of later sales or executable proceeds.
  const cost = /^\d+$/.test(purchase?.solLamports ?? '') ? Number(purchase.solLamports) / 1e9 : null;
  const entry = purchase?.marketCapSol;
  const purchaseChange = Number.isFinite(entry) && entry > 0 && current ? current / entry - 1 : null;
  const pnl = cost > 0 && Number.isFinite(cost) && Number.isFinite(purchaseChange) ? cost * purchaseChange : null;
  const purchasePnlSol = Number.isFinite(pnl) && Number.isFinite(purchaseChange * 100) ? pnl : null;
  return {
    purchase, calledCapSol:called, currentCapSol:current, solUsd:usd,
    purchasePnlSol, purchasePnlPercent: purchasePnlSol === null ? null : purchaseChange * 100,
    multiple, changePercent: multiple ? (multiple - 1) * 100 : null,
    calledCapUsd: called && usd ? called * usd : null, currentCapUsd: current && usd ? current * usd : null,
    holdUsd: share && current && usd ? share * current * usd : null,
    holdChangeUsd: share && current && called && usd ? share * (current - called) * usd : null,
  };
}
export const usdShort = value => {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value), sign = value < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(2)}K`;
  return `${sign}$${abs >= 1 || abs === 0 ? abs.toFixed(2) : abs.toPrecision(2)}`;
};
export const signedUsd = value => Number.isFinite(value) ? `${value >= 0 ? '+' : '-'}${usdShort(Math.abs(value))}` : '—';
// Below 0.1x one decimal would read "0.0x" for a coin that is still trading.
export const multipleBadge = multiple => Number.isFinite(multiple) && multiple > 0 ? `${multiple >= 10 ? multiple.toFixed(0) : multiple >= 0.1 ? multiple.toFixed(1) : multiple.toFixed(2)}x` : '';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
export function purchasedSolText(lamports) {
  if(typeof lamports!=='string'||!/^\d+$/.test(lamports))return '—';
  const hundredths=(BigInt(lamports)+9999999n)/10000000n;
  return `${hundredths/100n}.${String(hundredths%100n).padStart(2,'0')} SOL`;
}
export function callMetricsMarkup(figures) {
  const purchase=figures.purchase;
  const entry=purchase ? purchase.marketCapSol : figures.calledCapSol;
  const cap=value=>Number.isFinite(value)&&value>0 ? figures.solUsd ? usdShort(value*figures.solUsd) : `${value} SOL` : '—';
  const pnl=figures.purchasePnlSol;
  const solAmount=Math.abs(pnl)>=0.01||pnl===0 ? Math.abs(pnl).toFixed(2) : Math.abs(pnl).toPrecision(2);
  const estimate=Number.isFinite(pnl) ? `${figures.solUsd ? signedUsd(pnl*figures.solUsd) : `${pnl>=0?'+':'-'}${solAmount} SOL`} (${figures.purchasePnlPercent>=0?'+':''}${figures.purchasePnlPercent.toFixed(2)}%)` : '—';
  const change=purchase ? `<span class="callout-pnl"${Number.isFinite(pnl)?` data-trend="${pnl>=0?'up':'down'}"`:''} title="Market-cap-based estimate for the original buy. Does not account for execution price differences, fees or later sales."><i>Est. P&amp;L</i> ${esc(estimate)}</span>`
    : Number.isFinite(figures.holdChangeUsd) ? `<span class="callout-pnl" data-trend="${figures.holdChangeUsd>=0?'up':'down'}">${esc(signedUsd(figures.holdChangeUsd))}</span>` : '';
  return `<span class="callout-purchase-amount"><i>Bought</i> ${esc(purchasedSolText(purchase?.solLamports))}</span><span><i>${purchase?'Entry MC':'Call MC'}</i> ${esc(cap(entry))}</span><span><i>Now MC</i> ${esc(cap(figures.currentCapSol))}</span>${!purchase&&Number.isFinite(figures.holdUsd)?`<span><i>Hold</i> ${esc(usdShort(figures.holdUsd))}</span>`:''}${change}`;
}
// One-line token row shown under a call: logo · $SYMBOL · MC · Hold · ±$ since the call.
export function callPillMarkup({ mint, symbol = '', figures = {} }) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint || '')) return '';
  const ticker = String(symbol || '').replace(/^\$/, '') || `${mint.slice(0, 4)}…`;
  return `<a class="callout-token-row" href="/token/${encodeURIComponent(mint)}" title="Verified purchase amount, entry market cap and current market cap"><img src="/api/tokens/${encodeURIComponent(mint)}/logo" alt="" width="18" height="18" loading="lazy" decoding="async" data-initial="${esc(ticker.slice(0, 1).toUpperCase())}"><strong>$${esc(ticker)}</strong>${callMetricsMarkup(figures)}<span class="callout-chevron" aria-hidden="true">›</span></a>`;
}

const loadImage = src => new Promise(resolve => {
  const image = new Image(); image.crossOrigin = 'anonymous';
  const timer = setTimeout(() => resolve(null), 5000);
  image.onload = () => { clearTimeout(timer); resolve(image); };
  image.onerror = () => { clearTimeout(timer); resolve(null); };
  image.src = src;
});

export function callShareText({ symbol, text, figures, own }) {
  const ticker = symbol ? `$${String(symbol).replace(/^\$/, '')}` : 'this coin';
  const quote = String(text || '').trim().slice(0, 110);
  const move = Number.isFinite(figures.changePercent) ? ` → now ${usdShort(figures.currentCapUsd)} (${figures.changePercent >= 0 ? '+' : ''}${figures.changePercent.toFixed(1)}%)` : '';
  return `📣 ${own ? 'My call' : 'Call'} on ${ticker}${quote ? `: "${quote}"` : ''}\nCalled at ${usdShort(figures.calledCapUsd)} MC${move}\nTrack it on richpad.fun 👇`;
}

// Open the share dialog for a call: banner, prefilled post and every channel.
export async function openCallShare({ call, solUsd, wallet, referralCode = '', callerLabel = '' }) {
  const mint = call?.mint;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint || '')) return;
  let symbol = call.token?.symbol || call.symbol || '';
  if (!symbol) symbol = (await apiRequest(`/api/tokens/market?mints=${encodeURIComponent(mint)}`, { signal: AbortSignal.timeout(6000) }).catch(() => null))?.data?.items?.[0]?.symbol || '';
  const figures = callFigures({ calledCapSol: call.calledMarketCapSol, currentCapSol: call.currentMarketCapSol, holdingPercent: call.holdingPercent, solUsd, purchase:call.purchase });
  const logoImage = await loadImage(`${location.origin}/api/tokens/${encodeURIComponent(mint)}/logo`);
  const own = Boolean(wallet && call.author === wallet);
  const url = new URL(`/token/${encodeURIComponent(mint)}`, location.origin);
  if (referralCode) url.searchParams.set('ref', referralCode);
  const { initShareComposer, openShareComposer } = await import('../../../share-tools.js');
  initShareComposer();
  openShareComposer({ kind: 'callout', title: own ? 'Share your call' : 'Share this call', network: 'Solana', url: url.toString(),
    text: callShareText({ symbol, text: call.text, figures, own }),
    result: { kind: 'callout', verified: true, mint, symbol, text: call.text, logoImage, figures, referralCode,
      caller: callerLabel || `${String(call.author).slice(0, 4)}…${String(call.author).slice(-4)}`, createdAt: call.createdAt } });
}

// Token logos in call rows fall back to the symbol's first letter when they fail to load.
if (globalThis.document && !globalThis.__richpadCallLogoFallback) {
  globalThis.__richpadCallLogoFallback = true;
  globalThis.document.addEventListener('error', event => {
    const image = event.target;
    if (image?.tagName !== 'IMG' || !image.dataset?.initial || !image.closest?.('.callout-token-row')) return;
    image.replaceWith(Object.assign(globalThis.document.createElement('span'), { className: 'callout-token-initial', textContent: image.dataset.initial }));
  }, true);
}
