import { PublicKey } from '@solana/web3.js';
import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck, hasEnv, targetMint } from './common.mjs';
import { expectStatus, postRetry, referralSession, retryTransient, signedAction } from './feature-support.mjs';

const BUY_SOL = 0.02;

// Referral claims stay claim-only: a referral reward is only ever allocated by a finalized
// V3 creator settlement of a *referred creator's* coin. A referred trader's buy creates none,
// so the flow asserts nothing is claimable or paid for the throwaway referrer and never
// tries to execute a payout.
export function assertNoInventedPayout(claims) {
  for (const claim of claims) {
    if (claim.status === 'paid' && !claim.payoutSignature) throw new Error(`Claim ${claim.id} is paid without a payout signature.`);
    if (claim.status === 'paid' && BigInt(claim.amountLamports) <= 0n) throw new Error(`Claim ${claim.id} is paid with no amount.`);
  }
  return claims.length;
}

export default defineFlow({
  id: 'referral-lifecycle', status: 'partial', needs: ['FUNDED_E2E_FUNDER_KEY_FILE', 'launched mint'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['referral-lifecycle'],
  steps: ['Create throwaway referrer and trader wallets; fund only the trader',
    'Referrer signs a wallet session (session/prepare + verify) and reads it back',
    'Referrer registers a referral code (registration/prepare + verify); registration is idempotent',
    'Trader signs attribution to that code; self-referral, unknown code and a second attribution (first-touch) are checked',
    `Trader buys ${BUY_SOL} SOL of the target mint through the V3 fee router`,
    'Referrer dashboard (session cookie) lists the trader at level 1; trader dashboard names the referrer; dashboard without a session is 401',
    'Referrer claim list has no paid claim without a signature; the retired V2 /api/referral-claims/prepare is refused (410, or 401 today)',
    'NOT automated: a claimable payout needs a referred creator, a launch and a finalized V3 settlement of its fees; payout is claim-only'],
  pre: async ctx => [await apiCheck(ctx, 'public-api', '/api/health', d => d.ok === true), hasEnv(ctx, 'FUNDED_E2E_FUNDER_KEY_FILE')],
  async run(ctx) {
    const [{ buildTradeTransaction }, { deriveFeeRouter }] = await Promise.all([import('../../../pump-trading.js'), import('../../../fee-router.js')]);
    const mint = new PublicKey(targetMint(ctx));
    const referrer = ctx.wallets.create('referrer'), trader = ctx.wallets.create('referred-trader');
    const referrerWallet = referrer.publicKey.toBase58(), traderWallet = trader.publicKey.toBase58();
    await ctx.wallets.fund('referral-lifecycle', 'referred-trader', FLOW_BUDGETS_LAMPORTS['referral-lifecycle']);

    const referrerSession = await referralSession(ctx, referrer);
    const sessionRead = expectStatus(await ctx.api.get('/api/referrals/session', { cookie: referrerSession.cookie }), 200, 'session read');
    const registered = (await signedAction(ctx, referrer, 'registration')).data;
    const registeredAgain = (await signedAction(ctx, referrer, 'registration')).data;
    const code = registered.code;

    const selfRef = await postRetry(ctx, '/api/referrals/attribution/prepare', { wallet: referrerWallet, code });
    const unknown = await postRetry(ctx, '/api/referrals/attribution/prepare', { wallet: traderWallet, code: 'FND-ZZZZZZZZ' });
    const attribution = (await signedAction(ctx, trader, 'attribution', { code, source: 'community' })).data;
    const attributionAgain = (await signedAction(ctx, trader, 'attribution', { code, source: 'community' })).data;

    const feeOwner = deriveFeeRouter(new PublicKey(ctx.config.programId)).address;
    const buy = await retryTransient(() => buildTradeTransaction({ connection: ctx.chain.connection, side: 'buy', mint, user: trader.publicKey, amount: BUY_SOL, slippagePercent: 5, feeOwner }));
    const buySignature = await retryTransient(() => ctx.chain.sendFinalized(buy.instructions, [trader]));
    const buyFee = await retryTransient(() => ctx.chain.accountDelta(buySignature, feeOwner));

    const traderSession = await referralSession(ctx, trader);
    const dashboard = expectStatus(await ctx.api.get(`/api/referrals/dashboard?wallet=${referrerWallet}`, { cookie: referrerSession.cookie }), 200, 'referrer dashboard');
    const traderDashboard = expectStatus(await ctx.api.get(`/api/referrals/dashboard?wallet=${traderWallet}`, { cookie: traderSession.cookie }), 200, 'trader dashboard');
    const anonymous = await ctx.api.get(`/api/referrals/dashboard?wallet=${referrerWallet}`);
    const claims = expectStatus(await ctx.api.get(`/api/referral-claims?wallet=${referrerWallet}`, { cookie: referrerSession.cookie }), 200, 'referral claims');
    const retired = await postRetry(ctx, '/api/referral-claims/prepare', { settlementSignature: buySignature, recipientWallet: referrerWallet, level: 1 });
    return { mint: mint.toBase58(), referrerWallet, traderWallet, code, sessionRead, registered, registeredAgain, selfRef, unknown,
      attribution, attributionAgain, buySignature, buyFee, dashboard, traderDashboard, anonymousStatus: anonymous.status, claims, retiredStatus: retired.status };
  },
  async verify(ctx, r) {
    if (r.sessionRead.authenticated !== true || r.sessionRead.wallet !== r.referrerWallet) throw new Error('Session read does not return the referrer wallet.');
    if (!/^FND-[A-Z0-9]{8,16}$/.test(r.code) || r.registeredAgain.code !== r.code || r.registered.wallet !== r.referrerWallet) throw new Error('Registration is not idempotent or has no code.');
    if (r.selfRef.status !== 400) throw new Error(`Self-referral expected HTTP 400, got ${r.selfRef.status}.`);
    if (r.unknown.status !== 404 && r.unknown.status !== 400) throw new Error(`Unknown code expected HTTP 404/400, got ${r.unknown.status}.`);
    if (r.attribution.inviterWallet !== r.referrerWallet || r.attribution.wallet !== r.traderWallet || r.attribution.lock !== 'first-touch' || r.attribution.status !== 'active') throw new Error('Attribution record is wrong.');
    if (r.attributionAgain.capturedAt !== r.attribution.capturedAt) throw new Error('A second attribution replaced the first-touch record.');
    if (r.buyFee <= 0n) throw new Error('The trader buy produced no fee credit.');
    const row = (r.dashboard.referrals || []).find(item => item.wallet === r.traderWallet);
    if (!row || row.level !== 1 || r.dashboard.directCreators !== 1 || r.dashboard.networkCreators !== 1) throw new Error('Referrer dashboard does not show the referred trader at level 1.');
    if (r.dashboard.directCreatorsBySource?.community !== 1) throw new Error('Dashboard did not report the attribution source.');
    if (BigInt(row.bonusPaidLamports) !== 0n || BigInt(row.bonusClaimableLamports) !== 0n) throw new Error('A trader-only referral must not allocate a bonus.');
    if (r.traderDashboard.referrer?.wallet !== r.referrerWallet || r.traderDashboard.referrer?.code !== r.code) throw new Error('Trader dashboard does not name the referrer.');
    if (r.anonymousStatus !== 401) throw new Error(`Dashboard without a session expected 401, got ${r.anonymousStatus}.`);
    const claimCount = assertNoInventedPayout(r.claims.claims);
    if (claimCount !== 0) throw new Error(`Referrer has ${claimCount} claim rows without a referred creator.`);
    // The V3 router answers 410, but /api/referral-claims/prepare is missing from publicPost() in\n    // server/index.mjs, so an unauthenticated caller gets 401 first. Either way no claim is created.\n    if (![401, 410].includes(r.retiredStatus)) throw new Error(`Retired V2 claim prepare expected 410 (or 401), got ${r.retiredStatus}.`);
    return { referrer: r.referrerWallet, code: r.code, trader: r.traderWallet, buySignature: r.buySignature, buyFee: String(r.buyFee),
      dashboard: { directCreators: r.dashboard.directCreators, level: row.level, source: row.source }, claims: { count: claimCount, status: r.claims.status },
      retiredPrepareStatus: r.retiredStatus,
      notAutomated: 'Referral payout claim: needs a referred creator launch plus a finalized V3 settlement; claim-only, not exercised.' };
  },
});
