import { renderCoinBurnDashboard } from '../../features/coin/burn-dashboard.js';
import {renderIndexedMarket} from '../../features/coin/indexed-market.js';
import { serverCoinIdentity } from '../../features/coin/server-identity.js';
// Dependencies and mutable application state are read live through appState.
export function createCoinStateController(appState) {
  // app-source: 979
  function resetCoinSurface(mintAddress){
    const retry = document.querySelector('#coin-retry'); if (retry) retry.hidden = true;
    renderCoinBurnDashboard({mint:mintAddress,status:'loading',cluster:appState.EXPLORE_CLUSTER});
    appState.coinTradeEstimate = null;
    appState.renderTradeAmountEstimate();
    document.querySelector('#coin-profile-about-tab')?.click();
    document.querySelector('#coin-launched-by')?.remove();
    appState.ensureCoinChatTab();
    appState.ensureCoinPolicyAccordion();
    const coinMainColumn = document.querySelector('.coin-main-column');
    const transactionPanel = document.querySelector('.coin-tabs-panel');
    if (coinMainColumn && transactionPanel?.parentElement !== coinMainColumn) coinMainColumn.append(transactionPanel);
    appState.ensureCoinCommunityPanel();
    appState.renderCoinCreatorHeader('');
    appState.coinChatMessages = [];
    appState.coinChatState = { loading: true, enabled: false, reason: '' };
    appState.renderCoinCommunityPanel();
    appState.coinActivity = { status: 'loading', collections: [], claims: [], accounts: [] };
    appState.coinSummaryLaunch = null;
    appState.coinSummaryLedgerMint = null;
    appState.renderCoinFeeDashboard();
    appState.renderCoinAccountDistribution(null);
    appState.coinMarketActivity = { status: 'loading', trades: [], coverage: null, decimals: 6 };
    appState.coinSolUsdValues = { spot: NaN, marketCap: NaN, reserve: NaN, virtualQuote: NaN, supply: NaN };
    appState.coinTradeFilter = 'all';
    appState.coinTradeSort = { key: 'date', direction: 'desc' };
    appState.coinTradeOpenFilter = null;
    appState.coinPulsePeriod = '24h';
    appState.coinChartPeriod = '24h';
    document.querySelectorAll('#coin-page [data-coin-trade-input]').forEach(input => { input.value = input.dataset.coinTradeInput === 'side' ? 'all' : ''; });
    document.querySelectorAll('[data-coin-tab]').forEach(button => button.classList.toggle('active', button.dataset.coinTab === 'trades'));
    document.querySelectorAll('[data-coin-trade-filter]').forEach(button => { const active = button.dataset.coinTradeFilter === 'all'; button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active)); });
    appState.renderCoinFlow(NaN, NaN); appState.renderCoinPulse();
    appState.renderCoinPricePath();
    const tradeMint = document.querySelector('#trade-mint'); if (tradeMint) tradeMint.value = mintAddress || '';
    void appState.refreshTradeBalances();
    appState.invalidateTradePreview();
    appState.queueTradeQuote();
    appState.setCoinTabLabels(); appState.renderCoinActivityTab();
    const known = serverCoinIdentity(mintAddress);
    appState.setCoinField('#coin-avatar', known ? known.symbol.slice(0, 1).toUpperCase() : '?'); appState.setCoinField('#coin-symbol', known?.symbol || 'TOKEN'); appState.setCoinField('#coin-artwork-symbol', known?.symbol || 'TOKEN'); appState.setCoinField('#coin-page-title', known?.name || 'Loading token…'); appState.setCoinField('#coin-address', appState.shortAddress(mintAddress));
    appState.setCoinFact('#coin-stage', 'Checking curve'); appState.setCoinFact('#coin-fee-owner', 'Checking route'); appState.setCoinFact('#coin-metadata-status', 'Reading mint');
    appState.setCoinFact('#coin-mint-authority', 'Checking…'); appState.setCoinFact('#coin-freeze-authority', 'Checking…');
    const avatar = document.querySelector('#coin-avatar'); if (avatar) { avatar.style.backgroundImage = ''; avatar.removeAttribute('title'); }
    const artwork = document.querySelector('.coin-artwork'); if (artwork) { delete artwork.dataset.bannerUrl; artwork.style.backgroundImage = ''; artwork.classList.remove('has-image'); }
    const tagline = document.querySelector('#coin-profile-tagline'); if (tagline) { tagline.textContent = ''; tagline.hidden = true; }
    window.fundedSetCoinProfileMetadata?.({});
    ['#coin-website-link', '#coin-x-link', '#coin-telegram-link', '#coin-discord-link'].forEach(selector => { const link = document.querySelector(selector); if (link) { link.hidden = true; link.removeAttribute('href'); } });
    appState.compactCoinSocials();
    appState.setCoinField('#coin-description', 'Checking coin details on Solana…');
    appState.setCoinField('#coin-market-cap-label', 'Estimated market cap'); appState.setCoinField('#coin-market-cap-source', 'Loading live market data');
    appState.setCoinField('#coin-liquidity-label', 'Price');
    const explorerLink = document.querySelector('#coin-explorer-link'); if (explorerLink) { explorerLink.href = appState.exploreExplorer(`address/${encodeURIComponent(mintAddress)}`); explorerLink.hidden = !mintAddress; }
    document.querySelectorAll('.coin-chart-panel .chart-tools button').forEach(button => { button.disabled = true; button.title = 'Historical candles are not indexed for this token.'; });
    ['#coin-market-cap','#coin-price','#coin-change','#coin-strip-market-cap','#coin-volume','#coin-liquidity','#coin-holders','#coin-trade-count','#coin-holder-count','#coin-vault-share','#coin-largest-account-share','#coin-top-ten-share','#coin-supply'].forEach(selector => appState.setCoinField(selector, 'Loading…'));
    appState.setCoinField('#coin-volume-source', 'RPC trade scan if available'); appState.setCoinField('#coin-trade-breakdown', 'Confirmed Pump events'); appState.setCoinField('#coin-accounts-source', 'Largest-account sample, not holder count'); appState.setCoinCurveProgress(null);
    appState.setCoinField('#coin-chart-heading', 'Reading trade observations…');
    const footer = document.querySelector('.chart-footer'); if (footer) footer.innerHTML = '<span>Loading price history…</span>';
    const policyBadge = document.querySelector('.coin-policy-card .data-badge'); if (policyBadge) policyBadge.textContent = 'RPC only';
    const policyTitle = document.querySelector('.coin-policy-card h2'); if (policyTitle) policyTitle.textContent = 'Reading Pump curve…';
    appState.renderCoinCreatorRoute('', { loading: true });
    const policySplit = document.querySelector('.policy-split'); if (policySplit) policySplit.innerHTML = '<span><b>—</b><small>Curve state</small></span><span><b>—</b><small>Real tokens</small></span>';
    const policyBar = document.querySelector('.policy-bar'); if (policyBar) { policyBar.style.display = 'block'; policyBar.innerHTML = '<i style="display:block;height:100%;width:100%;background:#667085"></i>'; }
    const policyLink = document.querySelector('.policy-link'); if (policyLink) policyLink.hidden = true;
    appState.setCoinField('#coin-network', `Solana`);
  }
  // app-source-end

  // app-source: 980
  async function loadCoinMarketActivity(mintAddress, loadId, decimals, graduated, initialRequest){
    let response;
    // A cold scan can outlive a single RPC request. Rejoin its cached/in-flight
    // result once after a transient failure instead of stranding both panels.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (loadId !== appState.coinLoadId) return;
      response = await (attempt===0 && initialRequest ? initialRequest : appState.apiRequest(`/api/tokens/${encodeURIComponent(mintAddress)}/market-activity`,
        { signal: AbortSignal.timeout(20000) })).catch(error => ({ available:false, data:null, status:error?.status }));
      if (loadId !== appState.coinLoadId) return;
      if (response.available || (response.status && ![408,429,500,502,503,504].includes(response.status))) break;
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve,500));
    }
    if (loadId !== appState.coinLoadId) return;
    const market = response.available && response.data?.cluster === appState.EXPLORE_CLUSTER && (!response.data.mint || response.data.mint===mintAddress) ? response.data : null;
    // Without a reserve snapshot, label only the pool activity actually observed.
    graduated ??= Number.isInteger(market?.poolTradeCount24h) && market.poolTradeCount24h > 0;
    if (['birdeye','dexscreener'].includes(market?.source)) {
      appState.coinMarketActivity = {status:'summary-only',trades:[],coverage:'indexed',decimals};
      appState.renderCoinSummary(); appState.renderCoinPricePath(); appState.renderCoinFlow(NaN,NaN); appState.renderCoinPulse();
      appState.setCoinTabLabels(); appState.renderCoinActivityTab();
      renderIndexedMarket(appState,market,mintAddress);
      return;
    }
    const hasPoolTradeCount = Number.isInteger(market?.poolTradeCount24h);
    const completePoolHistory = market?.poolHistoryCoverage === 'complete' && market?.coverage === 'complete';
    const usablePoolHistory = hasPoolTradeCount && market.poolTradeCount24h >= 0
      && (market.poolTradeCount24h > 0 || completePoolHistory)
      && ['complete', 'partial'].includes(market.coverage) && market.volume24hSol != null && Number.isFinite(Number(market.volume24hSol));
    if (graduated && !usablePoolHistory) {
      const poolScanNote = !market ? 'PumpSwap trade history is unavailable right now.'
        : !hasPoolTradeCount ? 'PumpSwap trades are missing from the available history.'
          : market.coverage === 'partial' ? 'No PumpSwap trades were found. Some history is missing.'
            : 'No confirmed PumpSwap trades were found in the last 24h.';
      appState.coinMarketActivity = { status: 'unavailable', trades: [], coverage: market?.coverage || null, decimals, graduated: true };
      appState.renderCoinPricePath(); appState.renderCoinFlow(NaN, NaN); appState.renderCoinPulse();
      appState.setCoinField('#coin-volume', 'Pool activity unavailable'); appState.setCoinField('#coin-volume-source', poolScanNote);
      appState.setCoinField('#coin-change', 'Pool change unavailable'); appState.setCoinField('#coin-trade-count', 'Unavailable');
      appState.setCoinField('#coin-trade-breakdown', hasPoolTradeCount ? 'No pool swaps observed' : 'Pool trades unavailable');
      appState.setCoinField('#coin-description', 'Trading pool confirmed. Recent trade history is unavailable.');
      appState.setCoinTabLabels(); appState.renderCoinActivityTab(); appState.renderCoinSummary();
      return;
    }
    if (!market || market.volume24hSol == null || !Number.isFinite(Number(market.volume24hSol))) {
      appState.coinMarketActivity = { status: 'unavailable', trades: [], coverage: null, decimals };
      appState.renderCoinPricePath(); appState.renderCoinFlow(NaN, NaN); appState.renderCoinPulse();
      appState.setCoinField('#coin-volume', 'Unavailable'); appState.setCoinField('#coin-volume-source', 'Trade history is unavailable right now');
      appState.setCoinField('#coin-trade-count', 'Unavailable'); appState.setCoinField('#coin-trade-breakdown', 'Trade history is unavailable right now');
      appState.setCoinTabLabels(); appState.renderCoinActivityTab();
      appState.renderCoinSummary();
      return;
    }
    const hasTradeRows = Array.isArray(market.recentTrades);
    const quote = [market.solUsdPrice, market.nativeUsdPrice, market.solPriceUsd].map(Number).find(Number.isFinite);
    if (Number.isFinite(quote) && quote > 0) {
      appState.coinSolUsdPrice = quote;
      appState.setCoinField('#coin-market-cap', appState.formatCoinUsd(appState.coinSolUsdValues.marketCap));
      appState.setCoinField('#coin-strip-market-cap', appState.formatCoinUsd(appState.coinSolUsdValues.marketCap));
      appState.setCoinField('#coin-price', appState.formatCoinSnapshotUsd(appState.coinSolUsdValues.spot));
      appState.setCoinField('#coin-liquidity', appState.formatCoinSnapshotUsd(appState.coinSolUsdValues.spot));
    }
    appState.coinMarketActivity = { status: hasTradeRows ? 'ready' : 'summary-only', trades: hasTradeRows ? market.recentTrades : [], activityWindows: market.activityWindows, coverage: market.coverage, decimals, graduated: Boolean(graduated), poolTradeCount24h: Number(market.poolTradeCount24h) || 0, tradeCount: market.tradeCount24h != null && Number.isSafeInteger(Number(market.tradeCount24h)) && Number(market.tradeCount24h) >= 0 ? Number(market.tradeCount24h) : null, volume24hSol: Number(market.volume24hSol), buyVolume24hSol: Number(market.buyVolume24hSol), sellVolume24hSol: Number(market.sellVolume24hSol) };
    appState.renderCoinSummary();
    const partial = market.coverage === 'partial';
    appState.renderCoinPricePath(); appState.renderCoinPulse();
    appState.renderCoinFlow(market.buyVolume24hSol, market.sellVolume24hSol, partial);
    appState.setCoinField('#coin-trade-count', `${partial ? '≥' : ''}${appState.coinMarketActivity.tradeCount}`);
    const hasSideCounts = Number.isInteger(market.buyCount24h) && Number.isInteger(market.sellCount24h);
    appState.setCoinField('#coin-trade-breakdown', hasSideCounts ? `${partial ? '≥' : ''}${market.buyCount24h} buys · ${partial ? '≥' : ''}${market.sellCount24h} sells` : 'Buy/sell split unavailable');
    appState.setCoinTabLabels(); appState.renderCoinActivityTab();
    const noTrades = market.coverage === 'complete' && Number(market.tradeCount24h) === 0;
    const volume = `${market.coverage === 'partial' ? '≥' : ''}${appState.formatCoinUsd(Number(market.volume24hSol))}`;
    appState.setCoinField('#coin-volume', noTrades ? 'No trades' : market.coverage === 'partial' ? `${volume} · partial` : volume);
    appState.setCoinField('#coin-volume-source', noTrades ? 'No trades in the last 24h · history checked' : partial ? `Some ${graduated ? 'launch and pool' : 'launch'} trade history is missing · totals may be higher` : `${graduated ? 'Launch and pool trades' : 'Launch trades'} · last 24h`);
    if (graduated) appState.setCoinField('#coin-description', noTrades ? 'Trading pool confirmed. No trades in the last 24 hours.' : `Trading pool confirmed. Recent trades are shown below${partial ? ', though some history may be missing' : ''}.`);
    const change = Number(market.priceChangePercent);
    const basis = market.priceChangeBasis;
    appState.setCoinField('#coin-change', noTrades ? 'No 24h trades' : market.priceChangePercent != null && Number.isFinite(change) && basis
      ? `${change >= 0 ? '+' : ''}${change.toFixed(2)}%${basis === '24h' ? ' 24h' : ''}`
      : '24h change unavailable');
    const trendNode = globalThis.document?.querySelector?.('#coin-change');
    // The basis stays available on hover instead of as visible text.
    if (trendNode) trendNode.title = !noTrades && Number.isFinite(change) && basis ? (basis === '24h' ? 'Change over the last 24 hours' : 'Change since the first trade') : '';
    if (trendNode) trendNode.dataset.trend = !noTrades && Number.isFinite(change) && basis ? (change > 0 ? 'up' : change < 0 ? 'down' : 'flat') : 'none';
  }
  // app-source-end

  return { resetCoinSurface, loadCoinMarketActivity };
}
