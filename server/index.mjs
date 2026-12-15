import './process-startup.mjs';
import {captureDevnetAppSelection,assertDevnetAppSelectionCurrent} from './devnet-app-selection.mjs';
import {loadDevnetGenerationPolicy} from './devnet-generation-policy.mjs';
import {initializeDevnetGeneration} from './devnet-generation-admission.mjs';
import {primaryRichRuntime} from './primary-rich.mjs';
import {publicState} from './public-state.mjs';
import {createCommunityNameRoutes} from './routes/community-names.mjs';
import {createAgencyProgressReader} from './agency-progress.mjs';
import { createPublicTradeSharingRoutes } from './routes/public-trade-sharing.mjs';
import {deploymentCluster,mainnetMutationBlocked} from './network-write-policy.mjs';
import {startApplicationServices} from './application-services.mjs';
import {createMainnetLaunchApplication} from './routes/mainnet-launch.mjs';
import {createAppTradeReferralRuntime} from './app-trade-referral-runtime.mjs';
import {publicPostAllowed} from './public-post-policy.mjs';
import { createLaunchSupportRoutes } from './routes/launch-support.mjs';
import { createReferralActivityRoutes } from './routes/referral-activity.mjs';
import { createServiceStatusRoutes } from './routes/service-status.mjs';
import { loadServerEnvironment } from './environment.mjs';
import { createDailyBonusRuntime } from './daily-bonus-runtime.mjs';
import { createFeeRouterService } from './fee-router-service.mjs';
import { createPageDelivery } from './page-delivery.mjs';
import { createDiscoveryRoutes } from './routes/discovery.mjs';
import { createMainnetMarketRoutes } from './routes/mainnet-market.mjs';
import { createPairRoutes, pairLaunchEnabled } from './routes/pairs.mjs';
import { createMarketDataServices } from './mainnet-market-wiring.mjs';
import { createLaunchQuoteRoutes } from './routes/launch-quotes.mjs';
import { createDevnetMetadataRoutes } from './routes/devnet-metadata.mjs';
import { createRewardStatusRoutes } from './routes/reward-status.mjs';
import { createSolanaRpcProxy } from './rpc-proxy.mjs';
import { createMarketProviders, normalizePumpToken } from './market-providers.mjs';
import { createLaunchTierPricing } from './launch-tier-pricing.mjs';
import { createXIdentityRoutes } from './routes/x-identity.mjs';
import { createXWebhookRoutes } from './routes/x-webhook.mjs';
import { createCreatorFeesRoutes } from './routes/creator-fees.mjs';
import { createV3Routes } from './routes/v3-routes.mjs';
import { createAdminRoutes, publicFeePolicy } from './routes/admin.mjs';
import { publicWalletSignedV3Post } from './v3-public-post-paths.mjs';
import { createKeeperCollectionRoutes } from './routes/keeper-collection.mjs';
import { createListingPaymentsRoutes } from './routes/listing-payments.mjs';
import { createAdminJwt } from './admin-jwt.mjs';
import { createLaunchRegistrationRoutes } from './routes/launch-registration.mjs';import { createV3LaunchConfig } from './v3-launch-config.mjs';
import { v3XCapability } from './v3-x-capability.mjs';
import { createRewardXReadiness } from './reward-x-readiness.mjs';
import { createPublicReportsRoutes } from './routes/public-reports.mjs';
import { createQuoteAssetsRoutes } from './routes/quote-assets.mjs';
import { createDirectoryRoutes } from './routes/directory.mjs';
import { createTokenMarketRoutes } from './routes/token-market.mjs';
import { createDevWalletRoutes } from './routes/dev-wallet.mjs';
import { createLaunchProtectionRoutes } from './routes/launch-protection.mjs';
import { createBoostRoutes } from './routes/boost.mjs';
import { createAirdropsRoutes } from './routes/airdrops.mjs';
import {createProjectUpdateRoutes} from './routes/project-updates.mjs';
import { createMarketingAgencyEligibleRoutes } from './routes/marketing-agency-eligible.mjs';
import { createTokenChatRoutes } from './routes/token-chat.mjs';
import { createCalloutRoutes, createCalloutFeed } from './routes/callouts.mjs';
import {createCalloutPurchaseReader} from './callout-purchase.mjs';
import { createCalloutMarketReader, createHolderShareReader, withIndexedCalloutCaps } from './callout-market.mjs';
import { createCommunityTradeReader } from './community-trade-metrics.mjs';
import { createReferralIdentityRoutes } from './routes/referral-identity.mjs';
import { applyHttpPolicy, invalidRequest, publicError, transientDependencyCode } from './http-policy.mjs';
import { readJsonBody } from './request-body.mjs';
import { createSolUsdQuoteReader } from './price-quote.mjs';
import { createDisplaySolUsdQuoteReader } from './display-sol-usd-quote.mjs';
import { createAutomaticRewardStore } from './automatic-reward-store.mjs';
import { DEVNET_GENESIS_HASH } from './automatic-reward-chain.mjs';
import { createCommunityClaimRuntime } from './community-claim-runtime.mjs';
import { SharedRpcConnection } from './rpc-connection.mjs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { isIP } from 'node:net';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { Connection, Keypair, PublicKey, clusterApiUrl } from '@solana/web3.js';
import { createReferralCode } from '../referral-program.js';
import { createStore } from './store.mjs';
import {ownProcessStore} from './process-store-ownership.mjs';
import { rewardLedgerPath } from './reward-ledger-path.mjs';
import {createAppProductMetrics} from './app-product-metrics.mjs';
import { createCreatorSupportHandler } from './creator-support.mjs';
import { createWatchlistHandler } from './watchlists.mjs';
import { CREATOR_SUPPORT_VERSION } from '../creator-support-model.js';
import { createXAuth, cookieValue, allowedAuthOrigin, callbackUrlFor, SESSION_SECONDS } from './x-auth.mjs';
import { createMobileWalletRelay } from './mobile-wallet-relay.mjs';
import { createReceiptEvidenceReader } from './receipt-service.mjs';
import { createReceiptRpcConnection } from './receipt-rpc-connection.mjs';
import { createPaymentHistoryReader } from './payment-history.mjs';
import { verifyPumpLaunch } from './launch-verification.mjs';
import { normalizeDevnetMetadataOrigin, DEVNET_METADATA_ORIGIN } from '../devnet-metadata.js';
import { createTokenChatSessions } from './token-chat-session.mjs';
import { createXUserResolver } from './x-user-lookup.mjs';
import {createAppWalletReferralAuth} from './app-wallet-referral-auth.mjs';
import {createAppCustodyRuntime} from './app-custody-runtime.mjs';
const appSelection=captureDevnetAppSelection(),{custodyAPI}=appSelection;
const generationPolicy=await loadDevnetGenerationPolicy();
loadServerEnvironment();
assertDevnetAppSelectionCurrent(appSelection);
const solanaCluster = deploymentCluster(process.env);
const port = Number(process.env.PORT || 8787);
const host = String(process.env.HOST || '127.0.0.1');
const staticRoot = resolve(process.cwd(), 'dist');
const storePath = process.env.FUNDED_STORE_PATH || resolve(process.cwd(), 'data', 'funded-store.json');
const automaticRewardStore = createAutomaticRewardStore(rewardLedgerPath());
// Explicit test/worker store paths must take precedence over the local database
// profile so isolated fixtures cannot accidentally write to the shared database.
const databaseUrl = process.env.FUNDED_STORE_PATH ? '' : process.env.DATABASE_URL;
if (process.env.NODE_ENV === 'production' && !databaseUrl) throw new Error('DATABASE_URL is required in production.');
if (process.env.NODE_ENV === 'production' && !String(process.env.FUNDED_API_TOKEN || '').trim()) throw new Error('FUNDED_API_TOKEN is required in production.');
const store = ownProcessStore(createStore(storePath, databaseUrl,generationPolicy?{policy:generationPolicy,env:process.env}:{}));
const maxBodyBytes = 1_000_000;
const devnetMetadataOrigin = normalizeDevnetMetadataOrigin(process.env.DEVNET_METADATA_ORIGIN || DEVNET_METADATA_ORIGIN);
const birdeyeApiKey = String(process.env.BIRDEYE_API_KEY || '').trim();
const birdeyeBaseUrl = String(process.env.BIRDEYE_API_URL || 'https://public-api.birdeye.so').replace(/\/+$/, '');
const birdeyeChain = String(process.env.BIRDEYE_CHAIN || 'solana').trim();
const birdeyeTimeoutMs = 10_000;
const pumpApiUrl = String(process.env.PUMP_API_URL || 'https://frontend-api-v3.pump.fun').replace(/\/+$/, '');
const {solanaRpcUrl,fundedTokenMint,fundedSwapPool,getPrimaryRich}=primaryRichRuntime(process.env,solanaCluster);
const generationAdmission=await initializeDevnetGeneration({policy:generationPolicy,env:process.env,store,rewardStore:automaticRewardStore,
  connection:generationPolicy?new Connection(solanaRpcUrl,'finalized'):null});
const rpcMethods = new Set(['getAccountInfo', 'getMultipleAccounts', 'getBalance', 'getSlot', 'getGenesisHash', 'getTokenSupply', 'getTokenLargestAccounts', 'getTokenAccountsByOwner', 'getTokenAccountBalance', 'getSignaturesForAddress', 'getTransaction', 'getLatestBlockhash', 'getBlockHeight', 'isBlockhashValid', 'getSignatureStatuses', 'getFeeForMessage', 'getMinimumBalanceForRentExemption', 'getRecentPrioritizationFees', 'simulateTransaction', 'sendTransaction']);
const publicPostPaths = new Set(['/api/rewards/preview', '/api/anti-sniper/analyze', '/api/referrals/registration/prepare', '/api/referrals/registration/verify', '/api/referrals/attribution/prepare', '/api/referrals/attribution/verify', '/api/referrals/session/prepare', '/api/referrals/session/verify', '/api/referrals/session/logout', '/api/referrals/session/combined/prepare', '/api/referrals/session/combined/verify', '/api/launches', '/api/listings', '/api/burn-receipts', '/api/devnet-metadata', '/api/token-metadata']);
publicPostPaths.add('/api/airdrops/reserves/receipt');
publicPostPaths.add('/api/x/logout'); // Cookie-authenticated, with an exact-origin check.
publicPostPaths.add('/api/x/webhook'); // X-signed, verified by handleXWebhookRoutes via HMAC.
publicPostPaths.add('/api/shares/visit');
publicPostPaths.add('/api/boosts/quote');
publicPostPaths.add('/api/boosts/confirm');
publicPostPaths.add('/api/boosts/prepare');
publicPostPaths.add('/api/referral-claims/prepare'); // Removed claims action: answers 410 from the V3 router without auth.
publicPostPaths.add('/api/launch-tier-quote');
publicPostPaths.add('/api/launch-router-cosign'); // Message-bound: the server signs only the reviewed router initialization.
publicPostPaths.add('/api/launch-service-quote');
publicPostPaths.add('/api/listings/quote'); publicPostPaths.add('/api/listings/admin'); publicPostPaths.add('/api/boosts/admin');
publicPostPaths.add('/api/x-public-trade-shares/challenge');
publicPostPaths.add('/api/x-public-trade-shares/consent');
publicPostPaths.add('/api/trades/finalized');
publicPostPaths.add('/api/trade/jupiter/build'); publicPostPaths.add('/api/client-errors'); publicPostPaths.add('/api/pair-launch/record');

// Admin authentication (JWT in an HttpOnly cookie) shared by every admin API.
const adminJwt = createAdminJwt({ cluster: solanaCluster, store });
const boostPurchasesEnabled = String(process.env.FUNDED_BOOST_ENABLED || '').toLowerCase() === 'true';
const devnetTestMode = solanaCluster === 'devnet' && process.env.DEVNET_TEST_MODE === 'true';
const devMode = process.env.NODE_ENV !== 'production' && solanaCluster === 'devnet' && String(process.env.DEV_MODE || '').toLowerCase() === 'true';
const devWalletRoles = { creator: 'SOLANA_DEVNET_CREATOR_SECRET_KEY', referrer: 'SOLANA_DEVNET_REFERRER_SECRET_KEY', claimant: 'SOLANA_DEVNET_CLAIMANT_SECRET_KEY' };
function devWalletKeypair() {
  if (!devMode) return null;
  const role = String(process.env.DEV_WALLET_ROLE || 'creator').trim().toLowerCase();
  const encoded = String(process.env[devWalletRoles[role]] || '').trim();
  if (!encoded) return null;
  try { return { role, keypair: Keypair.fromSecretKey(bs58.decode(encoded)) }; } catch { return null; }
}
if (process.env.RPC_ALLOW_EXPENSIVE_METHODS === 'true') rpcMethods.add('getProgramAccounts');
if (devnetTestMode && process.env.RPC_ALLOW_AIRDROP === 'true') rpcMethods.add('requestAirdrop');
const xAuth = createXAuth(store);
const {referralAuth,walletReferralClient}=createAppWalletReferralAuth({store,generation:generationAdmission,policy:generationPolicy});
const appCustody=custodyAPI?createAppCustodyRuntime({store,generation:generationAdmission,walletReferralClient,referralAuth,body,respond:json}):null;
const mobileWalletRelay = createMobileWalletRelay({
  appOrigin: new URL(process.env.PUBLIC_APP_URL || `http://127.0.0.1:${port}`).origin,
  getLatestBlockhash: () => new Connection(solanaRpcUrl, 'confirmed').getLatestBlockhash('confirmed'),
  getFinalizedTransaction: signature => new Connection(solanaRpcUrl, 'finalized').getParsedTransaction(signature, { commitment:'finalized', maxSupportedTransactionVersion:1 }),
});

const readProviderSolUsdQuote = createSolUsdQuoteReader();
let configuredQuoteAssets = [];
const tokenChatSessions = createTokenChatSessions(store, { cluster: solanaCluster });
try { configuredQuoteAssets = JSON.parse(process.env.FUNDED_QUOTE_ASSETS_JSON || '[]'); } catch { configuredQuoteAssets = []; }

function json(res, status, body) { const encoded = JSON.stringify(body); res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': process.env.CORS_ORIGIN || '*' }); res.end(encoded); }
async function readSolUsdQuote() {
  return readProviderSolUsdQuote(process.env.SOL_USD_PRICE || process.env.SOLANA_USD_PRICE);
}
const readDisplaySolUsdQuote=createDisplaySolUsdQuoteReader({readPrimary:readSolUsdQuote});
function id(prefix) { return `${prefix}_${Date.now()}_${randomBytes(8).toString('hex')}`; }
function clientKey(req) {
  const remote = req.socket.remoteAddress || 'local';
  // Enable only when a trusted edge overwrites this header and direct public
  // access to the API is blocked (as in the bundled tunnel deployment).
  if (process.env.TRUST_PROXY === 'true') {
    const forwarded = String(req.headers['cf-connecting-ip'] || '').trim();
    if (isIP(forwarded)) return forwarded;
  }
  return remote;
}
async function body(req) {
  return readJsonBody(req, { maxBytes: ['/api/devnet-metadata','/api/token-metadata'].includes(req.url?.split('?')[0]) ? 2_000_000 : maxBodyBytes });
}
function route(path, method, pattern) { const match = path.match(pattern); return match && match[1] && method ? match[1] : null; }

function authorized(req) {
  const token = String(process.env.FUNDED_API_TOKEN || '').trim();
  if (!token) return false;
  const expected = Buffer.from(`Bearer ${token}`);
  const actual = Buffer.from(String(req.headers.authorization || ''));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
function requireAuthorized(req, res) { if (authorized(req)) return true; json(res, 401, { error: 'Keeper/indexer API authorization is required.' }); return false; }
// Retired public claim paths reach the V3 router's 410 guard without an auth
// challenge; no legacy write handler is registered below it.
const publicPost=path=>appCustody?.publicPost(path)||publicPostAllowed(path,{paths:publicPostPaths,walletSignedV3:publicWalletSignedV3Post});
function localDevWalletRequest(req, path) {
  if (!devMode || !/^\/api\/dev-wallet\/sign-(?:transaction|message)$/.test(path)) return false;
  try {
    const origin = new URL(String(req.headers.origin || ''));
    const hostname = new URL(`http://${req.headers.host || ''}`).hostname;
    // A localhost-only Docker port reaches Node through the Docker bridge, so
    // req.socket.remoteAddress is not loopback. Require both the browser origin
    // and requested host to be local instead; public/tunnel hosts still fail.
    return origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname)
      && ['localhost', '127.0.0.1'].includes(hostname);
  } catch { return false; }
}
function walletKey(value) {
  try { return new PublicKey(String(value || '').trim()).toBase58(); }
  catch { throw invalidRequest('A valid Solana wallet is required.'); }
}
function walletSignature(value) {
  try {
    if (typeof value !== 'string' || value.length > 100) throw new Error();
    const signature = bs58.decode(value);
    if (signature.length !== nacl.sign.signatureLength) throw new Error();
    return signature;
  } catch { throw invalidRequest('A valid wallet signature is required.'); }
}
function referralCodeFromBytes() { return createReferralCode(Uint8Array.from(randomBytes(6))); }
function referralChallengeStatement(challenge) { return `funded.app referral ${challenge.action} ${challenge.wallet} nonce ${challenge.nonce}`; }

function listingBurnAlreadyUsed(state, signature) {
  return Boolean(state.burnReceipts?.[signature]
    || Object.values(state.listings || {}).some(item => item.signature === signature)
    || Object.values(state.launches || {}).some(item => item.creatorLaunchBurn?.receipt?.signature === signature));
}

function xConfig() { return { clientId: String(process.env.X_CLIENT_ID || '').trim(), clientSecret: String(process.env.X_CLIENT_SECRET || '').trim(), callbackUrl: String(process.env.X_CALLBACK_URL || '').trim() }; }
const resolveXUser = createXUserResolver({ getBearerToken: () => process.env.X_BEARER_TOKEN });
async function xSession(req) { return xAuth.session(cookieValue(req, 'funded_x_session')); }
async function referralSession(req) { return referralAuth.session(cookieValue(req, 'funded_referral_session')); }
function requestCookieUrl(req) {
  const origin = String(req.headers.origin || '');
  if (!allowedAuthOrigin(req, process.env.CORS_ORIGIN)) throw new Error('Use the app origin for referral access.');
  return new URL('/api/referrals/session/verify', origin).href;
}
function xCallbackUrl(req) { return callbackUrlFor(req, xConfig().callbackUrl, process.env.NODE_ENV === 'production'); }
function xOAuthConfigured(req) {
  const config = xConfig();
  if (!config.clientId || !config.clientSecret) return false;
  try { xCallbackUrl(req); return true; } catch { return false; }
}
function html(res, status, title, message) { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><title>${title}</title><p>${message}</p>`); }
const {
  keeperKeypair,
  referralPayoutKeypair,
  v3AuthorityKeypair,
  v3RouterConfig,
  launchPolicyConfig,
  collectPumpCreatorFees,
} = createFeeRouterService({ store, solanaCluster, solanaRpcUrl, fundedTokenMint, devnetTestMode, xConfig, resolveXUser,generation:generationAdmission });
const appTradeReferrals=createAppTradeReferralRuntime({store,solanaCluster,solanaRpcUrl,referralPayoutKeypair,body,respond:json,referralSession,clientKey,generation:generationAdmission});
const readReceiptEvidence = createReceiptEvidenceReader({ store, cluster: solanaCluster,
  connectionFactory: () => createReceiptRpcConnection(solanaRpcUrl, 'confirmed'),
  officialGenesis: () => solanaCluster === 'devnet' ? Promise.resolve(DEVNET_GENESIS_HASH) : new Connection(clusterApiUrl(solanaCluster), 'confirmed').getGenesisHash() });
const readFinalizedEvidence = createReceiptEvidenceReader({ store, cluster: solanaCluster, commitment:'finalized',
  connectionFactory: () => createReceiptRpcConnection(solanaRpcUrl, 'finalized'),
  officialGenesis: () => solanaCluster === 'devnet' ? Promise.resolve(DEVNET_GENESIS_HASH) : new Connection(clusterApiUrl(solanaCluster), 'finalized').getGenesisHash() });
const communityClaimService=createCommunityClaimRuntime({store,automaticRewardStore,solanaCluster,solanaRpcUrl,
  getPrimaryRich,v3AuthorityKeypair});
const readPaymentHistory = createPaymentHistoryReader({ rewardsStore:automaticRewardStore, store,
  connectionFactory:() => createReceiptRpcConnection(solanaRpcUrl, 'finalized'), cluster:solanaCluster,
  officialGenesis:() => solanaCluster === 'devnet' ? Promise.resolve(DEVNET_GENESIS_HASH) : new Connection(clusterApiUrl(solanaCluster), 'finalized').getGenesisHash() });
// Build the payout history once at start so the first visitor is not kept waiting.
void readPaymentHistory().catch(() => {});

const handleWatchlist = createWatchlistHandler({ store, cluster: solanaCluster, getSession: xSession, getWalletSession: referralSession });
const handleCreatorSupport = createCreatorSupportHandler({ store, cluster: solanaCluster, getSession: xSession, readEvidence: readReceiptEvidence, readFinalizedEvidence, requireAuthorized,
  capabilities: async () => ({ version: CREATOR_SUPPORT_VERSION, build: process.env.FUNDED_BUILD_ID || CREATOR_SUPPORT_VERSION,
    cluster: solanaCluster, creatorPages: true, creatorIdentity: Boolean(process.env.X_CLIENT_ID && process.env.X_CLIENT_SECRET),
    sessions: { storage: databaseUrl ? 'postgresql' : 'local-file-single-process', absoluteLifetimeSeconds: SESSION_SECONDS },
    creatorDirectory: { storage: databaseUrl ? 'postgresql-projection' : 'local-file', cursorPagination: true },
    xPayouts: v3XCapability({ cluster:solanaCluster, launch:await v3LaunchConfig(),
      enabled:process.env.FUNDED_V3_X_CLAIMS_ENABLED === 'true',
      oauthConfigured:xOAuthConfigured({ headers:{ host:'richpad.fun' } }),
      lookupConfigured:Boolean(String(process.env.X_BEARER_TOKEN || '').trim()),
      lookupError:resolveXUser.health() }),
    gifts: { enabled: false, reason: 'No approved gifting provider or delivery-receipt integration is configured.' } }) });

const {handle:handleProductMetrics,lifecycle:productMetrics}=createAppProductMetrics({databaseUrl,store,
  connection:new Connection(solanaRpcUrl,'finalized'),cluster:solanaCluster,programId:process.env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,
  expectedProgramDataSha256:process.env.FUNDED_V3_PROGRAM_DATA_SHA256,
  origin:process.env.PUBLIC_APP_URL || process.env.CORS_ORIGIN || '',authorized,
  charge:req=>store.chargeRpcRate(`journey:${clientKey(req)}`,1,30,Math.floor(Date.now()/60000)*60000),
  readPaymentHistory,readRewards:()=>automaticRewardStore.read().catch(()=>null)});
const handleBoostRoutes = createBoostRoutes({
  store, solanaCluster, boostPurchasesEnabled, clientKey, body, readSolUsdQuote, id, solanaRpcUrl, respond: json, adminJwt,
});
const { handle: handleAirdropsRoutes, invalidateReserveCache } = createAirdropsRoutes({
  solanaCluster, solanaRpcUrl, store, automaticRewardStore, fundedTokenMint, clientKey, body,
  requireAuthorized, communityClaimService, v3AuthorityKeypair, respond: json,
});
let calloutConnection = null;
const readPumpCalloutMarketCaps = createCalloutMarketReader({ getConnection: () => calloutConnection ||= new Connection(solanaRpcUrl, 'confirmed') });
const readCalloutMarketCaps = withIndexedCalloutCaps(readPumpCalloutMarketCaps, { solanaCluster, readDex: mints => freeMarketData.dexTokens(mints), readSolUsd: () => readSolUsdQuote() });
const readCalloutFeed = createCalloutFeed({ store, readMarketCaps: readCalloutMarketCaps });
const handleCommunityNames=createCommunityNameRoutes({store,respond:json});
const readAgencyProgress=createAgencyProgressReader({connection:new SharedRpcConnection(solanaRpcUrl,'finalized'),readMarketCaps:readCalloutMarketCaps,readSolUsd:readSolUsdQuote});
const handleProjectUpdates=createProjectUpdateRoutes({store,body,referralSession,cluster:solanaCluster,respond:json});
const handleTokenChatRoutes = createTokenChatRoutes({
  readPurchase:createCalloutPurchaseReader({getConnection:()=>calloutConnection ||= new Connection(solanaRpcUrl,'finalized'),cluster:solanaCluster}),
  readTradeMetrics:createCommunityTradeReader({rpcUrl:solanaRpcUrl,cluster:solanaCluster,readMarketCaps:readCalloutMarketCaps}),
  readCalloutFeed, body, walletKey, store, clientKey, tokenChatSessions, referralSession, requireAuthorized, respond: json, readMarketCaps: readCalloutMarketCaps,
  readHolderShare: createHolderShareReader({ getConnection: () => calloutConnection ||= new Connection(solanaRpcUrl, 'confirmed') }),
});
const handleCalloutRoutes = createCalloutRoutes({ readFeed: readCalloutFeed, respond: json });
const handleReferralIdentityRoutes = createReferralIdentityRoutes({
  referralSession, body, walletKey, referralAuth, requestCookieUrl, store, id, referralChallengeStatement, walletSignature, referralCodeFromBytes, respond: json, adminJwt, solanaCluster,
});
const handlePublicReportsRoutes = createPublicReportsRoutes({
  getPrimaryRich,
  publicState, store, readReceiptEvidence, readPaymentHistory, automaticRewardStore, readFinalizedEvidence, solanaCluster, databaseUrl, analyticsDeadlineMs:12_000, respond: json,
});
const handleQuoteAssetsRoutes = createQuoteAssetsRoutes({
  configuredQuoteAssets, solanaRpcUrl, solanaCluster, respond: json,
});
const handleDirectoryRoutes = createDirectoryRoutes({
  getPrimaryRich, store, solanaCluster, route, fundedTokenMint, currentLaunchTierPricing: () => currentLaunchTierPricing(), solanaRpcUrl, walletKey, respond: json,
});
const dailyBonusRuntime = createDailyBonusRuntime({ store, rewardStore:automaticRewardStore,
  solanaCluster, solanaRpcUrl, v3AuthorityKeypair });
const handleLaunchProtectionRoutes=createLaunchProtectionRoutes({store,solanaCluster,solanaRpcUrl,clientKey,respond:json});
const { fetchBirdeye, fetchPump } = createMarketProviders({ birdeyeApiKey, birdeyeBaseUrl, birdeyeChain, birdeyeTimeoutMs, pumpApiUrl });
const { freeMarketData, tokenCache, readBirdeyeMarket, readMarketFallback } = createMarketDataServices({ fetchBirdeye, solanaCluster });
const handleTokenMarketRoutes = createTokenMarketRoutes({
  getPrimaryRich,
  route, store, clientKey, solanaRpcUrl, solanaCluster, respond: json,
  readMarketFallback,
});

const handlePairRoutes = createPairRoutes({ solanaCluster, solanaRpcUrl, store, body, respond: json,generation:generationAdmission });
const handleMainnetMarketRoutes = createMainnetMarketRoutes({ solanaCluster, solanaRpcUrl, free: freeMarketData, tokenCache, fetchBirdeye,
  readMarketFallback: readBirdeyeMarket, store, clientKey, body, respond: json });
const { proxySolanaRpc } = createSolanaRpcProxy({ store, solanaRpcUrl, solanaCluster, body, authorized, clientKey, json, rpcMethods });
const { currentLaunchTierPricing } = createLaunchTierPricing({ getPrimaryRich,solanaCluster, fundedTokenMint, fundedSwapPool, solanaRpcUrl, readSolUsdQuote, readIndexedPriceUsd: mint => freeMarketData.jupPrices([mint]).then(m => m.get(mint)?.priceUsd) });

const handleKeeperCollectionRoutes = createKeeperCollectionRoutes({
  requireAuthorized, body, fetchPump, normalizePumpToken, store, solanaCluster, collectPumpCreatorFees, solanaRpcUrl, respond: json,
});
const handleListingPaymentsRoutes = createListingPaymentsRoutes({
  getPrimaryRich, body, fundedTokenMint, walletKey, store, solanaCluster, solanaRpcUrl, listingBurnAlreadyUsed,
  currentLaunchTierPricing, clientKey, id, respond: json, adminJwt,
});
const v3LaunchConfig = createV3LaunchConfig({ solanaCluster, solanaRpcUrl,
  automaticRewardStore, v3AuthorityKeypair, store, generationAdmission });
const handleLaunchRegistrationRoutes = createLaunchRegistrationRoutes({
  solanaCluster, body, store, automaticRewardStore, resolveXUser, fundedTokenMint, solanaRpcUrl, walletSignature, v3AuthorityKeypair, id, invalidateReserveCache, respond: json,
  v3LaunchConfig,generation:generationAdmission,
});
const handleXIdentityRoutes = createXIdentityRoutes({
  xConfig, store, clientKey, xOAuthConfigured, xCallbackUrl, xAuth, html, xSession, resolveXUser, solanaCluster, v3LaunchConfig, respond: json,
});
const handleXWebhookRoutes = createXWebhookRoutes({
  consumerSecret: () => process.env.X_POST_API_SECRET, respond: json,
});
const handleCreatorFeesRoutes = createCreatorFeesRoutes({
  store, solanaCluster, route, solanaRpcUrl, databaseUrl, respond: json,
});
const handleV3Routes = createV3Routes({
  pairedRecovery:appCustody?.pairedRecovery,pairedApp:appCustody?.pairedApp,
  body, store, rewardStore:automaticRewardStore, xSession, referralSession, walletSignature,clientKey,requireAuthorized,
  solanaCluster, solanaRpcUrl, v3AuthorityKeypair, respond:json,
});
const handleAdminRoutes = createAdminRoutes({ store, body, respond:json, solanaCluster,
  solanaRpcUrl, keeperKeypair, referralPayoutKeypair, v3AuthorityKeypair, dailyBonusRuntime,automaticRewardStore, adminJwt,protectedSources:appTradeReferrals.protectedSources });

const handleDiscoveryRoutes = createDiscoveryRoutes({
  store, solanaCluster, solanaRpcUrl, birdeyeChain, fetchBirdeye, fetchPump, clientKey, respond: json, tokenCache, freeMarketData,
  warmMarketActivity: mints => handleTokenMarketRoutes.warmMarketActivity(mints),
});
const handleLaunchQuoteRoutes = createLaunchQuoteRoutes({
  getPrimaryRich, store, solanaCluster, body, clientKey, currentLaunchTierPricing, fundedTokenMint, id, respond: json,tradeReferralConfiguration:appTradeReferrals.configuration,generation:generationAdmission,
});
const handleDevnetMetadataRoutes = createDevnetMetadataRoutes({store,solanaCluster,solanaRpcUrl,devnetMetadataOrigin,body,respond:json,generation:generationAdmission,allowMainnetPublishing:pairLaunchEnabled({solanaCluster}),atomicLaunchEnabled:async()=>{const config=await v3LaunchConfig();return config.ready===true&&config.atomicLaunchV1?.enabled===true;}});
const handleRewardStatusRoutes = createRewardStatusRoutes({
  store, automaticRewardStore, solanaCluster, solanaRpcUrl,
  readFinalizedEvidence, clientKey, respond: json, requireAuthorized,
  readProgramReadiness:v3LaunchConfig,
  readXCapability:createRewardXReadiness({cluster:solanaCluster,
    xOAuthConfigured,resolveXUser}),
});

const { handlePublicMetadata, handlePages } = createPageDelivery({
  staticRoot, store, solanaCluster, respond: json, readTokenName: mint => tokenCache?.read([mint]).then(rows => rows.get(mint) || null).catch(() => null),
});

const { handleShareVisit, handleReferralActivity } = createReferralActivityRoutes({
  store, body, clientKey, walletKey, referralSession, respond: json,custodyRuntime:appCustody,
});
const serviceStatusLifecycle = createServiceStatusRoutes({
  store, solanaCluster, solanaRpcUrl, automaticRewardStore, launchPolicyConfig,
  keeperKeypair, v3RouterConfig, birdeyeApiKey, pumpApiUrl, xOAuthConfigured,
  readSolUsdQuote, readDisplaySolUsdQuote, requireAuthorized, respond: json,
});
const {handleServiceStatus,handleOperationsStatus,handleKeeperStatus}=serviceStatusLifecycle;

const handleDevWalletRoutes = createDevWalletRoutes({ devMode, devWalletKeypair, body, respond: json });
const handlePublicTradeSharing = createPublicTradeSharingRoutes({ store, solanaCluster, solanaRpcUrl, clientKey, respond: json });
const { handleLaunchPreview, handleLaunchSupport } = createLaunchSupportRoutes({ store, body, id, respond: json });
const mainnetLaunch=createMainnetLaunchApplication({cluster:solanaCluster,env:process.env,solanaRpcUrl,referralSession,body,respond:json});

async function handle(req, res) {
  const requestId = applyHttpPolicy(req, res);
  let url;
  try {
  // Routing does not depend on the untrusted Host header being a valid URL.
  try { url = new URL(req.url, 'http://localhost'); }
  catch { throw invalidRequest('Invalid request URL.'); }
  if(mainnetMutationBlocked(solanaCluster,req.method,url.pathname))return json(res,403,{error:'Mainnet is read-only until the financial release is verified.'});
  const metadataHost = ['metadata.richpad.fun', 'metadata.funded.vip'].includes(String(req.headers.host || '').split(':')[0].toLowerCase());
  if (metadataHost && (req.method !== 'GET' || !/^\/(?:devnet-metadata|devnet-images|devnet-banners)\/[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(url.pathname) && url.pathname !== '/default.svg')) return json(res, 404, { error: 'Not found.' });
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': process.env.CORS_ORIGIN || '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type, solana-client, authorization, x-token-chat-session, x-creator-csrf, x-issue-token' }); return res.end(); }
    if (req.method === 'GET' && url.pathname === '/api/fee-policy') return json(res, 200, await publicFeePolicy(store));
    if (await handleAdminRoutes(req, res, url)) return;
    if (await handleProductMetrics(req,res,url)) return;
    if (await handlePublicTradeSharing(req, res, url)) return;
    if (await handleWatchlist(req, res, url)) return;
    if (await handleCreatorSupport(req, res, url)) return;
    if (req.method === 'POST' && url.pathname === '/api/mobile-wallet/relay') {
      if (!await store.chargeRpcRate(`mobile-wallet:${clientKey(req)}`, 1, 12, Math.floor(Date.now() / 60_000) * 60_000)) return json(res, 429, { error: 'Too many wallet connection requests; retry shortly.' });
    }
    if (await mobileWalletRelay.handle(req, res, url, body)) return;
    if (await handlePublicMetadata(req, res, url, metadataHost)) return;
    if (req.method === 'POST' && url.pathname !== '/api/solana/rpc') {
      if (/^\/api\/dev-wallet\/sign-(?:transaction|message)$/.test(url.pathname) && !devMode)
        return json(res, 403, { error: 'Local wallet signing is unavailable here.' });
      const cost = ['/api/launches', '/api/devnet-metadata', '/api/token-metadata', '/api/launch-router-cosign'].includes(url.pathname) ? 10 : url.pathname.startsWith('/api/referrals/') ? 5 : 1;
      const windowStart = Math.floor(Date.now() / 60_000) * 60_000;
      if (!await store.chargeRpcRate(`api:${clientKey(req)}`, cost, 120, windowStart)) return json(res, 429, { error: 'API request limit reached; retry shortly.' });
      const chatPost = req.method === 'POST' && (/^\/api\/tokens\/[^/]+\/chat(?:\/(?:report|delete|like))?$/.test(url.pathname) || /^\/api\/token-chat\/session\/(?:prepare|verify|revoke)$/.test(url.pathname));
      if (!publicPost(url.pathname) && !chatPost && !localDevWalletRequest(req, url.pathname) && !authorized(req)) return json(res, 401, { error: 'API authorization required.' });
    }
    if (req.method === 'POST' && url.pathname === '/api/solana/rpc') return await proxySolanaRpc(req, res);
    if (await appCustody?.handle(req,res,url)) return;
    if (await mainnetLaunch?.handle(req,res,url)) return;
    if (await handleBoostRoutes(req, res, url, requestId)) return;
    if (await handleDevnetMetadataRoutes(req, res, url)) return;
    if (await handleDevWalletRoutes(req, res, url)) return;
    if (await handleRewardStatusRoutes(req, res, url)) return;
    if (await dailyBonusRuntime.handle(req, res, url, { body, requireAuthorized, respond:json })) return;
    if (await handleAirdropsRoutes(req, res, url, requestId)) return;
    if (await handleServiceStatus(req, res, url)) return;
    if (await handleLaunchQuoteRoutes(req, res, url)) return;
    if (await appTradeReferrals.handle(req,res,url)) return;
    if (await handleXIdentityRoutes(req, res, url, requestId)) return;
    if (await handleXWebhookRoutes(req, res, url)) return;
    if (await handleOperationsStatus(req, res, url)) return;
    if (await handleLaunchPreview(req, res, url)) return;
    if (await handleKeeperStatus(req, res, url)) return;
    if (await handleDiscoveryRoutes(req, res, url)) return;
    if (await handleCommunityNames(req, res, url)) return;
    const handleMarketingAgencyEligible = createMarketingAgencyEligibleRoutes({ respond: json, store, readMarketCaps: readCalloutMarketCaps, readSolUsd: readSolUsdQuote });
    if (await handleMarketingAgencyEligible(req, res, url)) return;
    if(req.method==='GET'&&url.pathname==='/api/marketing-agency/progress'){
          if(solanaCluster!=='devnet')return json(res,200,{rows:[],scope:'display-only'});
          return json(res,200,{rows:await readAgencyProgress(await store.read()),scope:'display-only',cluster:'devnet'});
        }
    if (await handleProjectUpdates(req, res, url)) return;
    if (await handleTokenChatRoutes(req, res, url, requestId)) return;
    if (await handleCalloutRoutes(req, res, url)) return;
    if (await handleV3Routes(req, res, url, requestId)) return;
    if (await handleCreatorFeesRoutes(req, res, url, requestId)) return;
    if (await handleLaunchProtectionRoutes(req,res,url)) return;
    if (await handlePairRoutes(req, res, url)) return;
    if (await handleMainnetMarketRoutes(req, res, url)) return;
    if (await handleTokenMarketRoutes(req, res, url, requestId)) return;
    if (await handleKeeperCollectionRoutes(req, res, url, requestId)) return;
    if (await handleReferralIdentityRoutes(req, res, url, requestId)) return;
    if (await handleShareVisit(req, res, url)) return;
    if (await handlePublicReportsRoutes(req, res, url, requestId)) return;
    if (await handleQuoteAssetsRoutes(req, res, url, requestId)) return;
    if (await handleDirectoryRoutes(req, res, url, requestId)) return;
    if (await handleReferralActivity(req, res, url)) return;
    if (await handleLaunchSupport(req, res, url)) return;
    if (await handleListingPaymentsRoutes(req, res, url, requestId)) return;
    if (await handleLaunchRegistrationRoutes(req, res, url, requestId)) return;
    if (await handlePages(req, res, url)) return;
    return json(res, 404, { error: 'Not found.' });
  } catch (error) {
    if (res.headersSent || res.destroyed) { res.destroy(); return; }
    if (!req.complete) { res.shouldKeepAlive = false; res.setHeader('connection', 'close'); }
    const dependencyCode = transientDependencyCode(error);
    if (error?.severity || dependencyCode) {
      console.error(JSON.stringify({ event: 'dependency_failure', requestId, code: dependencyCode || 'DEPENDENCY_ERROR' }));
      return json(res, 503, { error: 'Backend dependency is temporarily unavailable.', requestId });
    }
    if (error instanceof URIError) error = Object.assign(new Error('Invalid URL encoding.'), { statusCode: 400 });
    const output = publicError(error, requestId);
    if (output.status >= 500) console.error(JSON.stringify({ event: 'request_failure', requestId, code: 'INTERNAL_ERROR', route: `${req.method} ${url?.pathname || ''}`.slice(0, 120), errorName: String(error?.name || 'Error').slice(0, 60), detail: String(error?.message || '').replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>').slice(0, 200) }));
    return json(res, output.status, output.body);
  }
}

await startApplicationServices({port,host,handle,solanaCluster,solanaRpcUrl,fundedTokenMint,getPrimaryRich,automaticRewardStore,
  v3AuthorityKeypair,keeperKeypair,referralPayoutKeypair,dailyBonusRuntime,store,appTradeReferrals,generationAdmission,
  market:handleMainnetMarketRoutes,status:serviceStatusLifecycle,discovery:handleDiscoveryRoutes,tokenCache,productMetrics,walletReferralClient,custodyClient:appCustody,mainnetLaunch});
