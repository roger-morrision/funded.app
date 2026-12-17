import {loadTop100Feed, readAccountBatches} from '../../features/explore/top100-feed.js';
// Dependencies and mutable application state are read live through appState.
import { exploreStatusText } from '../../features/explore/status-copy.js';
import { curveMigrationProgress } from '../../../explore-onchain-metrics.js';
import { createExploreActivitySampler, applyActivitySnapshot, ACTIVITY_MAX_AGE_MS } from '../../features/explore/activity-sampling.js';
export { scanExploreMarketsBounded } from '../../features/explore/activity-sampling.js';

// Pump global initialRealTokenReserves, read once per page session.
let pumpInitialRealTokens = null;

// Sorts only change which feed order is requested; a load is still valid
// for a new sort that asks the feeds for the same order.
const feedOrder = (sort, devnet) => [sort === 'newest' ? 'created_timestamp' : 'last_trade_timestamp',
  devnet ? '' : sort === 'change' ? 'price_change_24h_percent' : sort === 'market-cap' ? 'market_cap' : 'volume_24h_usd'].join('|');

export function createExploreLoadingController(appState) {
  let sampleActivity;
  const sameFeed = (a, b) => a === b || feedOrder(a, appState.EXPLORE_CLUSTER === 'devnet') === feedOrder(b, appState.EXPLORE_CLUSTER === 'devnet');
  // app-source: 523
  async function loadOnchainExploreData(signal){
    if (appState.exploreLoadInFlight) return appState.exploreLoadInFlight;
    const requestedSort = appState.exploreSort;
    const load = appState.loadOnchainExploreDataOnce(signal, requestedSort);
    appState.exploreLoadInFlight = load;
    try { return await load; }
    finally {
      if (appState.exploreLoadInFlight === load) appState.exploreLoadInFlight = null;
      if (!sameFeed(requestedSort, appState.exploreSort) && !signal?.aborted) void appState.loadOnchainExploreData(signal).catch(() => {});
    }
  }
  // app-source-end

  // app-source: 524
  async function loadOnchainExploreDataOnce(signal, requestedSort){
      const top100 = ['#top100','#top300'].includes(location.hash);
      const pumpSort = requestedSort === 'newest' ? 'created_timestamp' : 'last_trade_timestamp';
      const birdeyeSort = requestedSort === 'change' ? 'price_change_24h_percent' : requestedSort === 'market-cap' ? 'market_cap' : 'volume_24h_usd';
      const feeds = [
        Promise.resolve({ available: false, data: null }),
        (top100 ? loadTop100Feed(appState.apiRequest, {signal}) : appState.apiRequest(`/api/pump/explore?limit=40&sort=${encodeURIComponent(pumpSort)}`, { signal })).catch(() => ({ available: false, data: null })),
      ];
      // Mainnet: the cached server feed already carries market fields; no paid list call.
      let [birdeyeFeed, pumpFeed] = await Promise.all(feeds);
      // Pump.fun's public API can refuse server reads; Mainnet then lists Birdeye tokens.
      if (appState.EXPLORE_CLUSTER !== 'devnet' && !top100 && !pumpFeed.available && birdeyeFeed.available && Array.isArray(birdeyeFeed.data?.items))
        pumpFeed = { available:true, data:{ fetchedAt:birdeyeFeed.data.fetchedAt, items:birdeyeFeed.data.items.map(item => ({ mint:item.address, name:item.name, symbol:item.symbol,
          imageUri:item.logoUri || null, marketCapUsd:item.marketCapUsd ?? null, feedSource:'Birdeye' })) } };
      signal?.throwIfAborted();
      if (appState.EXPLORE_CLUSTER === 'devnet' && appState.verifiedLaunchPoliciesStatus !== 'ready') await appState.loadVerifiedLaunchPolicies(signal);
      appState.exploreFeedAvailable = pumpFeed.available;
      appState.top100FeedChecked = top100;
      if (top100) appState.top100DirectoryComplete = pumpFeed.available && pumpFeed.data?.directoryComplete === true;
      if (pumpFeed.available) appState.exploreFeedSort = pumpSort;
      const birdeyeRecords = Array.isArray(birdeyeFeed.data?.items) ? birdeyeFeed.data.items : [];
      const pumpRecords = Array.isArray(pumpFeed.data?.items) ? pumpFeed.data.items : [];
      const birdeyeByAddress = new Map(birdeyeRecords.map(item => [item.address, item]));
      const records = pumpRecords.map(pump => {
        const market = birdeyeByAddress.get(pump.mint);
        return {
          ...pump,
          address: pump.mint,
          priceUsd: market?.priceUsd ?? pump.priceUsd ?? null,
          priceChange24hPercent: market?.priceChange24hPercent ?? pump.priceChange24hPercent ?? null,
          marketCapUsd: market?.marketCapUsd ?? pump.marketCapUsd,
          liquidityUsd: market?.liquidityUsd ?? pump.liquidityUsd ?? null,
          volume24hUsd: market?.volume24hUsd ?? pump.volume24hUsd ?? null,
          holders: market?.holders ?? pump.holders ?? null,
          lastTradeUnixTime: market?.lastTradeUnixTime ?? pump.lastTradeTimestamp ?? null,
          source: appState.verifiedPaidListingPayment(pump) ? 'Paid listing · mint verified' : market ? (pump.feedSource === 'Birdeye' ? 'Birdeye' : 'Pump.fun + Birdeye') : appState.EXPLORE_CLUSTER === 'devnet' ? 'Verified Solana registry' : pump.listingPayment ? 'Listed token' : 'Indexed token',
          fetchedAt: market ? birdeyeFeed.data?.fetchedAt : pumpFeed.data?.fetchedAt,
        };
      });
      const verified = [];
      let exploreVerificationFailed = false;
      let exploreRateLimited = false;
      if (records.length && appState.EXPLORE_CLUSTER !== 'devnet') {
        // Mainnet: indexed feed data renders immediately; trades re-check the chain at quote time.
        const numeric = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
        for (const record of records) {
          const marketCap = numeric(record.marketCapUsd), change = numeric(record.priceChange24hPercent);
          verified.push({ imageUri:record.imageUri || null, mint:record.address, address:record.address, symbol:record.symbol || 'TOKEN', name:record.name || 'Unnamed token',
            value: marketCap != null ? `MC · ${appState.formatUsd(marketCap)}` : 'MC unavailable', change: change != null ? `${change >= 0 ? '+' : ''}${change.toFixed(2)}%` : '—',
            meta: marketCap != null ? `MC ${appState.formatCompactUsd(marketCap)} · ${record.source || 'Indexed'}` : (record.source || 'Indexed'), icon:String(record.symbol || 'T').slice(0, 1),
            source:record.source || 'Indexed', listingPayment:record.listingPayment || null, creator:record.creator || null, website:record.website || null, twitter:record.twitter || record.x || null, telegram:record.telegram || null, discord:record.discord || null,
            // Venue from the indexed pair: Pump.fun curve is pre-migration; any DEX pool means migrated.
            complete:record.dexId ? record.dexId !== 'pumpfun' : null, migrated:record.dexId ? record.dexId !== 'pumpfun' : null,
            curveProgressPercent:record.dexId && record.dexId !== 'pumpfun' ? 100 : null, dexId:record.dexId || null, quoteMint:record.quoteMint || null, quoteSymbol:record.quoteSymbol || null, fetchedAt:record.fetchedAt || null, verifiedAt:new Date().toISOString(), mintDecimals:Number.isInteger(record.decimals) ? record.decimals : null,
            volume24hUsd:numeric(record.volume24hUsd), liquidityUsd:numeric(record.liquidityUsd), holders:numeric(record.holders ?? record.holderCount), holderChange24h:Number.isSafeInteger(record.holderChange24h) ? record.holderChange24h : null, volumeChange24hPercent:numeric(record.volumeChange24hPercent), holderChange24hPercent:numeric(record.holderChange24hPercent), dexPaid:record.dexPaid === true, athMarketCapUsd:numeric(record.athMarketCapUsd), marketCapUsd:marketCap, priceUsd:numeric(record.priceUsd),
            priceChange24hPercent:change, createdTimestamp:record.createdTimestamp || null, pairCreatedAt:numeric(record.pairCreatedAt), lastTradeUnixTime:record.lastTradeUnixTime || record.lastTradeTimestamp || null });
        }
        // Coins still on the Pump curve: read their curve (read-only) for the migration bar.
        const onCurve = verified.filter(item => item.dexId === 'pumpfun');
        if (onCurve.length) {
          try {
            const { PublicKey } = await appState.getSolana();
            const { OnlinePumpSdk, PUMP_PROGRAM_ID, PUMP_SDK, bondingCurvePda } = await import('@pump-fun/pump-sdk');
            const rpc = await appState.getExploreConnection();
            pumpInitialRealTokens ??= await new OnlinePumpSdk(rpc).fetchGlobal().then(global => global.initialRealTokenReserves.toString()).catch(() => null);
            const curves = await readAccountBatches(rpc, onCurve.map(item => bondingCurvePda(new PublicKey(item.address))));
            onCurve.forEach((item, index) => {
              const curve = curves[index]?.owner?.equals(PUMP_PROGRAM_ID) ? PUMP_SDK.decodeBondingCurveNullable(curves[index]) : null;
              if (!curve) return;
              item.complete = Boolean(curve.complete);
              const progress = curve.complete ? null : curveMigrationProgress(curve, pumpInitialRealTokens);
              if (progress != null) Object.assign(item, { curveProgressPercent: progress, curveProgressBasis: 'pump-global' });
            });
          } catch {}
        }
      } else if (records.length) {
        try {
          const { PublicKey, getAssociatedTokenAddressSync, unpackAccount, unpackMint, NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } = await appState.getSolana();
          const { OnlinePumpSdk, PUMP_PROGRAM_ID, PUMP_SDK, bondingCurvePda } = await import('@pump-fun/pump-sdk');
          const exploreRpc = await appState.getExploreConnection();
          // One Pump global read per page session gives the curve-progress basis. It runs beside
          // the account and pool reads below; curve progress is filled in once it returns.
          const globalRead = pumpInitialRealTokens == null ? new OnlinePumpSdk(exploreRpc).fetchGlobal().then(global => global.initialRealTokenReserves.toString()).catch(() => null) : null;
          const pendingProgress = [];
          const candidates = records.flatMap(record => { try { return [{ record, mint: new PublicKey(record.address) }]; } catch { return []; } });
          // The feed carries the server's recent read of these accounts; use it
          // when it covers every coin and only fall back to a browser RPC read.
          const snapshot = pumpFeed.data?.accountSnapshot?.accounts;
          const fromSnapshot = account => account ? { owner: new PublicKey(account.owner), lamports: account.lamports, executable: account.executable, data: appState.Buffer.from(account.data, 'base64') } : null;
          const snapshotBatch = snapshot && candidates.every(item => snapshot[item.record.address]) ? [...candidates.map(item => fromSnapshot(snapshot[item.record.address].mint)), ...candidates.map(item => fromSnapshot(snapshot[item.record.address].curve))] : null;
          const accountBatch = snapshotBatch || (candidates.length ? await readAccountBatches(exploreRpc, [...candidates.map(item => item.mint), ...candidates.map(item => bondingCurvePda(item.mint))]) : []);
          const accounts = accountBatch.slice(0, candidates.length);
          const curveAccounts = accountBatch.slice(candidates.length);
          for (let index = 0; index < candidates.length; index += 1) {
            const { record, mint } = candidates[index];
            try {
              const mintAccount = accounts[index];
              if (!mintAccount || (!mintAccount.owner.equals(TOKEN_PROGRAM_ID) && !mintAccount.owner.equals(TOKEN_2022_PROGRAM_ID))) continue;
              const mintState = unpackMint(mint, mintAccount, mintAccount.owner);
              const curveAccount = curveAccounts[index];
              const curve = curveAccount?.owner?.equals(PUMP_PROGRAM_ID) ? PUMP_SDK.decodeBondingCurveNullable(curveAccount) : null;
              const curveMetrics = appState.readCurveMetrics(curve, mintState);
              const migrationProgress = curve && !curve.complete ? curveMigrationProgress(curve, pumpInitialRealTokens) : null;
              const numeric = value => value == null || value === '' ? NaN : Number(value);
              const price = numeric(record.priceUsd);
              const change = numeric(record.priceChange24hPercent);
              const marketCap = numeric(record.marketCapUsd);
              const curveTokenVault = curve ? getAssociatedTokenAddressSync(mint, bondingCurvePda(mint), true, mintAccount.owner).toBase58() : null;
              verified.push({ imageUri:record.imageUri || null, mint: record.address, symbol: record.symbol || 'TOKEN', name: record.name || 'Unnamed token', value: appState.EXPLORE_CLUSTER === 'devnet' && curveMetrics.curvePriceSol != null ? `MC · ${appState.formatCoinUsd(curveMetrics.curveCapSol)}` : Number.isFinite(marketCap) ? `MC · ${appState.formatUsd(marketCap)}` : 'MC unavailable', change: Number.isFinite(change) ? `${change >= 0 ? '+' : ''}${change.toFixed(2)}%` : '—', meta: Number.isFinite(marketCap) ? `MC ${appState.formatCompactUsd(marketCap)} · ${record.source || 'Pump.fun'}` : (record.source || 'Pump.fun'), icon: String(record.symbol || 'T').slice(0, 1), source: record.source || 'Pump.fun', listingPayment: record.listingPayment || null, creator: record.creator || null, website: record.website || null, twitter: record.twitter || record.x || null, telegram: record.telegram || null, discord: record.discord || null, complete: curve ? Boolean(curve.complete) : null, migrated: null, pumpSwapPool: null, quoteMint: curve?.quoteMint?.toBase58?.() || null, bondingCurve: curve ? bondingCurvePda(mint).toBase58() : null, curveTokenVault, raydiumPool: record.raydiumPool || null, fetchedAt: record.fetchedAt || null, verifiedAt: new Date().toISOString(), address: record.address, mintSupplyRaw: mintState.supply.toString(), mintDecimals: mintState.decimals, mintAuthorityRevoked: mintState.mintAuthority == null, freezeAuthorityRevoked: mintState.freezeAuthority == null, volume24hUsd: record.volume24hUsd ?? null, liquidityUsd: record.liquidityUsd ?? null, holders: record.holders ?? null, marketCapUsd: Number.isFinite(marketCap) ? marketCap : null, priceChange24hPercent: Number.isFinite(change) ? change : null, createdTimestamp: record.createdTimestamp || null, lastTradeUnixTime: record.lastTradeUnixTime || null, ...curveMetrics,
                // After curveMetrics: its ratio is not a migration percentage.
                ...(migrationProgress == null ? {} : { curveProgressPercent: migrationProgress, curveProgressBasis: 'pump-global' }) });
              if (curve && !curve.complete && pumpInitialRealTokens == null) pendingProgress.push([verified.at(-1), curve]);
           } catch {}
           }
           const completed = verified.filter(item => item.complete === true);
           if (completed.length) {
             try {
               const { PUMP_AMM_PROGRAM_ID, PUMP_AMM_SDK, canonicalPumpPoolPda } = await import('@pump-fun/pump-swap-sdk');
               const poolKeys = completed.map(item => canonicalPumpPoolPda(new PublicKey(item.address), item.quoteMint ? new PublicKey(item.quoteMint) : undefined));
               const poolAccounts = await readAccountBatches(exploreRpc, poolKeys);
                const decodedPools = completed.map(() => null);
                completed.forEach((item, index) => {
                  const account = poolAccounts[index];
                  item.migrated = false;
                  if (!account?.owner?.equals(PUMP_AMM_PROGRAM_ID)) return;
                  try {
                    const pool = PUMP_AMM_SDK.decodePool(account);
                    if (!pool.baseMint?.equals(new PublicKey(item.address))) return;
                    item.migrated = true;
                    item.pumpSwapPool = poolKeys[index].toBase58();
                    decodedPools[index] = pool;
                  } catch {}
                });
                const migratedPools = decodedPools.flatMap((pool, index) => pool ? [{ pool, item: completed[index] }] : []);
                if (migratedPools.length) {
                  const vaultAccounts = await readAccountBatches(exploreRpc, migratedPools.flatMap(({ pool }) => [pool.poolBaseTokenAccount, pool.poolQuoteTokenAccount]));
                  migratedPools.forEach(({ pool, item }, index) => {
                    if (!pool.quoteMint?.equals(NATIVE_MINT)) return;
                    try {
                      const baseInfo = vaultAccounts[index * 2];
                      const quoteInfo = vaultAccounts[index * 2 + 1];
                      const baseVault = unpackAccount(pool.poolBaseTokenAccount, baseInfo, baseInfo?.owner);
                      const quoteVault = unpackAccount(pool.poolQuoteTokenAccount, quoteInfo, quoteInfo?.owner);
                      const metrics = appState.readPumpSwapMetrics({ baseAmount: baseVault.amount, quoteAmount: quoteVault.amount, virtualQuoteAmount: pool.virtualQuoteReserves, baseDecimals: item.mintDecimals, quoteDecimals: 9, supply: item.mintSupplyRaw });
                      Object.assign(item, metrics, { pumpSwapBaseVault: pool.poolBaseTokenAccount.toBase58(), pumpSwapQuoteVault: pool.poolQuoteTokenAccount.toBase58() });
                      if (metrics.poolPriceSol != null) item.value = `MC · ${appState.formatCoinUsd(metrics.poolMarketCapSol)}`;
                    } catch {}
                  });
                }
             } catch { /* A failed pool lookup leaves migration unverified. */ }
           }
           if (globalRead) {
             pumpInitialRealTokens ??= await globalRead;
             for (const [item, curve] of pendingProgress) {
               const progress = curveMigrationProgress(curve, pumpInitialRealTokens);
               if (progress != null) Object.assign(item, { curveProgressPercent: progress, curveProgressBasis: 'pump-global' });
             }
           }
        } catch (error) { exploreVerificationFailed = true; exploreRateLimited = /429|rate.?limit|too many requests/i.test(String(error?.message || '')); }
      }
      signal?.throwIfAborted();
      if (!sameFeed(requestedSort, appState.exploreSort)) return;
      if (exploreRateLimited) appState.exploreBackoffUntil = Date.now() + 60_000;
      else if (!exploreVerificationFailed) appState.exploreBackoffUntil = 0;
      if (top100) appState.top100VerificationFailed = exploreVerificationFailed;
      if ((exploreVerificationFailed || !pumpFeed.available) && appState.assets.length && appState.exploreLastVerifiedAt) {
        appState.publishVerifiedCurves([]);
        appState.publishTokenListMarkets([], appState.EXPLORE_CLUSTER, appState.coinSolUsdPrice);
        appState.exploreUpdatedAt = new Date().toISOString();
        const cause = exploreVerificationFailed ? `Solana RPC ${exploreRateLimited ? 'rate limited' : 'unavailable'}` : 'Launch feed unavailable';
        appState.exploreProviderStatus = `${cause} · last verified ${appState.formatFeedAge(appState.exploreLastVerifiedAt)} · stale`;
        appState.renderExploreAssets();
        appState.renderRegistry();
        return;
      }
      let scannedCount = 0;
      let marketScanRateLimited = false;
      if (appState.EXPLORE_CLUSTER === 'devnet' && !exploreVerificationFailed) {
        // Activity the feed already carries counts as a fresh scan, so the
        // per-coin requests below only run for coins it did not cover.
        for (const [mint, market] of Object.entries(pumpFeed.data?.marketActivity || {})) {
          const at = Date.parse(market?.observedAt || '');
          if (market?.mint !== mint || market?.cluster !== appState.EXPLORE_CLUSTER || !Number.isFinite(at)) continue;
          if (!(appState.exploreActivityCache.get(mint)?.at >= at)) appState.exploreActivityCache.set(mint, { at, data: market });
        }
        // Show market caps from the confirmed curve reads now; per-coin trade
        // activity can take seconds and fills in on the render below.
        if (verified.length) {
          for (const item of verified) { const row = appState.exploreActivityCache.get(item.address); if (row && Date.now() - row.at < ACTIVITY_MAX_AGE_MS) applyActivitySnapshot(item, row.data, row.at); }
          appState.assets = appState.includeVerifiedRegistryLaunches(Array.from(new Map(verified.map(item => [item.address, item])).values()), records);
          appState.publishVerifiedCurves(appState.assets);
          appState.publishTokenListMarkets(appState.assets, appState.EXPLORE_CLUSTER, appState.coinSolUsdPrice);
          document.dispatchEvent(new Event('funded:verified-search-index'));
          appState.renderExploreAssets();
          appState.renderHomeLaunchBoard();
          // Rank from the activity the feed already carried; slow per-coin reads refine it below.
          appState.renderLeaderboard();
        }
        sampleActivity ||= createExploreActivitySampler({cache:appState.exploreActivityCache});
        scannedCount = await sampleActivity(verified, async item => {
          const response = await appState.apiRequest(`/api/tokens/${encodeURIComponent(item.address)}/market-activity`, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000) }).catch(error => {
            if (/rate limit|429|too many requests/i.test(String(error?.message || ''))) marketScanRateLimited = true;
            return {available:false,data:null};
          });
          return response.available && response.data?.cluster === appState.EXPLORE_CLUSTER && response.data?.mint === item.address ? response.data : null;
        }, signal);
      }
      signal?.throwIfAborted();
      if (!sameFeed(requestedSort, appState.exploreSort)) return;
      appState.exploreScannedCount = scannedCount;
      if (marketScanRateLimited) appState.exploreBackoffUntil = Date.now() + 60_000;
    appState.assets = appState.includeVerifiedRegistryLaunches(Array.from(new Map(verified.map(item => [item.address, item])).values()), records);
      appState.publishVerifiedCurves(appState.assets);
      appState.publishTokenListMarkets(appState.assets, appState.EXPLORE_CLUSTER, appState.coinSolUsdPrice);
      document.dispatchEvent(new Event('funded:verified-search-index'));
      appState.exploreUpdatedAt = new Date().toISOString();
      if (!exploreVerificationFailed && pumpFeed.available && records.length) appState.exploreLastVerifiedAt = appState.exploreUpdatedAt;
      appState.exploreProviderStatus = appState.EXPLORE_CLUSTER === 'devnet' && appState.assets.length && verified.length < appState.assets.length
        ? `Verified launch registry · ${verified.length ? `${verified.length}/${appState.assets.length} live mint checks` : 'live mint checks unavailable'}`
        : exploreVerificationFailed ? `Solana RPC ${exploreRateLimited ? 'rate limited · retry shortly' : 'unavailable'}` : !pumpFeed.available ? 'Launch feed unavailable' : !records.length ? (appState.EXPLORE_CLUSTER === 'devnet' ? 'No indexed launches' : 'No Richpad launches or paid listings yet') : !verified.length ? 'Indexed launches · none passed RPC verification' : appState.EXPLORE_CLUSTER === 'devnet' ? `Solana registry · RPC verified${marketScanRateLimited ? ' · trade history rate limited' : ''}` : 'Richpad launches and paid listings · indexed market data';
      const feedStatus = document.querySelector('#explore-data-status');
      appState.renderExploreAssets();
      appState.renderHomeLaunchBoard();
      appState.renderCreatorLaunches();
      appState.renderPortfolio();
      void appState.loadHomeHolderCounts(appState.assets);
      void appState.loadHomeFeeIndex();
      if (feedStatus) {
        feedStatus.textContent = exploreStatusText(appState.exploreProviderStatus);
      }
      appState.renderRegistry();
      appState.updateExploreSortAvailability();
    appState.renderOnchainReportState(verified);
    appState.renderLeaderboard();
    appState.renderHomeOnchainSnapshot(verified);
  }
  // app-source-end

  return { loadOnchainExploreData, loadOnchainExploreDataOnce };
}
