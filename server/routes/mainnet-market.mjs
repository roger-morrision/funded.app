import { Connection, PublicKey, AddressLookupTableAccount } from '@solana/web3.js';
import { createTokenLogoRoute } from './token-logo.mjs';
import { createWalletHoldingsRoute } from './wallet-holdings.mjs';
import { createMainnetTradeLedger } from '../mainnet-trade-ledger.mjs';
import { WSOL, dexMarketActivity } from '../free-market-data.mjs';
import { readBirdeyeTrades } from '../birdeye-trades.mjs';
import { createHolderCountReader } from '../holder-count.mjs';
import { supplyFacts, cachedOverview, mergeOverviewMetrics } from '../overview-metrics.mjs';
import { metricNumber } from '../../market-metrics.js';
import {onLiveTrade} from '../live/invalidation.mjs';
import {createWorkerLifecycle} from '../worker-lifecycle.mjs';
import {trackProcessOperation} from '../process-lifecycle.mjs';

// Mainnet external-token data: free sources first (DexScreener, Jupiter,
// GeckoTerminal), paid Birdeye only as fallback. Results are written to the
// discovered-token cache so later page loads render from the database.
export function createMainnetMarketRoutes({ solanaCluster, solanaRpcUrl, free, tokenCache, fetchBirdeye, readMarketFallback, store, clientKey, body, respond }) {
  const json = (...args) => { respond(...args); return true; };
  const handleTokenLogo = createTokenLogoRoute({ free, tokenCache });
  const maintenance = createWorkerLifecycle({name:'mainnet-market',group:'maintenance'});
  const background = work => { void maintenance.run(work).catch(()=>{}); };
  const cacheTokens = rows => background(()=>tokenCache.upsert(rows));
  // Trader ranking from the fee wallet's on-chain history, refreshed every minute.
  const tradeLedger = solanaCluster === 'mainnet-beta' ? createMainnetTradeLedger({ store, rpcUrl: solanaRpcUrl, feeOwner: process.env.FUNDED_TRADE_FEE_OWNER, runBackground:background,
    feeBps: Number(process.env.FUNDED_TRADE_FEE_BPS) > 0 ? Number(process.env.FUNDED_TRADE_FEE_BPS) : 100 }) : null;
  if(tradeLedger?.configured)maintenance.interval(()=>tradeLedger.sync({maxAgeMs:10_000}).catch(()=>{}),5000)?.unref?.();
  const stopLedgerHints=tradeLedger?.configured?onLiveTrade((_mint,freshness)=>{
    if(freshness?.source!=='trade-ledger'&&(!freshness?.cluster||freshness.cluster===solanaCluster))background(()=>tradeLedger.sync({maxAgeMs:1000}).catch(()=>{}));
  }):()=>{};
  // Keep listed tokens' holder lists and counts warm so the first visitor does not wait.
  async function warmRegistryHolders() {
    const state = await store.read().catch(() => ({}));
    const mints = [...Object.values(state.launches || {}), ...Object.values(state.listings || {})]
      .filter(row => row?.cluster === solanaCluster && row.onchainVerified === true && row.mint).map(row => row.mint).slice(0, 30);
    for (const mint of [...new Set(mints)]) { await topHolders(mint).catch(() => null); await readHolderCount(mint).catch(() => null); }
  }
  if (solanaCluster === 'mainnet-beta') {
    maintenance.timeout(warmRegistryHolders,20_000)?.unref?.();
    // Warm the Jupiter connection so the first user quote after a restart is not cold.
    maintenance.timeout(() => free.jupQuote({ inputMint: WSOL, outputMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', amount: 10_000_000n, slippageBps: 50 }).catch(() => null),8_000)?.unref?.();
    maintenance.interval(warmRegistryHolders,4 * 60_000)?.unref?.();
  }
  const altCache = new Map();
  let rpc;
  const connection = () => rpc ||= new Connection(solanaRpcUrl, { commitment: 'confirmed', disableRetryOnRateLimit: true });
  // Wallet balances are served on every cluster. DexScreener and Jupiter do not know Devnet
  // coins, so Devnet skips those lookups; its pages name coins from their own launch records.
  const noMarket = { dexTokens: async () => new Map(), jupPrices: async () => new Map(), jupToken: async () => null };
  const handleWalletHoldings = createWalletHoldingsRoute({ connection, solanaCluster, free: solanaCluster === 'mainnet-beta' ? free : noMarket,
    tokenCache: solanaCluster === 'mainnet-beta' ? tokenCache : null, respond, runBackground:background });
  const supplyCache = new Map();
  async function burnFacts(mint) {
    const hit = supplyCache.get(mint);
    let supply = hit && Date.now() - hit.at < 300_000 ? hit.value : null;
    if (supply == null) {
      const result = await connection().getTokenSupply(new PublicKey(mint), 'confirmed').catch(() => null);
      supply = metricNumber(result?.value?.uiAmountString);
      if (!Number.isFinite(supply)) supply = hit?.value ?? null; else supplyCache.set(mint, { at: Date.now(), value: supply });
      if (supplyCache.size > 3000) supplyCache.delete(supplyCache.keys().next().value);
    }
    // Current supply does not establish initial issuance or cumulative burns.
    return supplyFacts(supply);
  }
  const decimalsCache = new Map(), holdersCache = new Map();
  const readHolderCount = createHolderCountReader({free,fetchBirdeye});
  async function topHolders(mint) {
    const hit = holdersCache.get(mint);
    if (hit && Date.now() - hit.at < (hit.value.source === 'birdeye' ? 600_000 : 300_000)) return hit.value;
    const value = await rpcHolders(mint).catch(() => null) || await birdeyeHolders(mint).catch(() => null);
    if (!value) return hit?.value || null;
    holdersCache.set(mint, { at: Date.now(), value });
    if (holdersCache.size > 1000) holdersCache.delete(holdersCache.keys().next().value);
    return value;
  }
  async function birdeyeHolders(mint) {
    const result = await fetchBirdeye('/defi/v3/token/holder', { address: mint, offset: '0', limit: '20' });
    const items = Array.isArray(result?.data?.items) ? result.data.items : null;
    if (!items?.length) return null;
    const cached = (await tokenCache.read([mint]).catch(() => new Map())).get(mint);
    const decimals = Number.isInteger(items[0].decimals) ? items[0].decimals : cached?.decimals;
    const supply = (await burnFacts(mint)).supplyTokens;
    const holders = items.flatMap(row => typeof row?.owner === 'string' && /^\d+$/.test(String(row.amount)) ? [{ wallet: row.owner, address: row.token_account || null,
      amountRaw: String(row.amount), share: supply && Number.isFinite(Number(row.ui_amount)) ? Number(row.ui_amount) / supply * 100 : null }] : []);
    return holders.length ? { source: 'birdeye', decimals: Number.isInteger(decimals) ? decimals : 6, holders } : null;
  }
  async function rpcHolders(mint) {
    const key = new PublicKey(mint);
    const [largest, supply] = await Promise.all([
      trackProcessOperation('market-largest-token-accounts',()=>connection().getTokenLargestAccounts(key,'confirmed')),
      trackProcessOperation('market-holder-token-supply',()=>connection().getTokenSupply(key,'confirmed')),
    ]);
    const accounts = largest.value.slice(0, 20);
    const infos = await connection().getMultipleParsedAccounts(accounts.map(row => row.address), { commitment: 'confirmed' });
    const total = BigInt(supply.value.amount);
    const holders = accounts.flatMap((row, index) => {
      const owner = infos.value[index]?.data?.parsed?.info?.owner;
      if (!owner || BigInt(row.amount) === 0n) return [];
      return [{ wallet: owner, address: row.address.toBase58(), amountRaw: row.amount, share: total > 0n ? Number(BigInt(row.amount) * 1_000_000n / total) / 10_000 : null }];
    });
    return holders.length ? { source: 'rpc', decimals: supply.value.decimals, supplyRaw: supply.value.amount, holders } : null;
  }
  async function mintDecimals(mint) {
    if (decimalsCache.has(mint)) return decimalsCache.get(mint);
    const info = await connection().getParsedAccountInfo(new PublicKey(mint), 'confirmed').catch(() => null);
    const decimals = info?.value?.data?.parsed?.info?.decimals;
    if (Number.isInteger(decimals)) { decimalsCache.set(mint, decimals); if (decimalsCache.size > 5000) decimalsCache.delete(decimalsCache.keys().next().value); }
    return decimals;
  }
  const validMint = value => { try { return new PublicKey(String(value || '')).toBase58() === value; } catch { return false; } };

  async function overview(mint) {
    const [dex, cached] = await Promise.all([free.dexTokens([mint]).then(m => m.get(mint)).catch(() => null), tokenCache.read([mint]).then(m => m.get(mint)).catch(() => null)]);
    const jup = !dex || !Number.isInteger(cached?.decimals) || !cached?.launchpad ? await free.jupPrices([mint]).then(m => m.get(mint)).catch(() => null)
      : { decimals: cached.decimals, launchpad: cached.launchpad };
    let row = dex ? { ...dex } : null;
    if (row && jup) row = { ...row, priceUsd: row.priceUsd ?? jup.priceUsd, decimals: jup.decimals, launchpad: jup.launchpad };
    let source = row ? 'dexscreener' : null;
    if (!row) {
      const birdeye = await readMarketFallback(mint).catch(() => null);
      if (birdeye) { row = { ...birdeye, decimals: jup?.decimals ?? null, launchpad: jup?.launchpad ?? null }; source = 'birdeye'; }
      else if (jup) { row = { mint, priceUsd: jup.priceUsd, decimals: jup.decimals, liquidityUsd: jup.liquidityUsd, launchpad: jup.launchpad }; source = 'jupiter'; }
    }
    if (!row) {
      if (!cached) return null;
      const facts = await readHolderCount(mint);
      return {...cachedOverview(cached),...facts,holders:facts.holderCount,source:'cache'};
    }
    // DexScreener only has artwork for tokens with a paid profile; fill the logo
    // (and missing identity) from Jupiter's token list, then GeckoTerminal.
    if (!row.imageUri && !cached?.imageUri) {
      const jupInfo = await free.jupToken(mint).catch(() => null);
      let logo = typeof jupInfo?.icon === 'string' && jupInfo.icon.startsWith('https://') ? jupInfo.icon : null;
      if (!logo) { const gecko = await free.geckoTokenInfo(mint).catch(() => null); logo = typeof gecko?.image_url === 'string' && gecko.image_url.startsWith('https://') ? gecko.image_url : null; }
      if (logo) row = { ...row, imageUri: logo };
      if (!row.name && jupInfo?.name) row = { ...row, name: String(jupInfo.name).slice(0, 80) };
      if (!row.symbol && jupInfo?.symbol) row = { ...row, symbol: String(jupInfo.symbol).slice(0, 20) };
    }
    const [burn, holders] = await Promise.all([burnFacts(mint).catch(() => supplyFacts(null)), readHolderCount(mint)]);
    const merged = {...mergeOverviewMetrics(cached,row,burn,holders),mint,source,stale:false,observedAt:new Date().toISOString()};
    cacheTokens([merged]);
    return merged;
  }

  const handle=async function handleMainnetMarketRoutes(req, res, url) {
    if (await handleWalletHoldings(req, res, url)) return true;
    // Client error reports are logged on every network (Quick Buy and trade failures on Devnet too).
    if (req.method === 'POST' && url.pathname === '/api/client-errors') {
      const windowStart = Math.floor(Date.now() / 60_000) * 60_000;
      if (!await store.chargeRpcRate(`client-errors:${clientKey(req)}`, 1, 20, windowStart)) return json(res, 429, { error: 'Too many reports.' });
      const input = await body(req).catch(() => ({}));
      console.warn(JSON.stringify({ event: 'client_error', area: String(input.area || '').slice(0, 20), side: String(input.side || '').slice(0, 8),
        mint: validMint(String(input.mint || '')) ? input.mint : null, message: String(input.message || '').slice(0, 300),
        signature: /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(String(input.signature || '')) ? input.signature : null }));
      return json(res, 200, { recorded: true });
    }
    if (solanaCluster !== 'mainnet-beta') return false;
    if (await handleTokenLogo(req, res, url)) return true;
    if (req.method === 'GET' && url.pathname === '/api/leaderboard/traders') {
      if (!tradeLedger?.configured) return json(res, 503, { error: 'Trader ranking is unavailable.' });
      const window = url.searchParams.get('window') === 'today' ? 'today' : '24h';
      try { return json(res, 200, { cluster: solanaCluster, source: 'fee-wallet-trades', ...(await tradeLedger.board({ window })) }); }
      catch (error) { return json(res, error.statusCode || 503, { error: 'Trader ranking is unavailable right now.' }); }
    }
    const overviewMatch = req.method === 'GET' && /^\/api\/tokens\/([^/]+)\/overview$/.exec(url.pathname);
    if (overviewMatch) {
      const mint = decodeURIComponent(overviewMatch[1]);
      if (!validMint(mint)) return json(res, 400, { error: 'A valid Solana mint is required.' });
      const data = await overview(mint);
      return data ? json(res, 200, { cluster: solanaCluster, ...data }) : json(res, 404, { error: 'No market data was found for this token.' });
    }
    const ohlcvMatch = req.method === 'GET' && /^\/api\/tokens\/([^/]+)\/ohlcv$/.exec(url.pathname);
    if (ohlcvMatch) {
      const mint = decodeURIComponent(ohlcvMatch[1]), frame = Object.hasOwn(free.GECKO_FRAMES, url.searchParams.get('frame')) ? url.searchParams.get('frame') : '15m';
      if (!validMint(mint)) return json(res, 400, { error: 'A valid Solana mint is required.' });
      let pool = (await tokenCache.read([mint])).get(mint)?.pairAddress;
      if (!pool) pool = (await free.dexTokens([mint]).catch(() => new Map())).get(mint)?.pairAddress;
      let candles = pool ? await free.geckoOhlcv(pool, frame).catch(() => null) : null, source = 'geckoterminal';
      if (!candles?.length) {
        const seconds = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 }[frame], to = Math.floor(Date.now() / 1000);
        const type = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1D' }[frame];
        const result = await fetchBirdeye('/defi/ohlcv', { address: mint, type, time_from: String(to - seconds * 300), time_to: String(to) }).catch(() => null);
        candles = Array.isArray(result?.data?.items) ? result.data.items.map(row => ({ time: row.unixTime, open: row.o, high: row.h, low: row.l, close: row.c, volume: row.v }))
          .filter(row => [row.time, row.open, row.high, row.low, row.close].every(Number.isFinite)) : [];
        source = 'birdeye';
      }
      return json(res, 200, { cluster: solanaCluster, mint, frame, source, pool: pool || null, candles });
    }
    const holdersMatch = req.method === 'GET' && /^\/api\/tokens\/([^/]+)\/holders$/.exec(url.pathname);
    if (holdersMatch) {
      const mint = decodeURIComponent(holdersMatch[1]);
      if (!validMint(mint)) return json(res, 400, { error: 'A valid Solana mint is required.' });
      const [top, facts] = await Promise.all([topHolders(mint).catch(() => null), readHolderCount(mint)]);
      return json(res, 200, { cluster: solanaCluster, mint, available: Boolean(top), ...facts, ...(top || { holders: [] }) });
    }
    const tradesMatch = req.method === 'GET' && /^\/api\/tokens\/([^/]+)\/trades$/.exec(url.pathname);
    if (tradesMatch) {
      const mint = decodeURIComponent(tradesMatch[1]);
      if (!validMint(mint)) return json(res, 400, { error: 'A valid Solana mint is required.' });
      const cached = (await tokenCache.read([mint])).get(mint);
      const market = cached?.pairAddress ? cached : (await free.dexTokens([mint]).catch(() => new Map())).get(mint);
      const pool = market?.pairAddress;
      const [rows, prices] = await Promise.all([pool ? free.geckoTrades(pool).catch(() => null) : null, free.jupPrices([mint, WSOL]).catch(() => new Map())]);
      let decimals = prices.get(mint)?.decimals ?? cached?.decimals;
      if (!Number.isInteger(decimals) && rows?.length) {
        decimals = await mintDecimals(mint);
        if (Number.isInteger(decimals)) cacheTokens([{ ...(cached || market || {}), mint, decimals }]);
      }
      const solUsd = prices.get(WSOL)?.priceUsd;
      if (!Array.isArray(rows) || !rows.length || !Number.isInteger(decimals)) {
        // GeckoTerminal gave nothing (rate limit, outage, unindexed pool): use Birdeye as the last resort.
        const fallback = await readBirdeyeTrades(fetchBirdeye, { mint, wsol: WSOL, solUsd });
        const fallbackDecimals = Number.isInteger(decimals) ? decimals : fallback?.decimals;
        if (fallback && Number.isInteger(fallbackDecimals))
          return json(res, 200, { cluster: solanaCluster, mint, source: 'birdeye', available: true, pool: pool || null, decimals: fallbackDecimals, trades: fallback.trades });
        if (Array.isArray(rows) && !rows.length && Number.isInteger(decimals))
          return json(res, 200, { cluster: solanaCluster, mint, source: 'geckoterminal', available: true, pool, decimals, trades: [] });
        return json(res, 200, { cluster: solanaCluster, mint, source: 'geckoterminal', available: false, trades: [] });
      }
      const trades = rows.flatMap(row => {
        const side = row.kind === 'buy' ? 'buy' : row.kind === 'sell' ? 'sell' : null;
        const tokenAmount = Number(side === 'buy' ? row.to_token_amount : row.from_token_amount);
        const quoteAddress = side === 'buy' ? row.from_token_address : row.to_token_address;
        const quoteAmount = Number(side === 'buy' ? row.from_token_amount : row.to_token_amount);
        const sol = quoteAddress === WSOL ? quoteAmount : Number(row.volume_in_usd) / solUsd;
        const blockTime = Math.floor(Date.parse(row.block_timestamp) / 1000);
        if (!side || !Number.isFinite(tokenAmount) || !Number.isFinite(sol) || !Number.isFinite(blockTime) || typeof row.tx_hash !== 'string') return [];
        return [{ signature: row.tx_hash, blockTime, side, trader: typeof row.tx_from_address === 'string' ? row.tx_from_address : null,
          solLamports: String(Math.round(sol * 1e9)), tokenAmountRaw: BigInt(Math.round(tokenAmount * 10 ** Math.min(decimals, 9))).toString() + '0'.repeat(Math.max(0, decimals - 9)),
          usd: Number(row.volume_in_usd) || null }];
      });
      return json(res, 200, { cluster: solanaCluster, mint, source: 'geckoterminal', available: true, pool, decimals, trades });
    }
    if (req.method === 'POST' && url.pathname === '/api/trade/jupiter/build') {
      const windowStart = Math.floor(Date.now() / 60_000) * 60_000;
      if (!await store.chargeRpcRate(`jupiter:${clientKey(req)}`, 1, 30, windowStart)) return json(res, 429, { error: 'Too many quotes; wait a moment.' });
      const input = await body(req);
      const side = input.side, mint = String(input.mint || ''), user = String(input.user || '');
      const slippageBps = Number(input.slippageBps);
      if (!['buy', 'sell'].includes(side) || !validMint(mint) || !validMint(user) || mint === WSOL) return json(res, 400, { error: 'A valid side, token and wallet are required.' });
      if (!Number.isInteger(slippageBps) || slippageBps < 10 || slippageBps > 1000) return json(res, 400, { error: 'Slippage must be between 0.1% and 10%.' });
      const amountText = String(input.amount || '');
      if (!/^\d+(\.\d+)?$/.test(amountText) || Number(amountText) <= 0) return json(res, 400, { error: 'Enter a positive amount.' });
      let decimals = (await tokenCache.read([mint]).catch(() => new Map())).get(mint)?.decimals;
      if (!Number.isInteger(decimals)) decimals = (await free.jupPrices([mint]).catch(() => new Map())).get(mint)?.decimals;
      if (!Number.isInteger(decimals)) decimals = await mintDecimals(mint);
      if (!Number.isInteger(decimals)) return json(res, 503, { error: 'Token decimals are unavailable. Try again shortly.' });
      const inputDecimals = side === 'buy' ? 9 : decimals;
      const [whole, fraction = ''] = amountText.split('.');
      if (fraction.length > inputDecimals) return json(res, 400, { error: `Use at most ${inputDecimals} decimal places.` });
      const amount = BigInt(whole) * 10n ** BigInt(inputDecimals) + BigInt((fraction + '0'.repeat(inputDecimals)).slice(0, inputDecimals) || '0');
      try {
        const attempt = async fn => { try { return await fn(); } catch (error) { if (error?.status === 400) throw error; await new Promise(done => setTimeout(done, 1500)); return fn(); } };
        const quote = await attempt(() => free.jupQuote({ inputMint: side === 'buy' ? WSOL : mint, outputMint: side === 'buy' ? mint : WSOL, amount, slippageBps }));
        if (!quote?.outAmount || quote.error) return json(res, 404, { error: 'No swap route was found for this token and amount.' });
        const blockhashRead = trackProcessOperation('jupiter-build-blockhash',()=>connection().getLatestBlockhash('confirmed'));
        blockhashRead.catch(() => {});
        const instructions = await attempt(() => free.jupSwapInstructions({ quoteResponse: quote, userPublicKey: user }));
        if (instructions?.error) return json(res, 502, { error: 'The swap route could not be prepared.' });
        const keys = (instructions.addressLookupTableAddresses || []).filter(validMint).slice(0, 8);
        const missing = keys.filter(key => !(altCache.get(key)?.expiresAt > Date.now()));
        if (missing.length) {
          const infos = await connection().getMultipleAccountsInfo(missing.map(key => new PublicKey(key)), 'confirmed');
          infos.forEach((info, index) => { if (info) altCache.set(missing[index], { expiresAt: Date.now() + 600_000,
            addresses: AddressLookupTableAccount.deserialize(info.data).addresses.map(key => key.toBase58()) }); });
        }
        if (keys.some(key => !altCache.get(key))) return json(res, 503, { error: 'Swap lookup tables are unavailable. Try again.' });
        const latest = await blockhashRead.catch(() => connection().getLatestBlockhash('confirmed'));
        return json(res, 200, { cluster: solanaCluster, side, mint, user, decimals, amount: amount.toString(), slippageBps,
          quote: { inAmount: quote.inAmount, outAmount: quote.outAmount, otherAmountThreshold: quote.otherAmountThreshold, priceImpactPct: quote.priceImpactPct,
            routes: (quote.routePlan || []).map(step => step?.swapInfo?.label).filter(Boolean).slice(0, 6) },
          instructions: { computeBudgetInstructions: instructions.computeBudgetInstructions || [], setupInstructions: instructions.setupInstructions || [],
            swapInstruction: instructions.swapInstruction, cleanupInstruction: instructions.cleanupInstruction || null, otherInstructions: instructions.otherInstructions || [] },
          lookupTables: keys.map(key => ({ key, addresses: altCache.get(key).addresses })), blockhash: latest.blockhash, lastValidBlockHeight: latest.lastValidBlockHeight });
      } catch (error) {
        if (error?.status === 400) {
          console.warn(JSON.stringify({ event: 'jupiter_no_route', side, mint, amount: amount.toString(), message: String(error?.message || error).slice(0, 240) }));
          if (/TOKEN_NOT_TRADABLE/.test(String(error?.message))) return json(res, 422, { code: 'TOKEN_NOT_TRADABLE',
            error: 'Jupiter does not route this token (it is marked not tradable, often because of transfer restrictions), so it cannot be traded here. Nothing was signed.' });
          return json(res, 404, { error: 'No swap route was found for this token and amount.' });
        }
        console.warn(JSON.stringify({ event: 'jupiter_build_failed', side, mint, message: String(error?.message || error).slice(0, 240) }));
        return json(res, 503, { error: 'Swap routing is temporarily unavailable. Try again shortly.' });
      }
    }
    return false;
  };
  function stop(){maintenance.stop();stopLedgerHints();}
  handle.close=stop;
  return Object.defineProperties(handle,{stop:{value:stop},drain:{value:maintenance.drain}});
}
export { dexMarketActivity };
