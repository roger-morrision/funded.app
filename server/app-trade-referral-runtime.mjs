import { createTradeReferralPolicy } from '../app-trade-referrals.js';
import { serviceFeeSnapshot } from './service-fees.mjs';
import { createReceiptRpcConnection } from './receipt-rpc-connection.mjs';
import { createAppTradeReferralService } from './app-trade-referral-service.mjs';
import { createAppTradeReferralRoutes } from './routes/app-trade-referrals.mjs';
import { createAppTradeReferralBackfill } from './app-trade-referral-backfill.mjs';
import {privateTradeReferral} from './custody-trade-referrals.mjs';
import {selectDevnetGenerationAdmission} from './devnet-generation-admission.mjs';

export function createAppTradeReferralRuntime({ store, solanaCluster, solanaRpcUrl, referralPayoutKeypair,
  body, respond, referralSession, clientKey, env = process.env,
  connectionFactory = createReceiptRpcConnection,generation }) {
  const requested = env.FUNDED_APP_TRADE_REFERRALS_ENABLED === 'true';
  if (requested && solanaCluster !== 'devnet') throw Error('App trading-fee referrals are Devnet-only until separately reviewed.');
  const enabled = requested && solanaCluster === 'devnet';
  let connection;
  const rpc = () => connection ||= connectionFactory(solanaRpcUrl, 'finalized');
  const readPolicy = async () => {
    const state = await store.read(), published = state.adminSettings?.protocolFeePolicy;
    if (!published || !Number.isSafeInteger(published.revision) || published.revision <= 0)
      throw Error('Published creator-fee referral rates are required before trading referrals can start.');
    return { ...published, tradeBps: serviceFeeSnapshot(state).policy.tradeBps };
  };
  const service = solanaCluster === 'devnet' ? createAppTradeReferralService({ store, connection: rpc, cluster: solanaCluster,
    treasury: () => env.FUNDED_TRADE_FEE_OWNER, referralSigner: referralPayoutKeypair, readPolicy,generation }) : null;
  const route = service ? createAppTradeReferralRoutes({ service, referralSession, body, respond,
    env, cluster: solanaCluster, store, clientKey }) : null;
  const worker = createAppTradeReferralBackfill({ store, connection: rpc, service, cluster: solanaCluster, enabled: Boolean(service)&&!selectDevnetGenerationAdmission(generation),generation });
  return {
    enabled, service,
    async configuration() {
      const selected=selectDevnetGenerationAdmission(generation);if(selected){
        selected.assertStoreBindings({store});await selected.assertReleaseCurrent();
        if(enabled)return privateTradeReferral({generation:selected,store,action:'config'});
        return {enabled:false,ready:false,claimsEnabled:false,financialAdmission:false,reason:'Generation financial source permits are unavailable.'};
      }
      if (!enabled) {
        const saved = solanaCluster === 'devnet' ? await store.read() : {};
        const claimsEnabled = Object.keys(saved.appTradeReferralReceipts || {}).length > 0
          || Object.values(saved.appTradeReferralQuotes || {}).some(quote => quote.cluster === solanaCluster && quote.upline?.length);
        return { enabled: false, ready: false, claimsEnabled };
      }
      const ready = await service.readiness();
      if (!ready.ready) return { enabled: true, claimsEnabled: true, ...ready };
      const active = await readPolicy();
      return { enabled: true, claimsEnabled: true, ...ready, policy: createTradeReferralPolicy(active.split), policyRevision: active.revision };
    },
    async protectedSources() {
      if (solanaCluster !== 'devnet') return [];
      const state = await store.read(), pools = new Set();
      for (const quote of Object.values(state.appTradeReferralQuotes || {}))
        if (quote.cluster === solanaCluster && quote.upline?.length && quote.referralVault) pools.add(quote.referralVault);
      for (const receipt of Object.values(state.appTradeReferralReceipts || {}))
        if (receipt.quote?.cluster === solanaCluster && receipt.quote.referralVault) pools.add(receipt.quote.referralVault);
      if (enabled&&!selectDevnetGenerationAdmission(generation)) { try { const key = referralPayoutKeypair()?.publicKey; if (key) pools.add(key.toBase58()); } catch {} }
      return [...pools];
    },
    async handle(req, res, url) {
      if (!url.pathname.startsWith('/api/trade-referrals/')) return false;
      if(selectDevnetGenerationAdmission(generation)){
        respond(res,503,{error:'Private wallet identity and trade fee verification are required.'});return true;
      }
      if (!enabled && url.pathname === '/api/trade-referrals/quote') {
        respond(res, 503, { error: 'New app trading-fee referral quotes are disabled.' }); return true;
      }
      if (route) return route(req, res, url);
      respond(res, 503, { error: 'App trading-fee referrals are not enabled on this deployment.' }); return true;
    },
    start() { if (env.FUNDED_API_ONLY !== 'true') worker.start(); },
    stop: worker.stop, drain:worker.drain, tick: worker.tick,
  };
}
