// Dependencies and mutable application state are read live through appState.
export function createLaunchPolicyController(appState) {
  // app-source: 215
  function getFundedMintAddress(){ return appState.PROTOCOL_FUNDED_MINT; }
  // app-source-end

  // app-source: 216
  function currentLaunchTierQuote(){
    if (!appState.connectedWalletAddress) return null;
    return appState.launchTierQuoteCurrent(appState.launchTierQuote, { cluster:appState.APP_CLUSTER,tier:appState.launchBurnTier, payer:appState.connectedWalletAddress, mint:appState.PROTOCOL_FUNDED_MINT })
      ? appState.launchTierQuote : null;
  }
  // app-source-end

  // app-source: 217
  function currentLaunchTierAmounts(){
    return appState.launchTierPricing && Date.now() - Date.parse(appState.launchTierPricing.observedAt) < 120_000
      ? appState.launchTierPricing.amounts : null;
  }
  // app-source-end

  // app-source: 218
  function getLaunchBurnPolicy(){
    const quote = appState.currentLaunchTierQuote();
    const amounts = appState.currentLaunchTierAmounts();
    const tiers = appState.LAUNCH_BURN_TIERS.map(tier => Object.hasOwn(appState.LAUNCH_TIER_USD, tier.id)
      ? { ...tier, amountTokens:quote?.tier === tier.id ? quote.amountTokens : amounts?.[tier.id] || 0 } : tier);
    const policy = appState.buildLaunchBurnPolicy({ tierId:appState.launchBurnTier, fundedMint:appState.PROTOCOL_FUNDED_MINT || null, tiers });
    return Object.hasOwn(appState.LAUNCH_TIER_USD, policy.tier)
      ? { ...policy, quoteId:quote?.id || null, quoteExpiresAt:quote?.expiresAt || null, usdTarget:appState.LAUNCH_TIER_USD[policy.tier] } : policy;
  }
  // app-source-end

  // app-source: 219
  function renderFundedTokenLanding(){
    return appState.renderFundedTokenLandingView({ PROTOCOL_FUNDED_MINT: appState.PROTOCOL_FUNDED_MINT, LAUNCH_BURN_TIERS: appState.LAUNCH_BURN_TIERS, SELECTABLE_LAUNCH_TIERS: appState.SELECTABLE_LAUNCH_TIERS, exploreUpdatedAt: appState.exploreUpdatedAt || (appState.richIndexedAsset ? Date.now() : null), assets: appState.richIndexedAsset ? [...appState.assets.filter(item => item.address !== appState.richIndexedAsset.address), appState.richIndexedAsset] : appState.assets, fundedBuyRoute: appState.fundedBuyRoute, coinSolUsdPrice: appState.coinSolUsdPrice, fundedBurnState: appState.fundedBurnState, exploreLastVerifiedAt: appState.exploreLastVerifiedAt, exploreProviderStatus: appState.exploreProviderStatus, APP_EXPLORER_QUERY: appState.APP_EXPLORER_QUERY }, { validateSolanaMint: appState.validateSolanaMint, currentLaunchTierAmounts: appState.currentLaunchTierAmounts, exploreMarketCapUsd: appState.exploreMarketCapUsd });
  }
  // app-source-end

  // app-source: 222
  async function refreshLaunchTierPricing(){
    const request = ++appState.launchTierPriceRequest;
    const previousAmount = appState.getLaunchBurnPolicy().amountTokens;
    try {
      // Mainnet: the $RICH page shows the indexed price and market cap (no pool RPC read).
      if (appState.EXPLORE_CLUSTER === 'mainnet-beta' && appState.PROTOCOL_FUNDED_MINT && !appState.PROTOCOL_FUNDED_SWAP_POOL)
        void Promise.all([appState.apiRequest(`/api/tokens/${encodeURIComponent(appState.PROTOCOL_FUNDED_MINT)}/overview`),
          appState.apiRequest(`/api/tokens/${encodeURIComponent(appState.PROTOCOL_FUNDED_MINT)}/holders`).catch(() => null)]).then(([result, holders]) => {
          const data = result?.available && result.data?.mint === appState.PROTOCOL_FUNDED_MINT ? result.data : null;
          if (!data) return;
          appState.richIndexedAsset = { address: data.mint, mint: data.mint, name: data.name, symbol: data.symbol, priceUsd: data.priceUsd ?? null, marketCapUsd: data.marketCapUsd ?? null, imageUri: data.imageUri || null,
            volume24hUsd: data.volume24hUsd ?? null, holders: holders?.data?.holderCount ?? null, indexedRich: true };
          appState.renderFundedTokenLanding();
        }).catch(() => {});
      const response = await appState.apiRequest('/api/launch-tier-quote');
      if (!response.available) throw new Error(response.data?.error || 'The verified $RICH price is unavailable.');
      const data = response.data;
      const {matchesRichPricingMarket}=await import('../../../rich-market.js');
      if (!matchesRichPricingMarket(data,{mint:appState.PROTOCOL_FUNDED_MINT,pool:appState.PROTOCOL_FUNDED_SWAP_POOL,cluster:appState.APP_CLUSTER})
        || !Number.isFinite(Number(data.tokenPriceUsd)) || Number(data.tokenPriceUsd) <= 0
        || !['pro', 'premier'].every(tier => Number.isSafeInteger(data.amounts?.[tier]) && data.amounts[tier] > 0))
        throw new Error('The launch tier quote did not match the configured $RICH market.');
      if (request !== appState.launchTierPriceRequest) return;
      appState.launchTierPricing = data;
    } catch (error) {
      if (request !== appState.launchTierPriceRequest) return;
      appState.launchTierPricing = null;
      const status = document.querySelector('#launch-tier-quote-status');
      if (status) status.textContent = String(error.message || 'The verified $RICH price is unavailable.');
    }
    if (appState.launchBurnTier !== 'standard' && !appState.currentLaunchTierQuote() && appState.getLaunchBurnPolicy().amountTokens !== previousAmount) {
      appState.launchBurnReadiness = { ready:false, message:'Refresh the wallet and launch estimate after the $RICH quote changes.' };
      appState.launchCostReview = null;
      appState.estimatedLaunchFeeLamports = null;
      if (appState.wallet) appState.scheduleLaunchCostRefresh();
    }
    appState.renderLaunchBurnSelection();
    appState.renderFundedTokenLanding();
    appState.updateCostSummary();
    appState.updateLaunchButton();
  }
  // app-source-end

  // app-source: 223
  function getCreatorBuySol(){
    const value = Number(document.querySelector('#creator-buy-sol')?.value || 0);
    return Number.isFinite(value) ? value : 0;
  }
  // app-source-end

  // app-source: 224
  function developerBuyLimitReached(error = appState.walletEstimateError){
    return (error === appState.walletEstimateError && appState.estimatedInitialBuyTokens > appState.LAUNCH_TOKEN_SUPPLY * .2)
      || /developer buy (?:cannot exceed 20% of the token supply|exceeds the available launch supply)/i.test(String(error));
  }
  // app-source-end

  // app-source: 225
  function creatorBuyExceedsWalletBalance(){
    const buySol = appState.getCreatorBuySol();
    return appState.walletBalanceLamports != null && buySol > 0 && Math.ceil(buySol * 1_000_000_000) >= appState.walletBalanceLamports;
  }
  // app-source-end

  // app-source: 226
  function getCreatorBuySummary(){
    const sol = appState.getCreatorBuySol();
    const tokens = sol > 0 ? appState.estimatedInitialBuyTokens : 0;
    const percent = tokens > 0 ? tokens / appState.LAUNCH_TOKEN_SUPPLY * 100 : 0;
    return { sol, percent, tokens };
  }
  // app-source-end

  // app-source: 227
  function getCommunityAirdropTokens(){
    const raw = document.querySelector('#community-airdrop-tokens')?.value;
    if (raw == null || String(raw).trim() === '') return NaN;
    const value = Number(raw);
    return Number.isFinite(value) ? Math.round(value) : NaN;
  }
  // app-source-end

  // app-source: 228
  function getCommunityAllocationPercent(){
    return appState.getCommunityAirdropTokens() / appState.LAUNCH_TOKEN_SUPPLY * 100;
  }
  // app-source-end

  // app-source: 229
  async function getLaunchReserveConfig(){
    const selected=appState.feeRouterState?.v3FeeRouter;
    if(selected?.standardLaunch===true){
      const reserve=selected.reserve;
      if(reserve?.programId!==selected.programId||reserve.authority!==selected.initialAuthority
        ||!appState.validateSolanaMint(reserve.lookupTable).valid)throw Error('The private Standard reserve is unavailable. Refresh the launch checks.');
      return reserve;
    }
    const result = await appState.apiRequest('/api/launch-reserve-config');
    const config = result.data;
    const v3 = appState.feeRouterState.v3FeeRouter;
    if (!result.available || config?.cluster !== 'devnet' || !v3
      || config.programId !== v3.programId || config.authority !== v3.initialAuthority
      || !appState.validateSolanaMint(config.authority).valid || !appState.validateSolanaMint(config.lookupTable).valid)
      throw new Error('Atomic community reserve custody is unavailable. Coin creation is paused.');
    return config;
  }
  // app-source-end

  // app-source: 230
  function syncCommunityAirdropPresets(){
    const tokens = appState.getCommunityAirdropTokens();
    document.querySelectorAll('[data-airdrop-tokens]').forEach(button => {
      const active = Number(button.dataset.airdropTokens) === tokens;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }
  // app-source-end

  // app-source: 231
  function validateSolanaMint(value){
    const address = String(value || '').trim();
    if (!address) return { valid: false, empty: true };
    try { return { valid: appState.bs58.decode(address).length === 32, address }; } catch { return { valid: false, address }; }
  }
  // app-source-end

  return { getFundedMintAddress, currentLaunchTierQuote, currentLaunchTierAmounts, getLaunchBurnPolicy, renderFundedTokenLanding, refreshLaunchTierPricing, getCreatorBuySol, developerBuyLimitReached, creatorBuyExceedsWalletBalance, getCreatorBuySummary, getCommunityAirdropTokens, getCommunityAllocationPercent, getLaunchReserveConfig, syncCommunityAirdropPresets, validateSolanaMint };
}
