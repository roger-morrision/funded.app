import { APP_NET } from '../../features/shared/app-network.js';
import { routeGroup } from '../route-group.js';
import { walletHistoryRows, walletBonusCoverage } from '../../features/portfolio/wallet-history-model.js';
import { readPortfolioTokenAccounts, portfolioLookupReason } from '../../features/portfolio/holdings-read.js';
import { enrichHoldingsMetadata, enrichHoldingsMarket, enrichHoldingsFromPublic } from '../../features/portfolio/holdings-metadata.js';
import { enrichHoldingsOnchainPrice } from '../../features/portfolio/holdings-price.js';
import { fundedSpotUsd } from '../../features/funded/spot-price.js';
import { solUsdPrice } from '../../features/shared/token-identity.js';

// Dependencies and mutable application state are read live through appState.
export function createPortfolioController(appState) {
  let walletHistory = { wallet:'', status:'idle', rows:[], coverage:{} };
  let walletHistoryRequest = 0;
  let portfolioTradeHistory={wallet:'',status:'idle',trades:[],coverage:'unavailable'};
  let portfolioTradeRequest=0,portfolioTradeLoad=null;
  // app-source: 932
  function getWalletDetailAddress(){
    const match = location.pathname.match(/^\/wallet\/([^/?#]+)/i);
    return match?.[1] ? decodeURIComponent(match[1]) : '';
  }
  // app-source-end

  // app-source: 933
  function showWalletPage(open = true){
    const main = document.querySelector('.main-content');
    const page = document.querySelector('#wallet-page');
    const coin = document.querySelector('#coin-page');
    if (!main || !page) return;
    if (!open){ main.classList.remove('wallet-view'); page.hidden = true; return; }
    const address = appState.getWalletDetailAddress();
    main.classList.remove('coin-view'); main.classList.add('wallet-view');
    if (coin) coin.hidden = true;
    page.hidden = false;
    appState.renderWalletDetail();
    void appState.refreshWalletDetailHistory(address);
    if (address && address === appState.connectedWalletAddress) void appState.loadFundedBurnState();
    const explorer = document.querySelector('#wallet-explorer-link');
    if (explorer) { explorer.href = address ? appState.exploreExplorer(`address/${encodeURIComponent(address)}`) : '#'; explorer.hidden = !address; }
    const routeLabel = document.querySelector('#route-context [data-route-label]');
    const routeDescription = document.querySelector('#route-context [data-route-description]');
    if (routeLabel) routeLabel.textContent = 'Wallet';
    if (routeDescription) routeDescription.textContent = routeGroup('wallet');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  // app-source-end

  // app-source: 934
  function walletDetailLaunches(address){
    if (!address) return [];
    return appState.verifiedLaunchPolicies.filter(launch => launch.creatorWallet === address && launch.mint)
      .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
  }
  // app-source-end

  // app-source: 935
  function walletDetailTrades(address){
    if (!address) return [];
    if (portfolioTradeHistory.wallet===address) return portfolioTradeHistory.status==='ready'
      ? portfolioTradeHistory.trades.map(trade=>({...trade,
        solAmount:trade.quoteMint?NaN:Number(trade.solLamports)/1_000_000_000,
        quoteAmount:trade.quoteMint?Number(trade.quoteAmountRaw)/10**trade.quoteDecimals:null,
        quoteSymbol:trade.quoteMint?['4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU','EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'].includes(trade.quoteMint)?'USDC':`${trade.quoteMint.slice(0,4)}…`:null,
        symbol:appState.assets.find(asset=>asset.address===trade.mint)?.symbol
          || appState.verifiedLaunchPolicies.find(launch=>launch.mint===trade.mint)?.symbol || ''})) : [];
    return appState.collectRecentTrades(appState.assets, { limit: 1000, since: Math.floor(Date.now() / 1000) - 86400 }).filter(trade => trade.trader === address).slice(0, 100);
  }
  // app-source-end

  // Loads the connected wallet's trades, or (on a public wallet page) the viewed wallet's.
  function refreshPortfolioTrades(target){
    const address=target||appState.connectedWalletAddress;
    // One load serves both the portfolio and the wallet page for the same address,
    // so keep the result while either still shows it (never strand "loading").
    const wanted=()=>Boolean(address)&&(address===appState.connectedWalletAddress||address===appState.getWalletDetailAddress?.());
    if (portfolioTradeLoad?.wallet!==address) portfolioTradeLoad=null;
    if (portfolioTradeLoad&&portfolioTradeLoad.wallet===address) return portfolioTradeLoad.promise;
    const request=++portfolioTradeRequest;
    portfolioTradeHistory={wallet:address||'',status:address?'loading':'idle',trades:[],coverage:'unavailable'};
    appState.renderPortfolio();
    if (!address) return Promise.resolve();
    const promise=(async()=>{
      try {
        const response=await appState.apiRequest(`/api/wallets/${encodeURIComponent(address)}/trades`,{signal:AbortSignal.timeout(25_000)});
        if (request!==portfolioTradeRequest||!wanted()) return;
        const data=response.available?response.data:null;
        if (data?.wallet!==address||data.cluster!==appState.EXPLORE_CLUSTER
          || data.source!=='finalized-wallet-pump-trades'||!['complete','partial'].includes(data.coverage)
          || data.signatureLimit!==50||data.rowLimit!==100||!Number.isInteger(data.scannedSignatures)
          || data.scannedSignatures<0||data.scannedSignatures>50
          || !Array.isArray(data.trades)||data.trades.length>100||data.trades.some(trade=>
            trade.trader!==address||trade.finalized!==true||!['buy','sell'].includes(trade.side)
            || !appState.validateSolanaMint(trade.mint).valid||!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(trade.signature||'')
            || !Number.isSafeInteger(trade.blockTime)||trade.blockTime<Math.floor(Date.now()/1000)-86400
            || !Number.isSafeInteger(trade.slot)||trade.slot<1
            || !Number.isInteger(trade.decimals)||trade.decimals<0||trade.decimals>18
            || (trade.quoteMint ? !appState.validateSolanaMint(trade.quoteMint).valid
              || !Number.isInteger(trade.quoteDecimals)||trade.quoteDecimals<0||trade.quoteDecimals>12
              || !/^[1-9]\d*$/.test(trade.quoteAmountRaw)||trade.solLamports!==null
              : !/^[1-9]\d*$/.test(trade.solLamports))
            || !/^[1-9]\d*$/.test(trade.tokenAmountRaw)))
          throw new Error('Wallet history is unavailable or mismatched.');
        portfolioTradeHistory={...data,status:'ready'};
      } catch {
        if (request!==portfolioTradeRequest||!wanted()) return;
        portfolioTradeHistory={wallet:address,status:'unavailable',trades:[],coverage:'unavailable'};
      }
      appState.renderPortfolio();
      appState.renderWalletDetail();
    })().finally(()=>{if(portfolioTradeLoad?.promise===promise)portfolioTradeLoad=null;});
    portfolioTradeLoad={wallet:address,promise};return promise;
  }

  async function refreshWalletDetailHistory(address = appState.getWalletDetailAddress()){
    const request = ++walletHistoryRequest;
    if (!address || address !== appState.connectedWalletAddress || !appState.validateSolanaMint(address).valid) {
      walletHistory = { wallet:'', status:'idle', rows:[], coverage:{} };
      appState.renderWalletDetail();
      return;
    }
    walletHistory = { wallet:address, status:'loading', rows:[], coverage:{} };
    appState.renderWalletDetail();
    const read = path => appState.apiRequest(path, { signal:AbortSignal.timeout(18_000) })
      .catch(error => ({ available:false, data:null, status:error.status || null }));
    const [experienceResponse, reservesResponse, bonusResponse, dailyBonusResponse] = await Promise.all([
      read(`/api/rewards/experience?wallet=${encodeURIComponent(address)}`),
      read('/api/airdrops/reserves'),
      read(`/api/referral-claims?wallet=${encodeURIComponent(address)}`),
      read('/api/daily-bonus'),
    ]);
    if (request !== walletHistoryRequest || address !== appState.connectedWalletAddress
      || address !== appState.getWalletDetailAddress()) return;
    const experience = experienceResponse.available
      && experienceResponse.data?.cluster === APP_NET
      && experienceResponse.data.wallet?.address === address ? experienceResponse.data : null;
    const reserves = reservesResponse.available && reservesResponse.data?.cluster === APP_NET
      && Array.isArray(reservesResponse.data.reserves)
      ? reservesResponse.data.reserves.filter(row => row.verified === true
        && ['drop-active','drop-closed'].includes(row.status) && appState.validateSolanaMint(row.mint).valid)
      : null;
    const selected = reserves?.slice(0, 8) || [];
    const proofs = [];
    for (let offset = 0; offset < selected.length; offset += 3) {
      const batch = await Promise.all(selected.slice(offset, offset + 3).map(async reserve => {
        const response = await read(`/api/airdrops/allocation?mint=${encodeURIComponent(reserve.mint)}&wallet=${encodeURIComponent(address)}`);
        return { reserve, proof:response.available ? response.data : null };
      }));
      proofs.push(...batch);
      if (request !== walletHistoryRequest || address !== appState.connectedWalletAddress
        || address !== appState.getWalletDetailAddress()) return;
    }
    if (request !== walletHistoryRequest || address !== appState.connectedWalletAddress
      || address !== appState.getWalletDetailAddress()) return;
    const airdrops = proofs.filter(row => row.proof?.status === 'claimed').map(({reserve,proof}) => ({
      mint:reserve.mint, symbol:appState.verifiedLaunchPolicies.find(row => row.mint === reserve.mint)?.symbol || '',
      reservedTokens:reserve.reservedTokens, totalBaseUnits:reserve.totalBaseUnits, proof,
    }));
    const dailyBonus = dailyBonusResponse.available && dailyBonusResponse.data?.cluster === APP_NET
      && Array.isArray(dailyBonusResponse.data.snapshots) ? dailyBonusResponse.data : null;
    const coverage = {
      claim:experience ? 'ready' : 'unavailable',
      reward:experience ? 'ready' : 'unavailable',
      airdrop:reserves === null || reserves.length > selected.length || proofs.some(row => !row.proof) ? 'unavailable' : 'ready',
      referralBonus:bonusResponse.available && bonusResponse.data?.wallet === address && Array.isArray(bonusResponse.data.claims)
        ? bonusResponse.data.status === 'v3-referral-payout-pending' ? 'pending' : 'ready'
        : bonusResponse.status === 401 || bonusResponse.status === 403 ? 'sign-in-required' : 'unavailable',
      dailyBonus:!dailyBonus ? 'unavailable' : ['blocked','unavailable'].includes(dailyBonus.worker?.status)
        || dailyBonus.snapshots.some(row => row.status !== 'snapshotted') ? 'partial' : 'ready',
    };
    coverage.bonus = walletBonusCoverage(coverage).state;
    walletHistory = { wallet:address, status:'ready', coverage,
      rows:walletHistoryRows({ wallet:address, experience, airdrops,
        bonusClaims:coverage.referralBonus === 'ready' ? bonusResponse.data.claims : [], dailyBonus }) };
    appState.renderWalletDetail();
  }

  // app-source: 936
  async function refreshPortfolioHoldings(){
    void refreshPortfolioTrades();
    const address = appState.connectedWalletAddress;
    const request = ++appState.portfolioRequest;
    appState.portfolioHoldings = { wallet: address || '', status: address ? 'loading' : 'idle', accounts: [], coverage: '' };
    appState.renderPortfolio();
    if (!address) return;
    try {
      const { PublicKey, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } = await appState.getSolana();
      const rpc = await appState.getExploreConnection({purpose:'portfolio'});
      const owner = new PublicKey(address);
      const results = await readPortfolioTokenAccounts(rpc,owner,[TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID],()=>request===appState.portfolioRequest&&address===appState.connectedWalletAddress);
      if (request !== appState.portfolioRequest || address !== appState.connectedWalletAddress) return;
      const success = results.filter(result => result.status === 'fulfilled');
      appState.portfolioHoldings = {
        wallet: address,
        status: success.length ? 'ready' : 'unavailable',
        accounts: appState.aggregateTokenAccounts(success.flatMap(result => result.value?.value || [])),
        coverage: success.length === 2 ? 'SPL Token and Token-2022' : success.length ? 'Partial token-program coverage' : 'RPC unavailable',
        reason: portfolioLookupReason(results.find(result=>result.status==='rejected')?.reason),
      };
    } catch(error) {
      if (request !== appState.portfolioRequest || address !== appState.connectedWalletAddress) return;
      appState.portfolioHoldings = { wallet: address, status: 'unavailable', accounts: [], coverage: 'RPC unavailable',reason:portfolioLookupReason(error) };
    }
    appState.renderPortfolio();
    globalThis.document?.dispatchEvent?.(new Event('funded:portfolio-holdings'));
    if(appState.portfolioHoldings.status==='ready')void enrichHoldingsMarket({
      holdings:appState.portfolioHoldings.accounts,cluster:appState.EXPLORE_CLUSTER,
      apiRequest:path=>appState.apiRequest(path),
      isCurrent:()=>request===appState.portfolioRequest&&address===appState.connectedWalletAddress,
      onUpdate:()=>appState.renderPortfolio(),
    });
    if(appState.portfolioHoldings.status==='ready')void enrichHoldingsFromPublic({
      holdings:appState.portfolioHoldings.accounts,cluster:appState.EXPLORE_CLUSTER,owner:address,
      apiRequest:path=>appState.apiRequest(path),
      isCurrent:()=>request===appState.portfolioRequest&&address===appState.connectedWalletAddress,
      onUpdate:()=>appState.renderPortfolio(),
    });
    if(appState.portfolioHoldings.status==='ready'){
      const isCurrent=()=>request===appState.portfolioRequest&&address===appState.connectedWalletAddress;
      const assetByMint=new Map((appState.assets||[]).map(asset=>[asset.address,asset]));
      const fundedHeld=appState.portfolioHoldings.accounts.some(row=>row.mint===appState.PROTOCOL_FUNDED_MINT);
      if(fundedHeld&&appState.fundedBuyRoute?.status!=='ready')void Promise.resolve(appState.refreshFundedBuyRoute?.()).then(()=>{if(isCurrent())appState.renderPortfolio();}).catch(()=>{});
      void enrichHoldingsOnchainPrice({
        holdings:appState.portfolioHoldings.accounts,
        needsPrice:row=>row.mint!==appState.PROTOCOL_FUNDED_MINT&&assetPriceSol(assetByMint.get(row.mint))==null,
        getSolana:()=>appState.getSolana(),getConnection:()=>appState.getExploreConnection({purpose:'portfolio'}),
        readCurveMetrics:appState.readCurveMetrics,readPumpSwapMetrics:appState.readPumpSwapMetrics,
        isCurrent,onUpdate:()=>appState.renderPortfolio(),
      });
    }
    if(appState.portfolioHoldings.status==='ready')await enrichHoldingsMetadata({
      holdings:appState.portfolioHoldings.accounts,cluster:appState.EXPLORE_CLUSTER,
      apiRequest:path=>appState.apiRequest(path),
      isCurrent:()=>request===appState.portfolioRequest&&address===appState.connectedWalletAddress,
      onUpdate:()=>appState.renderPortfolio(),
    });
  }
  // app-source-end

  // app-source: 937
  // SOL/USD comes from the coin quote when a coin page loaded it, else the shared quote.
  function portfolioSolUsd(){
    const quote = Number(appState.coinSolUsdPrice);
    return Number.isFinite(quote) && quote > 0 ? quote : solUsdPrice();
  }
  function assetPriceSol(asset){
    const priceSol = asset?.migrated ? Number(asset.poolPriceSol) : Number(asset?.curvePriceSol);
    return Number.isFinite(priceSol) && priceSol > 0 ? priceSol : null;
  }
  // Spot value: $RICH from its verified pool, Explore curve/pool prices, then the holding's own on-chain read.
  function portfolioUnitPriceUsd(asset, holding){
    const solUsd = portfolioSolUsd();
    const mint = holding?.mint ?? asset?.address;
    if (mint && mint === appState.PROTOCOL_FUNDED_MINT) {
      const usd = fundedSpotUsd({ mint, route: appState.fundedBuyRoute, asset, solUsd });
      if (Number.isFinite(usd) && usd > 0) return usd;
    }
    const priceSol = assetPriceSol(asset) ?? (Number(holding?.priceSol) > 0 ? Number(holding.priceSol) : null);
    return priceSol != null && Number.isFinite(solUsd) && solUsd > 0 ? priceSol * solUsd : null;
  }
  // app-source-end

  // app-source: 938
  // Token symbols, logos and the SOL price load asynchronously; re-render the open portfolio when they arrive.
  let identityRender = null;
  // Share buttons in the trades table reuse the verified trade share card.
  document.addEventListener('click', event => {
    const row = event.target.closest?.('[data-share-trade]');
    const share = document.querySelector('#trade-share');
    if (!row || !share || !appState.connectedWalletAddress) return;
    Object.assign(share.dataset, { signature: row.dataset.signature, mint: row.dataset.mint, side: row.dataset.side, symbol: row.dataset.symbol,
      wallet: appState.connectedWalletAddress, pnlSol: row.dataset.pnlSol || '', pnlPercent: row.dataset.pnlPercent || '' });
    share.disabled = false; share.click();
  });
  globalThis.addEventListener?.('funded:token-identities', () => {
    if (identityRender || !document.querySelector('#portfolio-holding-rows')?.isConnected) return;
    identityRender = setTimeout(() => { identityRender = null; renderPortfolio(); if (getWalletDetailAddress()) renderWalletDetail(); }, 150);
  });
  function renderPortfolio(){
    return appState.renderPortfolioView({ connectedWalletAddress: appState.connectedWalletAddress, portfolioHoldings: appState.portfolioHoldings, portfolioTradeHistory, PROTOCOL_FUNDED_MINT: appState.PROTOCOL_FUNDED_MINT, assets: appState.assets, exploreScannedCount: appState.exploreScannedCount }, { verifiedLaunchPolicyForMint: appState.verifiedLaunchPolicyForMint, portfolioUnitPriceUsd: appState.portfolioUnitPriceUsd, walletDetailTrades: appState.walletDetailTrades, formatOnchainAge: appState.formatOnchainAge, exploreExplorer: appState.exploreExplorer });
  }
  // app-source-end

  // app-source: 939
  function activatePortfolioTab(name, focus = false){
    if (name==='trades') void refreshPortfolioTrades();
    const tabs = document.querySelectorAll('[data-portfolio-tab]');
    for (const button of tabs) {
      const active = button.dataset.portfolioTab === name;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      const panel = document.querySelector(`#portfolio-${button.dataset.portfolioTab}-panel`);
      if (panel) panel.hidden = !active;
      if (active && focus) button.focus();
    }
  }
  // app-source-end

  // app-source: 943
  function walletDetailBurned(launches){
    const values = launches.map(launch => launch.creatorLaunchBurn).filter(burn => burn?.status === 'verified' && burn.receipt);
    return values.reduce((sum, burn) => sum + Number(burn.receipt.amountTokens ?? burn.amountTokens ?? 0), 0);
  }
  // app-source-end

  // app-source: 944
  function walletDetailEmpty(title, detail){
    return `<div class="wallet-detail-empty"><strong>${appState.escapeHtml(title)}</strong><span>${appState.escapeHtml(detail)}</span></div>`;
  }
  // app-source-end

  // app-source: 945
  function loadWalletRowLogos(content, launches){
    for (const row of content.querySelectorAll('.wallet-activity-row[data-token-mint]')) {
      const mint = row.dataset.tokenMint;
      appState.loadPortfolioLogo(row, appState.verifiedLaunchPolicyForMint(mint) || launches.find(launch => launch.mint === mint) || { mint });
    }
  }
  // app-source-end

  // app-source: 946
  function walletLaunchTimestamp(launch){
    const age = appState.tokenAge(launch.createdTimestamp ?? launch.createdAt);
    return age.timestamp ? Date.parse(age.timestamp) : 0;
  }
  // app-source-end

  // app-source: 947
  // Public holdings for a viewed wallet that is not the connected one.
  let publicHoldings = null, publicHoldingsLoading = '';
  function loadPublicHoldings(address){
    if (!address || publicHoldingsLoading === address || (publicHoldings?.wallet === address && Date.now() - publicHoldings.at < 60_000)) return;
    publicHoldingsLoading = address;
    if (publicHoldings?.wallet !== address) publicHoldings = { wallet:address, status:'loading', accounts:[], solLamports:null, at:0 };
    appState.apiRequest(`/api/wallets/${encodeURIComponent(address)}/holdings`, { signal:AbortSignal.timeout(20_000) })
      .then(result => { publicHoldings = result?.available && result.data?.wallet === address
        ? { wallet:address, status:'ready', accounts:(result.data.accounts || []).map(row => ({ ...row, metadata:{ name:row.market?.name || null, symbol:row.market?.symbol || null, image:row.market?.logoUri || null } })), solLamports:result.data.solLamports ?? null, at:Date.now() }
        : { wallet:address, status:'unavailable', accounts:[], solLamports:null, at:Date.now() }; })
      .catch(() => { publicHoldings = { wallet:address, status:'unavailable', accounts:[], solLamports:null, at:Date.now() }; })
      .finally(() => { publicHoldingsLoading = ''; if (appState.getWalletDetailAddress() === address) renderWalletDetail(); });
  }
  function renderWalletDetail(){
      const viewed=appState.getWalletDetailAddress();
      if (viewed) loadPublicHoldings(viewed);
      if (viewed&&portfolioTradeHistory.wallet!==viewed&&portfolioTradeLoad?.wallet!==viewed) void refreshPortfolioTrades(viewed);
      return appState.renderWalletDetailView({ publicHoldings: publicHoldings?.wallet === viewed ? publicHoldings : null, connectedWalletAddress: appState.connectedWalletAddress, portfolioHoldings: appState.portfolioHoldings, portfolioTradeHistory, verifiedLaunchPoliciesStatus: appState.verifiedLaunchPoliciesStatus, exploreScannedCount: appState.exploreScannedCount, assets: appState.assets, exploreProviderStatus: appState.exploreProviderStatus, exploreFeedAvailable: appState.exploreFeedAvailable, walletBalanceLamports: appState.walletBalanceLamports, coinSolUsdPrice: appState.coinSolUsdPrice, walletDetailTab: appState.walletDetailTab, walletDetailFilter: appState.walletDetailFilter, walletHistory, fundedBurnState: appState.fundedBurnState, PROTOCOL_FUNDED_MINT: appState.PROTOCOL_FUNDED_MINT }, { getWalletDetailAddress: appState.getWalletDetailAddress, walletDetailLaunches: appState.walletDetailLaunches, walletDetailTrades: appState.walletDetailTrades, walletDetailBurned: appState.walletDetailBurned, walletLaunchTimestamp: appState.walletLaunchTimestamp, validateSolanaMint: appState.validateSolanaMint, getFollowedWallets: appState.getFollowedWallets, formatSol: appState.formatSol, formatOnchainAge: appState.formatOnchainAge, walletDetailEmpty: appState.walletDetailEmpty, loadWalletRowLogos: appState.loadWalletRowLogos, exploreExplorer: appState.exploreExplorer, verifiedLaunchPolicyForMint: appState.verifiedLaunchPolicyForMint });
    }
  // app-source-end

  return { getWalletDetailAddress, showWalletPage, walletDetailLaunches, walletDetailTrades, refreshWalletDetailHistory, refreshPortfolioHoldings, refreshPortfolioTrades, portfolioUnitPriceUsd, renderPortfolio, activatePortfolioTab, walletDetailBurned, walletDetailEmpty, loadWalletRowLogos, walletLaunchTimestamp, renderWalletDetail };
}
