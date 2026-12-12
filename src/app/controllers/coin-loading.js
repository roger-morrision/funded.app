import { linkWalletText } from '../../features/shared/wallet-links.js';
import { renderEarlyMarketPrice } from '../../features/coin/early-market-price.js';
import {renderIndexedMarket} from '../../features/coin/indexed-market.js';
import {loadIndexedCoin} from '../../features/coin/indexed-coin.js';
import { verifiedTokenBannerUri } from '../../features/coin/token-banner.js';
import { coinUnavailableMessage } from '../../features/coin/unavailable-message.js';
import { renderCoinBurnDashboard } from '../../features/coin/burn-dashboard.js';
import { rememberCoinJourney } from '../../features/experience/coin-journey-state.js';
import { serverCoinIdentity } from '../../features/coin/server-identity.js';
import {readSharedCoinSnapshot} from '../../features/coin/shared-snapshot.js';

export function linkedSharedRouterFeeCollections(ledgerData, curveCreator) {
  const router = ledgerData?.sharedRouter;
  const linked = Boolean(curveCreator && router?.address && curveCreator === router.address);
  return { linked, collections: linked && Array.isArray(router.collections) ? router.collections : [] };
}

export function verifiedV3FeeLedger(response, mint, cluster) {
  const ledger=response?.available ? response.data : null;
  return ledger?.mint===mint && ledger.cluster===cluster
    && ledger.overview?.available===true && ledger.overview.scope==='per-mint-v3'
    ? ledger : null;
}

// Dependencies and mutable application state are read live through appState.
export function createCoinLoadingController(appState) {
  let directSnapshot=null;
  globalThis.addEventListener?.('funded:live-update',event=>{
    const mint=appState.getCoinMintAddress?.(),loadId=appState.coinLoadId;
    if(!mint||directSnapshot?.mint!==mint||directSnapshot.loadId!==loadId||event.detail?.path!==`/api/tokens/${mint}/onchain`||appState.coinTradeEstimate?.mint!==mint)return;
    void appState.apiRequest(event.detail.path).then(response=>{
      const snapshot=response?.available?response.data:null;
      if(loadId===appState.coinLoadId&&snapshot?.mint===mint&&snapshot.cluster===appState.EXPLORE_CLUSTER
        &&snapshot.freshness?.commitment==='finalized'&&snapshot.mintInfo?.value?.data?.parsed?.info)renderEarlyMarketPrice(appState,snapshot);
    }).catch(()=>{});
  });
  // app-source: 981
  async function loadCoinOnChain(mintAddress){
    const isRich=mintAddress===appState.PROTOCOL_FUNDED_MINT&&appState.APP_CLUSTER===appState.EXPLORE_CLUSTER;
    const loadId = ++appState.coinLoadId;
    directSnapshot=null;
    rememberCoinJourney({mint:mintAddress,status:'loading'});
    renderCoinBurnDashboard({mint:mintAddress,status:mintAddress?'loading':'unavailable',cluster:appState.EXPLORE_CLUSTER});
    globalThis.window?.dispatchEvent?.(new Event('funded:coin-facts-loading'));
    const distribution=document.querySelector('#coin-fee-distribution-content');
    if(distribution) distribution.textContent='Checking this token’s saved fee distribution…';
    if (!mintAddress){ appState.renderOnChainUnavailable('Choose a token from Explore to see its details.'); return; }
    // Off Devnet, a token with no verified richpad launch has no fee ledger; skip the request (it would 404).
    // On a direct page load the policies may still be loading, so wait for them first.
    const feeLedgerPromise=(async()=>{
      if(appState.EXPLORE_CLUSTER!=='devnet'){
        if(appState.verifiedLaunchPoliciesStatus!=='ready')await appState.loadVerifiedLaunchPolicies?.().catch(()=>{});
        if(appState.verifiedLaunchPoliciesStatus==='ready'&&!appState.verifiedLaunchPolicyForMint?.(mintAddress))return { available:false, data:null };
      }
      return appState.apiRequest(`/api/tokens/${encodeURIComponent(mintAddress)}/fee-activity`,{ signal:AbortSignal.timeout(20000) });
    })().catch(() => ({ available:false, data:null }));
    let loadedFeeLedger = null;
    void feeLedgerPromise.then(response => {
      if (loadId !== appState.coinLoadId) return;
      const ledger=verifiedV3FeeLedger(response,mintAddress,appState.EXPLORE_CLUSTER);
      if (!ledger) return;
      loadedFeeLedger = ledger;
      appState.coinSummaryLedgerMint=mintAddress;
      appState.renderCoinFeeDashboard(ledger.overview);
      if (appState.coinTradeEstimate?.mint === mintAddress && appState.coinActivity?.status === 'ready') {
        const shared = linkedSharedRouterFeeCollections(ledger, appState.coinTradeEstimate.curve?.creator);
        appState.coinActivity = {...appState.coinActivity, ledgerAvailable:true,
          ledgerSource:ledger.source === 'funded.app-postgresql' ? 'app database' : 'file ledger',
          collections:Array.isArray(ledger.collections) ? ledger.collections : [],
          claims:Array.isArray(ledger.claims) ? ledger.claims : [], sharedRouterCollections:shared.collections};
        appState.setCoinTabLabels(); appState.renderCoinActivityTab();
      }
    });
    void appState.loadCoinChat(mintAddress, loadId);
    const known = serverCoinIdentity(mintAddress);
    // Mark external (non-Richpad) tokens before any chain read so app-only tabs stay hidden even if RPC fails.
    // On a direct visit the launch policies may not be loaded yet; the server-rendered identity
    // (given only for registry-verified launches) keeps a Richpad coin's trade panel visible meanwhile.
    const earlyLaunch = appState.verifiedRegistryLaunch([appState.verifiedLaunchPolicyForMint(mintAddress)], mintAddress, appState.EXPLORE_CLUSTER);
    document.body.classList.toggle('coin-external', !earlyLaunch?.onchainVerified && !known);
    appState.setCoinField('#coin-page-title', known?.name || 'Loading token…'); appState.setCoinField('#coin-symbol', known?.symbol || 'TOKEN'); appState.setCoinField('#coin-address', appState.shortAddress(mintAddress));
    appState.setCoinField('#coin-description', 'Checking coin details on Solana…');
    // Registry-verified server identity can show its stored artwork immediately;
    // market and trading fields still wait for their independent chain checks.
    if (known && appState.EXPLORE_CLUSTER === 'devnet') {
      const avatar = document.querySelector('#coin-avatar');
      if (avatar) { avatar.style.backgroundImage = `url("/devnet-images/${encodeURIComponent(mintAddress)}")`; avatar.style.backgroundSize = 'contain'; avatar.style.backgroundRepeat = 'no-repeat'; avatar.style.backgroundPosition = 'center'; }
    }
    const marketRequest=appState.apiRequest(`/api/tokens/${encodeURIComponent(mintAddress)}/market-activity`,{signal:AbortSignal.timeout(32000)}).catch(error=>({available:false,data:null,status:error?.status}));
    if (appState.EXPLORE_CLUSTER === 'mainnet-beta' && !earlyLaunch?.onchainVerified && !(mintAddress === appState.PROTOCOL_FUNDED_MINT && appState.PROTOCOL_FUNDED_SWAP_POOL))
      return loadIndexedCoin(appState, mintAddress, loadId, marketRequest);
    try {
      const { PublicKey, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } = await appState.getSolana();
      const detailConnection = await appState.getExploreConnection();
      const mint = new PublicKey(mintAddress);
      const metadataProgram = new PublicKey(appState.TOKEN_METADATA_PROGRAM_ID);
      const [metadataPda] = PublicKey.findProgramAddressSync([appState.Buffer.from('metadata'), metadataProgram.toBuffer(), mint.toBuffer()], metadataProgram);
      const rpcRequest = async (promise,label) => {let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(`${label} timed out`)),12000);})]);}finally{clearTimeout(timer);}};
      const snapshotPromise=rpcRequest(readSharedCoinSnapshot({mint:mintAddress,cluster:appState.EXPLORE_CLUSTER,PublicKey,
        apiRequest:path=>appState.apiRequest(path,{signal:AbortSignal.timeout(8000)}),
        readDirect:()=>import('../../../coin-display-snapshot.js').then(({readCoinDisplaySnapshot})=>readCoinDisplaySnapshot({connection:detailConnection,mint,
          ...(isRich?{poolAddress:appState.PROTOCOL_FUNDED_SWAP_POOL,cluster:appState.APP_CLUSTER}:{})}))}), 'Market snapshot RPC request')
        .then(snapshot=>{if(loadId===appState.coinLoadId) renderEarlyMarketPrice(appState,snapshot);return snapshot;});
      const [snapshotResult, metadataResult, largestResult, launchesResult] = await Promise.allSettled([
        snapshotPromise,
        rpcRequest(detailConnection.getAccountInfo(metadataPda, 'confirmed'), 'Metadata RPC request'),
        rpcRequest(appState.fetchTokenAccountSample(mintAddress, detailConnection, PublicKey), 'Token-account RPC request'),
        appState.apiRequest('/api/launches', { signal: AbortSignal.timeout(12000) }),
      ]);
      if (loadId !== appState.coinLoadId) return;
      if (snapshotResult.status === 'rejected') throw snapshotResult.reason;
      const {mintInfo,curve,pool:graduatedPool}=snapshotResult.value;
      const metadataInfo = metadataResult.status === 'fulfilled' ? metadataResult.value : null;
      const largestAccounts = largestResult.status === 'fulfilled' ? largestResult.value.accounts : [];
      const parsedMint = mintInfo.value.data.parsed.info;
      renderCoinBurnDashboard({mint:mintAddress,parsedMint,curve,tokenProgram:mintInfo.value.owner?.toBase58?.(),cluster:appState.EXPLORE_CLUSTER,checkedAt:Date.now()});
      const decimals = Number(parsedMint.decimals);
      const supply = Number(parsedMint.supply) / (10 ** decimals);
      const metadata = appState.parseOnChainMetadata(metadataInfo?.data);
      const fetchedLaunch = launchesResult.status === 'fulfilled' && launchesResult.value.available
        ? appState.verifiedRegistryLaunch(launchesResult.value.data, mintAddress, appState.EXPLORE_CLUSTER)
        : null;
      const registeredLaunch = fetchedLaunch || appState.verifiedRegistryLaunch(
        [appState.verifiedLaunchPolicyForMint(mintAddress)], mintAddress, appState.EXPLORE_CLUSTER);
      appState.coinSummaryLaunch = registeredLaunch;
      // External (non-Richpad) tokens have no app fee, reward or allocation records.
      const externalToken = !registeredLaunch?.onchainVerified;
      document.body.classList.toggle('coin-external', externalToken);
      if (externalToken && document.querySelector('.coin-tabs [data-coin-tab].active:is([data-coin-tab="rewards"],[data-coin-tab="payments"],[data-coin-tab="claims"])'))
        document.querySelector('.coin-tabs [data-coin-tab="trades"]')?.click();
      globalThis.window?.dispatchEvent?.(new CustomEvent('funded:coin-facts', {detail:{mint:mintAddress, parsedMint, launch:registeredLaunch, checkedAt:Date.now()}}));
      const promotedBanner = verifiedTokenBannerUri(registeredLaunch, mintAddress);
      const artwork = document.querySelector('.coin-artwork');
      if (artwork) artwork.dataset.bannerUrl = promotedBanner;
      appState.renderCoinRewardsPolicy(registeredLaunch, mintAddress);
      const symbol = metadata.symbol || registeredLaunch?.symbol || (isRich?'RICH':`${mintAddress.slice(0, 4)}…`);
      const name = metadata.name || registeredLaunch?.name || (isRich?'RICH':'Unnamed on-chain token');
      const quoteMint = curve?.quoteMint && !['So11111111111111111111111111111111111111112', '11111111111111111111111111111111'].includes(curve.quoteMint)
        ? curve.quoteMint : null;
      const quoteSymbol = quoteMint && ['4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'].includes(quoteMint)
        ? 'USDC' : quoteMint ? `${quoteMint.slice(0, 4)}…` : 'SOL';
      const priorQuote = appState.coinTradeEstimate?.mint === mintAddress ? appState.coinTradeEstimate.quoteMint : null;
      appState.coinTradeEstimate = { mint: mintAddress, symbol, curve, graduatedPool, decimals, quoteMint, quoteSymbol };
      directSnapshot={mint:mintAddress,loadId};
      if (quoteMint && priorQuote !== quoteMint) {
        const input = document.querySelector('#trade-amount');
        if (input) input.value = '';
        appState.invalidateTradePreview();
        appState.setTradeStatus(`This coin trades against ${quoteSymbol}. Enter a ${quoteSymbol} buy amount or a coin sell amount.`);
      }
      appState.updateTradeAmountLabel();
      void appState.refreshTradeBalances();
      appState.renderTradeAmountEstimate();
      const spotPriceSol = quoteMint ? NaN : graduatedPool?.spotPriceSol ?? (curve?.complete === false && curve.virtualTokenReserves > 0 ? curve.virtualQuoteReservesSol / curve.virtualTokenReserves : NaN);
      const marketCapSol = spotPriceSol * supply;
      const accountAvailable = largestResult.status === 'fulfilled';
      const rawSupply = Number(parsedMint.supply);
      const tokenProgram = mintInfo.value.owner;
      const verifiedTokenProgram = tokenProgram?.equals?.(TOKEN_PROGRAM_ID) || tokenProgram?.equals?.(TOKEN_2022_PROGRAM_ID);
      const { bondingCurvePda } = await import('@pump-fun/pump-sdk');
      if (loadId !== appState.coinLoadId) return;
      const curveVaultAddress = graduatedPool?.poolBaseTokenAccount || (curve && verifiedTokenProgram
        ? getAssociatedTokenAddressSync(mint, bondingCurvePda(mint), true, tokenProgram).toBase58() : null);
      const accounts = largestAccounts.filter(item => Number(item.amount) > 0).map(item => {
        const balance = Number(item.uiAmountString == null || item.uiAmountString === '' ? Number(item.amount) / (10 ** decimals) : item.uiAmountString);
        return { address: String(item.address), wallet: item.wallet || null, balance, amount: appState.formatOnChainNumber(balance, 4), share: rawSupply > 0 ? Number(item.amount) / rawSupply * 100 : null };
      });
      const tokenAccounts = accounts.length;
      const distribution = accountAvailable ? appState.summarizeTokenAccounts(accounts, curveVaultAddress) : null;
      const fullHolderDistribution = accountAvailable
        ? appState.summarizeFullHolderDistribution(largestAccounts, curveVaultAddress, parsedMint.supply) : null;
      const realQuote = quoteMint ? NaN : graduatedPool?.quoteReservesSol ?? curve?.realQuoteReservesSol;
      const feeLedger=loadedFeeLedger;
      const ledgerAvailable=Boolean(feeLedger);
      const sharedRouter = linkedSharedRouterFeeCollections(feeLedger, curve?.creator);
      const linkedRouter = sharedRouter.linked;
      appState.coinActivity = { status: 'ready', symbol, accounts, accountAvailable, holderDistribution: fullHolderDistribution, holderCount: fullHolderDistribution?.walletCount ?? 0, holderCountPartial: false, tokenDecimals: decimals, vaultAddress: curveVaultAddress || null, vaultLabel: graduatedPool ? 'PumpSwap pool vault' : 'Pump curve vault', ledgerAvailable, ledgerSource: feeLedger?.source === 'funded.app-postgresql' ? 'app database' : 'file ledger', collections: Array.isArray(feeLedger?.collections) ? feeLedger.collections : [], claims: Array.isArray(feeLedger?.claims) ? feeLedger.claims : [], sharedRouterCollections: sharedRouter.collections };
      appState.coinSummaryLedgerMint = feeLedger ? mintAddress : null;
      appState.renderCoinFeeDashboard(feeLedger?.overview || { available:false });
      appState.renderCoinAccountDistribution(fullHolderDistribution, decimals, symbol, graduatedPool ? 'PumpSwap pool vault' : 'Curve vault');
      appState.setCoinTabLabels(); appState.renderCoinActivityTab();
      appState.setCoinField('#coin-avatar', symbol.slice(0, 1).toUpperCase()); appState.setCoinField('#coin-symbol', symbol); appState.setCoinField('#coin-artwork-symbol', symbol); appState.setCoinField('#coin-page-title', name);
      if (registeredLaunch?.onchainVerified && appState.EXPLORE_CLUSTER === 'devnet') {
        const avatar = document.querySelector('#coin-avatar');
        if (avatar) {
          avatar.textContent = '';
          avatar.style.backgroundImage = `url("/devnet-images/${encodeURIComponent(mintAddress)}")`;
          avatar.style.backgroundSize = 'contain'; avatar.style.backgroundRepeat = 'no-repeat';
          avatar.style.backgroundPosition = 'center';
          avatar.title = appState.isDevnetImageUri(registeredLaunch.imageUri, mintAddress) ? '' : 'Generated token avatar; project artwork was not uploaded';
        }
      }
      appState.setCoinField('#coin-address', appState.shortAddress(mintAddress)); appState.setCoinField('#coin-full-address', mintAddress);
      appState.setCoinField('#coin-description', graduatedPool ? 'Trading pool confirmed.' : 'Coin details confirmed on Solana.');
      appState.setCoinFact('#coin-stage', graduatedPool ? 'Migrated · PumpSwap' : curve ? curve.complete ? 'Curve complete · pool unavailable' : 'On Pump curve' : 'Unverified', curve || graduatedPool ? 'clear' : 'unknown');
      const journey = rememberCoinJourney({mint:mintAddress,status:'verified',
        stage:graduatedPool ? 'Migrated' : curve?.complete === false ? 'On curve' : curve?.complete === true ? 'Curve complete · pool unavailable' : 'Stage unverified', checkedAt:Date.now(),
        market:{address:mintAddress, verifiedAt:new Date().toISOString(), complete:curve ? Boolean(curve.complete) : null, migrated:Boolean(graduatedPool), curveCapSol:graduatedPool ? null : marketCapSol, poolMarketCapSol:graduatedPool ? marketCapSol : null, source:'Solana RPC'}});
      globalThis.window?.dispatchEvent?.(new CustomEvent('funded:coin-market-facts', {detail:journey}));
      appState.setCoinFact('#coin-fee-owner', linkedRouter ? 'App router address matched' : curve?.creator ? appState.shortAddress(curve.creator) : 'Unavailable', linkedRouter ? 'clear' : 'unknown');
      linkWalletText(document.querySelector('#coin-fee-owner'), curve?.creator);
      appState.setCoinFact('#coin-metadata-status', metadataInfo?.data && (metadata.name || metadata.symbol) ? 'On-chain name / symbol' : registeredLaunch ? 'Pump create event verified' : 'No verified name', metadataInfo?.data && (metadata.name || metadata.symbol) || registeredLaunch ? 'clear' : 'unknown');
      if(isRich&&!metadata.name&&!metadata.symbol&&!registeredLaunch)appState.setCoinFact('#coin-metadata-status','Configured platform token','clear');
      appState.coinSolUsdValues = { spot: spotPriceSol, marketCap: marketCapSol, reserve: realQuote, virtualQuote: quoteMint ? NaN : curve?.virtualQuoteReservesSol ?? NaN, supply };
      appState.renderCoinSummary();
      appState.setCoinField('#coin-market-cap', appState.formatCoinUsd(marketCapSol)); appState.setCoinField('#coin-change', '24h —');
      appState.setCoinField('#coin-strip-market-cap', appState.formatCoinUsd(marketCapSol));
      appState.setCoinField('#coin-price', appState.formatCoinSnapshotUsd(appState.coinSolUsdValues.spot));
      appState.setCoinField('#coin-volume', curve && appState.EXPLORE_CLUSTER === 'devnet' ? 'Reading trades…' : '$—'); appState.setCoinField('#coin-liquidity', appState.formatCoinSnapshotUsd(spotPriceSol));
      appState.setCoinField('#coin-market-cap-label', graduatedPool ? 'Estimated PumpSwap market cap' : 'Estimated curve market cap');
      appState.setCoinField('#coin-market-cap-source', quoteMint ? 'Paired-token USD price evidence unavailable' : graduatedPool ? 'PumpSwap vault ratio · indicative RPC snapshot' : 'Confirmed Pump curve RPC snapshot');
      appState.setCoinField('#coin-liquidity-label', 'Price');
      appState.setCoinField('#coin-holders', fullHolderDistribution ? `${appState.formatOnChainNumber(fullHolderDistribution.holderShare, 2)}%` : 'Unavailable');
      appState.setCoinField('#coin-holder-count', fullHolderDistribution ? `${fullHolderDistribution.walletCount}` : 'Unavailable');
      appState.setCoinField('#coin-accounts-source', fullHolderDistribution ? `${fullHolderDistribution.accountCount} non-zero token accounts · full minted supply reconciled` : distribution ? `${distribution.otherCount} non-vault token accounts in top ${tokenAccounts} · partial sample` : `${graduatedPool ? 'Pool' : 'Curve'} vault not identified in largest-account sample`);
      appState.setCoinField('#coin-vault-share', distribution ? `${appState.formatOnChainNumber(distribution.vaultShare, 2)}% of supply` : curveVaultAddress && accountAvailable ? 'Outside top sample' : 'Unavailable');
      appState.setCoinField('#coin-largest-account-share', distribution ? distribution.otherCount ? `${appState.formatOnChainNumber(distribution.largestOtherShare, 2)}% of supply` : 'None in sample' : 'Unavailable');
      appState.setCoinField('#coin-top-ten-share', distribution ? distribution.otherCount ? `${appState.formatOnChainNumber(distribution.topTenOtherShare, 2)}% of supply` : 'None in sample' : 'Unavailable');
      appState.setCoinAuthority('#coin-mint-authority', parsedMint.mintAuthority); appState.setCoinAuthority('#coin-freeze-authority', parsedMint.freezeAuthority);
      appState.setCoinField('#coin-supply', `${appState.formatOnChainNumber(supply, 6)} ${symbol}`); appState.setCoinCurveProgress(curve?.complete ? 100 : curve?.progressPercent);
      const curveProgress = document.querySelector('.coin-curve-track > span'); if (curveProgress) curveProgress.textContent = graduatedPool ? 'migrated' : 'to migration';
      appState.setCoinField('#coin-chart-heading', `${symbol} · market cap in USD`); appState.setCoinField('#coin-full-address', mintAddress);
      const chartFooter = document.querySelector('.coin-chart-panel > .chart-footer'); if (chartFooter) chartFooter.innerHTML = `<span>Total supply <b>${appState.formatOnChainNumber(supply, 6)}</b></span>`;
      const policyEyebrow = document.querySelector('.coin-policy-card .eyebrow'); if (policyEyebrow) policyEyebrow.textContent = 'On-chain account';
      const policyTitle = document.querySelector('.coin-policy-card h2'); if (policyTitle) policyTitle.textContent = graduatedPool ? 'Canonical PumpSwap pool' : curve ? 'Pump bonding curve' : 'Curve unavailable';
      appState.renderCoinCreatorRoute(curve?.creator || '');
      appState.renderCoinCreatorHeader(curve?.creator || '');
      document.querySelector('#coin-launched-by')?.remove();
      if (registeredLaunch?.creatorWallet) {
        const authorLink = document.createElement('a'); authorLink.id = 'coin-launched-by';
        authorLink.href = `/wallet/${encodeURIComponent(registeredLaunch.creatorWallet)}`;
        authorLink.textContent = `Launched by ${appState.shortAddress(registeredLaunch.creatorWallet)}`;
        document.querySelector('.coin-attribution')?.append(authorLink);
      }
      const policySplit = document.querySelector('.policy-split'); if (policySplit) policySplit.innerHTML = graduatedPool ? `<span><b>${appState.formatOnChainNumber(graduatedPool.baseTokenReserves, 0)}</b><small>Pool tokens</small></span><span><b>${appState.formatOnChainNumber(graduatedPool.quoteReserves, 6)} ${appState.escapeHtml(quoteSymbol)}</b><small>Pool quote reserve</small></span>` : curve ? `<span><b>${curve.complete ? 'Complete' : 'Active'}</b><small>Curve state</small></span><span><b>${appState.formatOnChainNumber(curve.realTokenReserves, 0)}</b><small>Real tokens</small></span>` : '<span><b>—</b><small>Curve state</small></span><span><b>—</b><small>Creator</small></span>';
      const policyBar = document.querySelector('.policy-bar'); if (policyBar) policyBar.innerHTML = curve ? `<i style="display:block;height:100%;width:${Math.max(0, Math.min(100, Number(curve.progressPercent) || 0))}%;background:#83cbb0"></i>` : '<i style="display:block;height:100%;width:100%;background:#667085"></i>';
       const policyLink = document.querySelector('.policy-link'); if (policyLink) { policyLink.textContent = graduatedPool ? 'View PumpSwap pool on explorer →' : 'View mint on explorer →'; policyLink.href = appState.exploreExplorer(`address/${graduatedPool?.pool || mintAddress}`); policyLink.hidden = false; }
      const explorerLink = document.querySelector('#coin-explorer-link'); if (explorerLink) { explorerLink.href = appState.exploreExplorer(`address/${mintAddress}`); explorerLink.hidden = false; }
      appState.setCoinField('#coin-network', `Solana`);
      if (appState.EXPLORE_CLUSTER === 'devnet') void appState.apiRequest(`/devnet-metadata/${encodeURIComponent(mintAddress)}`, { signal: AbortSignal.timeout(5000) }).then(response => {
        if (loadId !== appState.coinLoadId || !response.available || response.data?.name !== name || response.data?.symbol !== symbol) return;
        const details = response.data;
        appState.setCoinField('#coin-description', details.description || 'Signed Solana metadata is available.');
        const tagline = document.querySelector('#coin-profile-tagline');
        if (tagline) { tagline.textContent = details.tagline || ''; tagline.hidden = !details.tagline; }
        window.fundedSetCoinProfileMetadata?.(details);
        if(details.telegram||details.discord)void appState.apiRequest(`/api/tokens/${encodeURIComponent(mintAddress)}/community-names`,{signal:AbortSignal.timeout(6000)}).then(result=>{
          if(loadId===appState.coinLoadId&&result.available&&result.data?.mint===mintAddress)
            window.fundedSetCoinProfileMetadata?.({...details,communityNames:result.data.names});
        }).catch(()=>{});
        appState.setCoinFact('#coin-metadata-status', 'Name and symbol confirmed', 'clear');
        if (appState.isDevnetImageUri(details.image, mintAddress)) {
          const avatar = document.querySelector('#coin-avatar');
          if (avatar) { avatar.textContent = ''; avatar.style.backgroundImage = `url("/devnet-images/${encodeURIComponent(mintAddress)}")`; avatar.style.backgroundSize = 'contain'; avatar.style.backgroundRepeat = 'no-repeat'; avatar.style.backgroundPosition = 'center'; avatar.removeAttribute('title'); }
        }
        for (const [selector, href] of [['#coin-website-link', details.website], ['#coin-x-link', details.twitter], ['#coin-telegram-link', details.telegram], ['#coin-discord-link', details.discord]]) {
          const link = document.querySelector(selector); if (link && typeof href === 'string' && href.startsWith('https://')) { link.href = href; link.hidden = false; }
        }
        appState.compactCoinSocials();
      }).catch(() => {});
      void appState.loadSolUsdQuote();
      // History has an independent verified source. Reserve lookup failures
      // must not hide it; fresh reserves remain mandatory for trade quotes.
      void appState.loadCoinMarketActivity(mintAddress, loadId, decimals, Boolean(graduatedPool) || curve?.complete === true, marketRequest);
    } catch (error) {
      if (loadId !== appState.coinLoadId) return;
      renderCoinBurnDashboard({mint:mintAddress,status:'unavailable',cluster:appState.EXPLORE_CLUSTER});
      const detail = coinUnavailableMessage(error?.message);
      rememberCoinJourney({mint:mintAddress,status:'unavailable',error:true});
      globalThis.window?.dispatchEvent?.(new CustomEvent('funded:coin-facts', {detail:{mint:mintAddress, error:true}}));
      console.error('On-chain token detail failed', detail);
      appState.renderOnChainUnavailable(detail);
      appState.renderCoinRewardsPolicy(null, mintAddress);
      appState.renderCoinRegistryIdentity(mintAddress);
      if (appState.EXPLORE_CLUSTER === 'mainnet-beta') {
        const fallback = await marketRequest;
        if (loadId !== appState.coinLoadId) return;
        if (fallback.available) renderIndexedMarket(appState,fallback.data,mintAddress);
      } else if (appState.EXPLORE_CLUSTER === 'devnet') {
        // Confirmed receipts are independent of the failed reserve/mint read.
        // Keep quantities and price charts unavailable until decimals are verified.
        void appState.loadCoinMarketActivity(mintAddress, loadId, NaN, null, marketRequest);
      }
      const feeLedger=loadedFeeLedger;
      if (loadId !== appState.coinLoadId || !feeLedger) return;
      appState.coinSummaryLedgerMint=mintAddress;
      appState.coinActivity={ ...appState.coinActivity, ledgerAvailable:true,
        ledgerSource:feeLedger.source==='funded.app-postgresql'?'app database':'file ledger',
        collections:Array.isArray(feeLedger.collections)?feeLedger.collections:[],
        claims:Array.isArray(feeLedger.claims)?feeLedger.claims:[] };
      appState.renderCoinFeeDashboard(feeLedger.overview);
      appState.setCoinTabLabels();appState.renderCoinActivityTab();
    }
  }
  // app-source-end

  return { loadCoinOnChain };
}
