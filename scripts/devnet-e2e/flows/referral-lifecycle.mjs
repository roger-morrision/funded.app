import { PublicKey } from '@solana/web3.js';
import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck, hasEnv, targetMint, receiverRows, assertPaidWithinAllocation } from './common.mjs';
import { expectStatus, getRetry, postRetry, referralSession, retryTransient, signedAction } from './feature-support.mjs';
import { freshLaunch } from '../launch-support.mjs';
import { pollUntil } from '../poll.mjs';
import { recipientClaim, verifyRecipientTransfer } from '../recipient-claim.mjs';
import { verifyNativeAgencySettlements } from '../settlement-reconciliation.mjs';
import { referralMinimumFrom } from '../../../referral-claim-minimum.js';

const BUY_SOL = 0.02;
const feeActivity = async (ctx,mint) => expectStatus(await getRetry(ctx,`/api/tokens/${mint}/fee-activity`),200,'referral fee activity');

// A trader alone earns no referral allocation. Preserve that negative snapshot,
// then launch a separate referred creator's coin to prove three manual claims.
export function assertNoInventedPayout(claims) {
  for (const claim of claims) {
    if (claim.status === 'paid' && !claim.payoutSignature) throw new Error(`Claim ${claim.id} is paid without a payout signature.`);
    if (claim.status === 'paid' && BigInt(claim.amountLamports) <= 0n) throw new Error(`Claim ${claim.id} is paid with no amount.`);
  }
  return claims.length;
}

export function assertReferralAccounting({claims,dashboard,mint,collectionSignature,level,amount,signature,creator}) {
  const rows=claims.claims.filter(row=>row.mint===mint&&row.collectionSignature===collectionSignature&&row.level===level);
  if(rows.length!==1||rows[0].status!=='paid'||rows[0].payoutSignature!==signature||BigInt(rows[0].amountLamports)!==BigInt(amount))
    throw new Error('Referral claim list differs from the finalized payment.');
  const row=dashboard.referrals?.find(item=>item.wallet===creator&&item.level===level);
  if(!row?.qualified||BigInt(row.bonusPaidLamports)!==BigInt(amount)||BigInt(row.bonusClaimableLamports)!==0n)
    throw new Error('Referral dashboard differs from the creator payment.');
}

export function referralCollectionSignature(response) {
  const row=response.data;
  if(response.status===409&&['awaiting-automatic-settlement','awaiting-creator-settlement'].includes(row?.status)&&row.collectionSignature)
    return row.collectionSignature;
  if(response.status===200&&row?.signature&&(row.status==='verification-pending'
    ||row.status==='collected'&&row.onchainVerified===true&&BigInt(row.collectedLamports||0)>0n))return row.signature;
  throw new Error(`Referral fixture collection has no bound signed identity (HTTP ${response.status}, ${row?.status}).`);
}

// One collection request. Settlement is a separate, authenticated journaled
// operation on that exact source; conflicts below permit only GET proof polling.
export async function collectAndSettleReferral(ctx,mint) {
  const collected=await ctx.api.post('/api/keeper/collect',{mint},{auth:true,timeout:240_000});
  const collectionSignature=referralCollectionSignature(collected);
  await pollUntil(ctx,async()=>{
    const status=await ctx.chain.connection.getSignatureStatus(collectionSignature,{searchTransactionHistory:true});
    if(status.value?.err)throw new Error('Referral collection transaction failed on chain.');
    if(status.value?.confirmationStatus!=='finalized')return{done:false,info:{collectionSignature,status:'collection finalization pending'}};
    const transaction=await ctx.chain.connection.getTransaction(collectionSignature,{commitment:'finalized',maxSupportedTransactionVersion:0});
    if(transaction?.meta?.err)throw new Error('Finalized referral collection transaction failed.');
    return transaction?.meta&&Number.isSafeInteger(transaction.slot)&&transaction.slot>0
      ?{done:true,value:true}:{done:false,info:{collectionSignature,status:'finalized collection receipt unavailable'}};
  },{label:'referral collection finalization'});
  // Public fee activity can omit an unsettled collection. Reconcile its exact
  // existing journal after chain finality rather than waiting for that projection.
  if(collected.status!==200||collected.data?.status!=='collected'||collected.data.onchainVerified!==true){
    const reconciled=expectStatus(await postRetry(ctx,'/api/keeper/reconcile-v3-collection',{mint,signature:collectionSignature},{auth:true,timeout:120_000}),200,'referral collection reconciliation');
    if(reconciled.mint!==mint||reconciled.signature!==collectionSignature||reconciled.status!=='collected'
      ||reconciled.onchainVerified!==true||BigInt(reconciled.collectedLamports||0)<=0n)
      throw new Error('Referral collection reconciliation differs from its bound finalized source.');
  }
  const response=await postRetry(ctx,'/api/keeper/settle-v3',{mint,collectionSignature},{auth:true,timeout:240_000});
  const row=response.data;
  const pendingReasons=new Set([
    'A prior payout transaction is on chain; wait for finalized claim evidence.',
    'Payout receipt evidence is incomplete.',
    'Prior failure is not finalized; reconcile before signing again.',
    'V3 settlement state changed before submission.',
    'Finalized settlement state changed; reconcile its signature.',
  ]);
  if(response.status===409&&pendingReasons.has(row?.error))return{collectionSignature,pending:true,settlement:row};
  if(response.status!==200||row?.status!=='finalized'||row.mint!==mint||row.collectionSignature!==collectionSignature||!row.settlementSignature)
    throw new Error(`Referral settlement lacks a matching finalized proof (HTTP ${response.status}): ${JSON.stringify(row).slice(0,240)}`);
  return{collectionSignature,pending:false,settlement:row};
}

async function positiveReferralPayout(ctx, referrer, code) {
  const parents=[referrer,ctx.wallets.create('referrer-level-2'),ctx.wallets.create('referrer-level-3')];
  const codes=[code];
  for(let index=0;index<parents.length;index++){
    await ctx.wallets.fund('referral-lifecycle',index===0?'referrer':`referrer-level-${index+1}`,5_000_000n);
    if(index>0)codes.push((await signedAction(ctx,parents[index],'registration')).data.code);
  }
  await signedAction(ctx,parents[0],'attribution',{code:codes[1],source:'community'});
  await signedAction(ctx,parents[1],'attribution',{code:codes[2],source:'community'});
  const launch=await freshLaunch(ctx,'referral-lifecycle',{tag:'referral',beforeLaunch:async({payer})=>{
    await signedAction(ctx,payer,'attribution',{code:codes[0],source:'community'});
  }});
  const trader=ctx.wallets.create('referral-fixture-trader');
  await ctx.wallets.fund('referral-lifecycle','referral-fixture-trader',25_000_000n);
  const [{buildTradeTransaction},{deriveFeeRouter}]=await Promise.all([import('../../../pump-trading.js'),import('../../../fee-router.js')]);
  const trade=await retryTransient(()=>buildTradeTransaction({connection:ctx.chain.connection,side:'buy',mint:new PublicKey(launch.mint),user:trader.publicKey,
    amount:0.01,slippagePercent:5,feeOwner:deriveFeeRouter(new PublicKey(ctx.config.programId)).address}));
  const buySignature=await retryTransient(()=>ctx.chain.sendFinalized(trade.instructions,[trader]));
  const settlementRequest=await collectAndSettleReferral(ctx,launch.mint);
  const {collectionSignature}=settlementRequest;
  const sessions=await Promise.all(parents.map(wallet=>referralSession(ctx,wallet)));
  let minimum;
  const claims=await pollUntil(ctx,async()=>{
    const lists=await Promise.all(parents.map(async(wallet,index)=>expectStatus(await getRetry(ctx,`/api/referral-claims?wallet=${wallet.publicKey.toBase58()}`,{cookie:sessions[index].cookie}),200,'referral claimable list')));
    minimum=referralMinimumFrom(lists[0]);
    const rows=lists.map((list,index)=>list.claims.find(row=>row.mint===launch.mint&&row.collectionSignature===collectionSignature&&row.level===index+1&&row.status==='claimable'&&BigInt(row.amountLamports)>0n));
    return rows.every(Boolean)?{done:true,value:rows}:{done:false,info:'Waiting for three positive frozen referral entitlements'};
  },{label:'three-level referral settlement'});
  const activity=await feeActivity(ctx,launch.mint);
  const reconciliation=await verifyNativeAgencySettlements({connection:ctx.chain.connection,programId:ctx.config.programId,mint:launch.mint,creatorWallet:launch.creator,collections:activity.collections});
  const payments=[];
  for(let index=0;index<parents.length;index++){
    const level=index+1, wallet=parents[index],recipient=wallet.publicKey.toBase58();
    const path=`/api/tokens/${launch.mint}/v3-referral-payout/${collectionSignature}/${level}`;
    const anonymous=await postRetry(ctx,path,{});
    const wrong=await postRetry(ctx,path,{}, {cookie:sessions[(index+1)%3].cookie});
    if(anonymous.status!==401||wrong.status!==403)throw new Error(`Referral claim authorization failed at level ${level}.`);
    // A reward under the claim minimum in force (the Devnet QA one when configured): prove the refusal and that the reward stays claimable.
    if(BigInt(claims[index].amountLamports)<minimum){
      const refused=await postRetry(ctx,path,{},{cookie:sessions[index].cookie});
      if(refused.status!==409||refused.data?.code!=='REFERRAL_BELOW_MINIMUM')throw new Error(`Level ${level} reward under the claim minimum was not refused (HTTP ${refused.status}).`);
      const after=expectStatus(await getRetry(ctx,`/api/referral-claims?wallet=${recipient}`,{cookie:sessions[index].cookie}),200,'accruing referral claims');
      if(!after.claims.some(row=>row.mint===launch.mint&&row.collectionSignature===collectionSignature&&row.level===level&&row.status==='claimable'))
        throw new Error(`Level ${level} reward under the claim minimum is no longer claimable.`);
      payments.push({level,recipient,amount:claims[index].amountLamports,belowMinimum:true,minimumLamports:String(minimum),
        anonymousStatus:anonymous.status,wrongSessionStatus:wrong.status,refusedStatus:refused.status});
      continue;
    }
    const proof=await recipientClaim(ctx,{path,wallet,cookie:sessions[index].cookie,identity:{mint:launch.mint,collectionSignature,recipient,level},amount:claims[index].amountLamports});
    if(proof.category!==level+1||!proof.withdrawal||!proof.approval)throw new Error('Referral proof has no matching category and payout receipts.');
    const balances=await verifyRecipientTransfer(ctx,proof);
    const accounting=await pollUntil(ctx,async()=>{
      const [list,dashboard]=await Promise.all([
        getRetry(ctx,`/api/referral-claims?wallet=${recipient}`,{cookie:sessions[index].cookie}),
        getRetry(ctx,`/api/referrals/dashboard?wallet=${recipient}`,{cookie:sessions[index].cookie})]);
      const paidClaims=expectStatus(list,200,'paid referral claims'), paidDashboard=expectStatus(dashboard,200,'paid referral dashboard');
      try{assertReferralAccounting({claims:paidClaims,dashboard:paidDashboard,...proof,creator:launch.creator});return{done:true,value:{claims:paidClaims,dashboard:paidDashboard}};}
      catch(error){return{done:false,info:error.message};}
    },{label:`level ${level} referral accounting`});
    payments.push({level,recipient,amount:proof.amount,signature:proof.signature,proof,balances,anonymousStatus:anonymous.status,wrongSessionStatus:wrong.status,
      dashboard:accounting.dashboard.referrals.find(row=>row.wallet===launch.creator)});
  }
  if(payments.some(payment=>payment.belowMinimum))
    return{mint:launch.mint,creator:launch.creator,launchSignature:launch.signature,buySignature,collectionSignature,settlementRequest,reconciliation,payments,
      outcome:'below-claim-minimum',note:`Entitlements under ${minimum} lamports keep accruing; payout needs a larger test volume.`};
  const paidActivity=await pollUntil(ctx,async()=>{
    const current=await feeActivity(ctx,launch.mint);assertPaidWithinAllocation(current);
    const rows=receiverRows(current);
    return payments.every(payment=>BigInt(rows[`referral-${payment.level}`]?.confirmedPaidLamports||0)===BigInt(payment.amount))
      ?{done:true,value:current}:{done:false,info:'Referral fee activity has not indexed all three payments'};
  },{label:'three-level referral paid allocations'});
  for(const payment of payments)if(BigInt(receiverRows(paidActivity)[`referral-${payment.level}`].allocatedLamports)!==BigInt(payment.amount))
    throw new Error('Referral receiver allocation differs from the exact payment.');
  return{mint:launch.mint,creator:launch.creator,launchSignature:launch.signature,buySignature,collectionSignature,settlementRequest,reconciliation,payments};
}

export default defineFlow({
  id: 'referral-lifecycle', status: 'complete', needs: ['FUNDED_E2E_FUNDER_KEY_FILE', 'FUNDED_E2E_API_TOKEN_FILE', 'launched mint'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['referral-lifecycle'],
  steps: ['Create throwaway referrer and trader wallets; fund only the trader',
    'Referrer signs a wallet session (session/prepare + verify) and reads it back',
    'Referrer registers a referral code (registration/prepare + verify); registration is idempotent',
    'Trader signs attribution to that code; self-referral, unknown code and a second attribution (first-touch) are checked',
    `Trader buys ${BUY_SOL} SOL of the target mint through the V3 fee router`,
    'Referrer dashboard (session cookie) lists the trader at level 1; trader dashboard names the referrer; dashboard without a session is 401',
    'Referrer claim list has no paid claim without a signature; the retired legacy /api/referral-claims/prepare is refused (410)',
    'Launch a separate creator attributed to a three-level registered upline before any fee settlement',
    'Collect once, explicitly request authorized settlement of that exact collection, and reconcile finalized fees; each referrer signs and manually claims its exact allocation',
    'A reward under the claim minimum in force (0.001 SOL, or the Devnet QA minimum) is refused (409 REFERRAL_BELOW_MINIMUM) and stays claimable; larger rewards are paid',
    'Verify anonymous/wrong-wallet rejection, stable pending recovery/replay, finalized fee-adjusted credit and vault debit, paid claims and dashboard accounting'],
  pre: async ctx => [await apiCheck(ctx, 'public-api', '/api/health', d => d.ok === true), hasEnv(ctx, 'FUNDED_E2E_FUNDER_KEY_FILE'),hasEnv(ctx,'FUNDED_E2E_API_TOKEN_FILE')],
  async run(ctx) {
    const [{ buildTradeTransaction }, { deriveFeeRouter }] = await Promise.all([import('../../../pump-trading.js'), import('../../../fee-router.js')]);
    const mint = new PublicKey(targetMint(ctx));
    const referrer = ctx.wallets.create('referrer'), trader = ctx.wallets.create('referred-trader');
    const referrerWallet = referrer.publicKey.toBase58(), traderWallet = trader.publicKey.toBase58();
    await ctx.wallets.fund('referral-lifecycle', 'referred-trader', 40_000_000n);

    const referrerSession = await referralSession(ctx, referrer);
    const sessionRead = expectStatus(await getRetry(ctx,'/api/referrals/session', { cookie: referrerSession.cookie }), 200, 'session read');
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
    const dashboard = expectStatus(await getRetry(ctx,`/api/referrals/dashboard?wallet=${referrerWallet}`, { cookie: referrerSession.cookie }), 200, 'referrer dashboard');
    const traderDashboard = expectStatus(await getRetry(ctx,`/api/referrals/dashboard?wallet=${traderWallet}`, { cookie: traderSession.cookie }), 200, 'trader dashboard');
    const anonymous = await getRetry(ctx,`/api/referrals/dashboard?wallet=${referrerWallet}`);
    const claims = expectStatus(await getRetry(ctx,`/api/referral-claims?wallet=${referrerWallet}`, { cookie: referrerSession.cookie }), 200, 'referral claims');
    const retired = await postRetry(ctx, '/api/referral-claims/prepare', { settlementSignature: buySignature, recipientWallet: referrerWallet, level: 1 });
    if(assertNoInventedPayout(claims.claims)!==0)throw new Error('Trader-only referral invented an allocation before the creator fixture.');
    const positive=await positiveReferralPayout(ctx,referrer,code);
    return { mint: mint.toBase58(), referrerWallet, traderWallet, code, sessionRead, registered, registeredAgain, selfRef, unknown,
      attribution, attributionAgain, buySignature, buyFee, dashboard, traderDashboard, anonymousStatus: anonymous.status, claims, retiredStatus: retired.status,positive };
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
    // The V3 router answers 410 for the retired legacy route, with or without a session.
    if (r.retiredStatus !== 410) throw new Error(`Retired legacy claim prepare expected 410, got ${r.retiredStatus}.`);
    return { referrer: r.referrerWallet, code: r.code, trader: r.traderWallet, buySignature: r.buySignature, buyFee: String(r.buyFee),
      dashboard: { directCreators: r.dashboard.directCreators, level: row.level, source: row.source }, claims: { count: claimCount, status: r.claims.status },
      retiredPrepareStatus: r.retiredStatus,
      positive:r.positive };
  },
});
