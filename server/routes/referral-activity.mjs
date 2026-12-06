import { normalizeReferralCode, resolveReferralNetwork } from '../../referral-program.js';
import { cleanShareSource, recordShareVisit, summarizeShareVisits } from '../share-visits.mjs';
import { allowedAuthOrigin } from '../x-auth.mjs';
import { validateInput } from '../http-policy.mjs';
import {v3ReferralEntitlement} from '../v3-referral-entitlement.mjs';
import {referralRows} from '../referral-rows.mjs';
import {referralEntitlementWindow} from '../referral-entitlement-expiry.mjs';
import {isPooledReferralMint,referralPoolBalance,referralPoolWallet} from '../v3-referral-pool.mjs';

function referralNetworkForWallet(state, wallet) {
  return resolveReferralNetwork(wallet, state.referrals.attributions, 3);
}

// Both handlers run after the entry point's shared request policy.
export function createReferralActivityRoutes({ store, body, clientKey, walletKey, referralSession, respond }) {
  const json = (...args) => { respond(...args); return true; };
  async function handleShareVisit(req, res, url) {
    if (req.method === 'POST' && url.pathname === '/api/shares/visit') {
      if (!allowedAuthOrigin(req, process.env.CORS_ORIGIN)) return json(res, 403, { error:'Visit origin is not allowed.' });
      const input = await body(req);
      const code = validateInput(() => normalizeReferralCode(input.code));
      if (!code || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(input.visitorId || ''))) return json(res, 400, { error:'A valid opt-in visit is required.' });
      const minute = Math.floor(Date.now() / 60_000) * 60_000;
      if (!await store.chargeRpcRate(`share-visit:${clientKey(req)}`, 1, 30, minute)) return json(res, 429, { error:'Visit limit reached.' });
      const recorded = await store.update(state => {
        if (!state.referrals.codes[code]) return false;
        state.shareVisits ||= {};
        recordShareVisit(state.shareVisits, { code, visitorId:input.visitorId, source:input.source });
        return true;
      });
      return recorded ? json(res, 202, { recorded:true, scope:'consented-browser-day' }) : json(res, 404, { error:'Referral code is not registered.' });
    }
    return false;
  }
  async function handleReferralActivity(req, res, url) {
    if (req.method === 'GET' && url.pathname === '/api/referral-claims') {
      let wallet;
      try { wallet = walletKey(url.searchParams.get('wallet')); } catch { return json(res, 400, { error: 'A valid wallet query parameter is required.' }); }
      const session = await referralSession(req);
      if (session?.wallet !== wallet) return json(res, 401, { error:'Approve referral dashboard access with this wallet.' });
      const state = await store.read();
      const claims = Object.values(state.v3ReferralPayouts || {})
        .filter(row => row?.recipient === wallet && row.status === 'finalized'
          && row.balanceDeltaVerified === true && row.signature
          && state.launches?.[row.mint]?.pumpFeeRoute?.scope === 'per-mint-v3')
        .map(row => ({ id:`${row.collectionSignature}:${row.level}`,
          level:row.level, amount:Number(BigInt(row.amount)) / 1_000_000_000,
          amountLamports:row.amount, asset:'SOL', status:'paid', payoutSignature:row.signature,
          mint:row.mint, collectionSignature:row.collectionSignature }));
      for(const [source,settlement] of Object.entries(state.v3Settlements||{})){
        const launch=state.launches?.[settlement.mint];
        if(settlement.status!=='finalized'||!launch?.onchainVerified||launch.cluster!=='devnet'||isPooledReferralMint(state,settlement.mint)
          ||launch.pumpFeeRoute?.scope!=='per-mint-v3'||settlement.allocationPlan?.status!=='allocated-not-funded')continue;
        for(let level=1;level<=3;level++){
          let entitlement;try{entitlement=v3ReferralEntitlement({settlement,plan:settlement.allocationPlan,level});}catch{continue;}
          if(entitlement?.recipient!==wallet||claims.some(row=>row.id===`${source}:${level}`))continue;
          const saved=state.v3ReferralPayouts?.[`${source}:${level}`];
          const window=referralEntitlementWindow({collection:state.collections?.[source]});
          claims.push({id:`${source}:${level}`,level,amountLamports:entitlement.amount,asset:'SOL',
            status:saved?.signature?'verification-pending':window.expired?'expired':'claimable',mint:settlement.mint,collectionSignature:source,
            ...(window.expiresAt?{expiresAt:window.expiresAt,expiryEnforced:window.enforced}:{})});
        }
      }
      // Pooled coins: rewards are credited from finalized vault sweeps and paid together by one claim.
      const pool=referralPoolBalance(state,wallet);
      for(const row of pool.rows)claims.push({id:row.key,level:row.level,amountLamports:row.amountLamports,asset:'SOL',status:row.status,
        pooled:true,mint:row.mint,collectionSignature:row.collectionSignature,...(row.payoutSignature?{payoutSignature:row.payoutSignature}:{}),
        ...(row.expiresAt?{expiresAt:row.expiresAt}:{})});
      const effective=Date.parse(process.env.FUNDED_REFERRAL_EXPIRY_EFFECTIVE_AT||'');
      return json(res, 200, { wallet, claims,
        pool:{enabled:Boolean(referralPoolWallet()),claimableLamports:pool.claimableLamports,pendingLamports:pool.pendingLamports,
          paidLamports:pool.paidLamports,expiredLamports:pool.expiredLamports,pendingSignature:pool.pendingClaim?.pendingSignature||null},
        expiryEffectiveAt:Number.isFinite(effective)?new Date(effective).toISOString():null,
        status:claims.length ? 'v3-referral-payout-recorded' : 'v3-referral-payout-pending' });
    }
    if (req.method === 'GET' && url.pathname === '/api/referrals/dashboard') {
      let wallet;
      try { wallet = walletKey(url.searchParams.get('wallet')); } catch { return json(res, 400, { error: 'A valid wallet query parameter is required.' }); }
      const session = await referralSession(req);
      if (session?.wallet !== wallet) return json(res, 401, { error:'Approve referral dashboard access with this wallet.' });
      const state = await store.read(); const network = referralNetworkForWallet(state, wallet);
      const qualified = new Set(Object.values(state.v3Settlements || {})
        .filter(item => item.status === 'finalized')
        .map(item => state.launches?.[item.mint]?.creatorWallet)
        .filter(creator => network.includes(creator)));
      const code = state.referrals.wallets[wallet]?.code;
      const direct = Object.values(state.referrals.attributions).filter(item => item.inviterWallet === wallet);
      const directCreatorsBySource = {};
      for (const item of direct) directCreatorsBySource[cleanShareSource(item.source)] = (directCreatorsBySource[cleanShareSource(item.source)] || 0) + 1;
      const referrals=referralRows({state,wallet,network,qualified,cleanShareSource,entitlement:v3ReferralEntitlement});
      // Who referred this wallet (first-touch attribution), shown on the Referrals page.
      const invitedBy = state.referrals.attributions[wallet];
      const referrer = invitedBy?.status === 'active' && invitedBy.inviterWallet
        ? { wallet: invitedBy.inviterWallet, code: invitedBy.inviterCode || null, since: invitedBy.capturedAt || null } : null;
      return json(res, 200, { wallet, referrer, referrals, directCreators: direct.length, directCreatorsBySource, networkCreators: network.length, qualifiedCreators: qualified.size, conversionRate: network.length ? Number((qualified.size / network.length * 100).toFixed(1)) : null, shareVisits:code ? summarizeShareVisits(state.shareVisits, code) : null });
    }
    return false;
  }
  return { handleShareVisit, handleReferralActivity };
}
