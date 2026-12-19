import { paginateHistory } from '../../../history-pagination.js';
import { portfolioTokenIdentity } from '../../../token-identity.js';
import { shortAddress, escapeHtml, formatOnChainNumber, formatDashboardUsd } from '../shared/display.js';
import { matchedTradePnl } from '../../../portfolio-model.js';
import { revealPortfolioFocus } from './focus-visibility.js';
import { holdingImageUrl } from './holdings-metadata.js';
import { tokenArtworkUrl } from '../shared/token-artwork.js';
import { tokenIdentityMarkup, rememberTokenIdentity, solUsdPrice } from '../shared/token-identity.js';
import { icon } from '../../../ui-icons.js';

// Per-token spot price for the value tooltip; tiny launch prices keep three significant digits.
const formatSpotUsd = usd => usd >= 0.01 ? formatDashboardUsd(usd) : `$${usd.toLocaleString('en-US', { maximumSignificantDigits: 3 })}`;

// Receive current state on every render; the application owns data and wallet lifecycles.
export function renderPortfolio(
  {
    connectedWalletAddress,
    portfolioHoldings,
    portfolioTradeHistory,
    assets,
    exploreScannedCount,
    PROTOCOL_FUNDED_MINT,
  },
  {
    portfolioUnitPriceUsd,
    verifiedLaunchPolicyForMint = () => null,
    walletDetailTrades,
    formatOnchainAge,
    exploreExplorer,
    document = globalThis.document,
  } = {}
) {
  const status = document.querySelector('#portfolio-holdings-status');
  const rows = document.querySelector('#portfolio-holding-rows');
  const value = document.querySelector('#portfolio-total-value');
  const pnl = document.querySelector('#portfolio-observed-pnl');
  if (!status || !rows || !value || !pnl) return;
  const address = connectedWalletAddress;
  for (const panel of ['holdings']) {
    const content = document.querySelector(`#portfolio-${panel}-content`);
    const disconnected = document.querySelector(`#portfolio-${panel}-disconnected`);
    if (content) content.hidden = !address;
    if (disconnected) disconnected.hidden = Boolean(address);
  }
  const current = portfolioHoldings.wallet === address && portfolioHoldings.status === 'ready';
  const partial = current && portfolioHoldings.coverage === 'Partial token-program coverage';
  const holdings = current ? portfolioHoldings.accounts : [];
  const assetByMint = new Map(assets.map(asset => [asset.address, asset]));
  const decimalsByMint = new Map(assets.filter(asset => Number.isInteger(asset.mintDecimals)).map(asset => [asset.address, asset.mintDecimals]));
  for (const holding of holdings) decimalsByMint.set(holding.mint, holding.decimals);
  let pricedCount = 0;
  let total = 0;
  rows.innerHTML = holdings.map(holding => {
    const asset = assetByMint.get(holding.mint);
    const marketUsd = Number(holding.market?.priceUsd);
    const unitUsd = portfolioUnitPriceUsd(asset, holding) ?? (Number.isFinite(marketUsd) && marketUsd > 0 ? marketUsd : null);
    const holdingValue = unitUsd == null ? null : holding.quantity * unitUsd;
    if (holdingValue != null) { pricedCount += 1; total += holdingValue; }
    const launch=verifiedLaunchPolicyForMint(holding.mint);
    const identity = portfolioTokenIdentity(holding.mint, {asset, launch, metadata:holding.metadata, market:holding.market, fundedMint:PROTOCOL_FUNDED_MINT});
    const image=holding.mint===PROTOCOL_FUNDED_MINT?'/richpad-mark.svg':(launch?.onchainVerified ? tokenArtworkUrl(holding.mint,holdingImageUrl(launch.imageUri)) : null)||holdingImageUrl(holding.metadata?.image)||holdingImageUrl(asset?.imageUri)||holdingImageUrl(holding.market?.logoUri);
    return `<a class="portfolio-holding-row" href="/token/${encodeURIComponent(holding.mint)}"><span class="portfolio-holding-token"><span class="portfolio-holding-logo" aria-hidden="true">${escapeHtml(identity.label==='Unnamed token'?'?':identity.label.replace(/^\$/,'').slice(0,2))}${image?`<img src="${escapeHtml(image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`:''}</span><span class="portfolio-holding-identity"><strong>${escapeHtml(identity.label)}</strong><small>${escapeHtml(identity.description)}</small><small class="portfolio-token-address" title="${escapeHtml(holding.mint)}">${escapeHtml(identity.address)}</small></span></span><span class="portfolio-holding-balance">${escapeHtml(formatOnChainNumber(holding.quantity, 6))}</span><span class="portfolio-holding-value"${unitUsd == null ? '' : ` title="${escapeHtml(`${formatSpotUsd(unitUsd)} per token`)}"`}>${holdingValue == null ? '—' : escapeHtml(formatDashboardUsd(holdingValue))}</span></a>`;
  }).join('') || `<div class="empty-state">${!address ? 'Connect a wallet to see token holdings.' : portfolioHoldings.status === 'loading' ? 'Checking live Solana balances…' : portfolioHoldings.status === 'unavailable' ? `Token balances are unavailable from Solana RPC. ${escapeHtml(portfolioHoldings.reason || 'Select Refresh to retry.')}` : partial ? 'Some token balances could not be checked. Select Refresh to retry.' : 'No SPL token holdings in this wallet.'}</div>`;
  status.textContent = !address ? 'Connect wallet' : current ? `${holdings.length} ${partial ? holdings.length === 1 ? 'observed token' : 'observed tokens' : 'tokens'} · ${portfolioHoldings.coverage}${pricedCount < holdings.length ? ` · ${holdings.length - pricedCount} without price` : ''}${partial ? ' · Select Refresh to retry.' : ''}` : portfolioHoldings.status === 'loading' ? 'Checking Solana balances' : 'Balance lookup unavailable';
  value.textContent = pricedCount ? formatDashboardUsd(total) : holdings.length ? '—' : current && !partial ? '$0.00' : '—';
  const trades = address ? walletDetailTrades(address) : [];
  for (const trade of trades) if (Number.isInteger(trade.decimals)) decimalsByMint.set(trade.mint,trade.decimals);
  const observed = matchedTradePnl(trades.filter(trade=>!trade.quoteMint), decimalsByMint);
  for (const holding of holdings) if (holding.market?.symbol) rememberTokenIdentity(holding.mint, holding.market);
  const solUsd = solUsdPrice();
  const usdText = sol => solUsd > 0 && Number.isFinite(Number(sol)) ? formatDashboardUsd(Number(sol) * solUsd) : '—';
  pnl.textContent = observed.matchedSales ? `${observed.pnlSol >= 0 ? '+' : ''}${formatOnChainNumber(observed.pnlSol, 5)} SOL` : '—';
    pnl.title = observed.matchedSales ? `${observed.matchedSales} sale${observed.matchedSales === 1 ? '' : 's'} matched to buys observed in the last 24 hours. Excludes fees, unmatched trades and open positions.` : 'Cost basis is unavailable for older holdings and unmatched trades.';
    let basis = document.querySelector('#portfolio-calculation-basis');
    if (!basis) { basis = document.createElement('p'); basis.id = 'portfolio-calculation-basis'; basis.className = 'flow-note'; pnl.closest('article, .portfolio-stat')?.append(basis); if (!basis.isConnected) pnl.parentElement?.after(basis); }
    basis.textContent = `Holdings value covers ${pricedCount} of ${holdings.length} observed tokens${partial ? '; token-account coverage is partial' : ''}. Transferred or older holdings have unknown cost basis; missing values are not zero.${trades.some(trade=>trade.quoteMint) ? ' Paired-token trades are excluded from SOL profit and loss.' : ''}`;
  paginateHistory(rows, {document, label:'Holdings', selector:'.portfolio-holding-row', key:address});
  rows.querySelectorAll('.portfolio-holding-logo img').forEach(image=>{image.addEventListener('error',()=>image.remove(),{once:true});if(image.complete&&!image.naturalWidth)image.remove();});
  // Read-only refreshes can change the page height while the keyboard owns Refresh.
  const active=document.activeElement;
  if(['portfolio-refresh'].includes(active?.id))revealPortfolioFocus(active,document);
}
