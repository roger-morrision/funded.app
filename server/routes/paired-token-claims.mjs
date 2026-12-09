import { Connection, PublicKey } from '@solana/web3.js';
import {assertQaAncillaryActor} from '../community-qa-ancillary-budget.mjs';
import { allowedAuthOrigin } from '../x-auth.mjs';
import { ensureMintAutomationV3 } from '../mint-automation-v3.mjs';
import { pairedClaimInstructions, submitPairedClaim } from '../paired-token-wallet-claims.mjs';
import { verifyWalletPaidClaim, walletClaimExpiry, walletClaimRequest } from '../wallet-paid-claim.mjs';
import { deriveAgencyPolicyV3 } from '../../mint-router-v3-token.js';
import { createRewardScheduler } from '../reward-scheduler.mjs';
import { createAutomaticRewardChain } from '../automatic-reward-chain.mjs';
import { pairedClaimRows, pairedQuoteMint, readPairedCoin, pairedShares, pairedAutomationRecipients, pairedLaunches } from '../paired-token-claims.mjs';
import { claimPairedXReward, openPairedXClaim } from '../paired-token-x-claim.mjs';

const ROUTE = /^\/api\/tokens\/([1-9A-HJ-NP-Za-km-z]{32,44})\/paired-claim\/(creator|referral|x)$/;
const FLAGS = { creator:'FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED', referral:'FUNDED_V3_PAIRED_PROTOCOL_PAYOUT_ENABLED', x:'FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED' };

// Pair-token creator fees, referral bonus and X rewards are paid only when their owner
// claims: GET lists every coin's earned, claimed and unclaimed amounts in its paired token;
// POST pays one coin's whole unclaimed share of one kind, in a transaction the claimer's wallet
// signs and pays the network fee for. The router's on-chain ledger caps every payout, so a
// repeated or concurrent claim can never pay more than was earned.
export function createPairedTokenClaimRoutes({ store, rewardStore, referralSession, xSession = async () => null, solanaCluster, solanaRpcUrl,
  v3AuthorityKeypair, respond, env = process.env, connectionFactory = (url, commitment) => new Connection(url, commitment),
  buildClaim = pairedClaimInstructions, submitClaim = submitPairedClaim, payX = claimPairedXReward, ensureAutomation = ensureMintAutomationV3,
  schedulerFactory = createRewardScheduler, chainFactory = createAutomaticRewardChain, originAllowed = allowedAuthOrigin,
  quoteOf = pairedQuoteMint, readCoin = readPairedCoin, listRows = pairedClaimRows, body = async () => ({}) }) {
  const json = (res, ...args) => { respond(res, ...args); return true; };
  const claimBody = async req => { try { return req.claimBody ??= (await body(req)) || {}; } catch { return {}; } };
  const busy = new Set();
  const enabled = kind => solanaCluster === 'devnet' && env.FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED === 'true' && env[FLAGS[kind]] === 'true';
  const programId = () => String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || '').trim();
  const xUserOf = async req => { try { return String((await xSession(req))?.user?.id || '') || null; } catch { return null; } };

  return async function handlePairedTokenClaims(req, res, url) {
    if (req.method === 'GET' && url.pathname === '/api/paired-claims') {
      const session = await referralSession(req);
      if (!session?.wallet || session.wallet !== url.searchParams.get('wallet')) return json(res, 401, { error:'Sign in with this wallet to see pair-token rewards.' });
      if (solanaCluster !== 'devnet' || env.FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED !== 'true' || !programId())
        return json(res, 200, { wallet:session.wallet, claims:[], enabled:false });
      const state = await store.read();
      const claims = await listRows({ connection:connectionFactory(solanaRpcUrl, 'confirmed'), programId:programId(), state,
        wallet:session.wallet, xUserId:await xUserOf(req), env });
      const coins = Object.fromEntries(claims.map(row => [row.mint, { name:String(state.launches?.[row.mint]?.name || '').slice(0, 64),
        symbol:String(state.launches?.[row.mint]?.symbol || '').slice(0, 16) }]));
      return json(res, 200, { wallet:session.wallet, claims, coins, enabled:true,
        kinds:Object.fromEntries(Object.keys(FLAGS).map(kind => [kind, enabled(kind)])) });
    }
    const match = req.method === 'POST' ? url.pathname.match(ROUTE) : null;
    if (!match) return false;
    const [, mint, kind] = match;
    if (!originAllowed(req, env.CORS_ORIGIN)) return json(res, 403, { error:'Claims require the app origin.' });
    if (!enabled(kind) || !programId()) return json(res, 503, { error:'Pair-token claims are not activated.' });
    const session = await referralSession(req);
    if (!session?.wallet || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now())
      return json(res, 401, { error:'Sign in with your wallet to claim.' });
    const wallet = session.wallet, xUserId = kind === 'x' ? await xUserOf(req) : null;
    if (kind === 'x' && !xUserId) return json(res, 401, { error:'Sign in with X to claim this X reward.' });
    await assertQaAncillaryActor({store,mint,actor:'paired-token-claim'});
    let keeper; try { keeper = v3AuthorityKeypair(); } catch {}
    if (!keeper?.publicKey) return json(res, 503, { error:'The payout signer is not configured.' });
    const state = await store.read();
    const launch = pairedLaunches(state, programId()).find(row => row.mint === mint);
    if (!launch) return json(res, 404, { error:'A verified pair-token coin is required.' });
    if (kind === 'creator' && launch.creatorWallet !== wallet) return json(res, 403, { error:'These creator fees belong to a different wallet.' });
    if (kind === 'x' && String(launch.xUserId || '') !== xUserId) return json(res, 403, { error:'This X account does not own the reward for this coin.' });
    const lock = `${mint}:${kind}`;
    if (busy.has(lock)) return json(res, 409, { error:'A claim for this coin is already running.' });
    busy.add(lock);
    try {
      const connection = connectionFactory(solanaRpcUrl, 'finalized');
      const quoteMint = await quoteOf(connection, mint);
      if (!quoteMint) return json(res, 409, { error:'This coin is paired with SOL; use the SOL claim.' });
      let coin = await readCoin({ connection, programId:programId(), launch, quoteMint });
      if (!coin) return json(res, 409, { error:'No fees have been collected for this coin yet.' });
      if (!coin.recipients) {
        // The first claim creates the coin's immutable automation record the payouts are checked against.
        await ensureAutomation({ connection, authority:keeper, programId:programId(), mint, creator:launch.creatorWallet,
          policy:deriveAgencyPolicyV3(programId(), mint), recipients:pairedAutomationRecipients(launch, state, env) });
        coin = await readCoin({ connection, programId:programId(), launch, quoteMint });
      }
      const shares = pairedShares({ coin, launch, wallet, xUserId }).filter(share => share.kind === kind && share.claimable > 0n);
      const base = { kind, mint, quoteMint, symbol:coin.symbol, decimals:coin.decimals };
      // The claimer's wallet signs and pays the network fee: an unsigned request gets the
      // transaction(s) to approve, a signed one is checked against a fresh rebuild and sent.
      const input = await claimBody(req), claimRead = read => read({ connection });
      const build = share => buildClaim({ connection, programId:programId(), keeper, launch, quoteMint, share, wallet });
      if (kind === 'x') {
        let transaction = null, built = null, lastValidBlockHeight = null;
        if (!openPairedXClaim(await store.read(), mint)) {
          if (!shares.length) return json(res, 409, { error:'Nothing is unclaimed for this coin right now.' });
          built = await build(shares[0]);
          if (!input.walletSignedTransaction) return json(res, ...await walletClaimRequest({ claimRead, wallet,
            instructions:built.instructions, details:{ ...base, amountUnits:String(built.amount) } }));
          transaction = verifyWalletPaidClaim({ signedTransaction:input.walletSignedTransaction, instructions:built.instructions,
            wallet, authority:keeper.publicKey });
          lastValidBlockHeight = await walletClaimExpiry(connection, transaction, {extraLamports:built.extraLamports??0n});
          if (lastValidBlockHeight === null) return json(res, 409, { error:'The wallet approval expired. Claim again.', code:'WALLET_APPROVAL_EXPIRED' });
        }
        const scheduler = schedulerFactory({ store:rewardStore, chain:chainFactory({ connection, programId:programId(), authority:keeper,
          cluster:solanaCluster, expectedProgramDataSha256:env.FUNDED_V3_PROGRAM_DATA_SHA256 }),
          indexer:{ capture:async () => { throw new Error('X payouts do not use holder indexing.'); } } });
        const result = await payX({ connection, keeper, mint, quoteMint, wallet, xUserId, transaction, built, lastValidBlockHeight,
          store, scheduler, rewardStore });
        if (result.status === 'needs-wallet-signature') return json(res, 409, { error:'The claim changed. Claim again.', code:'WALLET_CLAIM_CHANGED' });
        return json(res, result.status === 'paid' ? 200 : 202, { ...base, ...result, amountUnits:result.amount });
      }
      if (!shares.length) return json(res, 409, { error:'Nothing is unclaimed for this coin right now.' });
      const builds = await Promise.all(shares.map(build));
      const total = builds.reduce((sum, item) => sum + item.amount, 0n);
      if (!Array.isArray(input.walletSignedTransactions)) {
        // The wallet also opens its token account for this token if it has none yet.
        const [account, rent] = await Promise.all([connection.getAccountInfo(builds[0].destination, 'confirmed'),
          connection.getMinimumBalanceForRentExemption(165, 'confirmed')]);
        return json(res, ...await walletClaimRequest({ claimRead, wallet, batches:builds.map(item => item.instructions),
          extraLamports:account ? 0n : BigInt(rent), details:{ ...base, amountUnits:String(total),
            ...(kind === 'referral' ? { levels:builds.map(item => item.level) } : {}) } }));
      }
      if (input.walletSignedTransactions.length !== builds.length)
        return json(res, 409, { error:'The claim no longer matches what your wallet approved. Claim again.', code:'WALLET_CLAIM_CHANGED' });
      const paid = [], pending = [], failures = [];
      for (const [index, built] of builds.entries()) {
        const level = built.level ? { level:built.level } : {};
        try {
          const result = await submitClaim({ connection, keeper, built, signedTransaction:input.walletSignedTransactions[index], wallet });
          paid.push({ ...level, amount:result.amount, signature:result.signature });
        } catch (error) {
          (error?.code === 'PAIRED_CLAIM_PENDING' ? pending : failures).push({ ...level, error:String(error?.message || error).slice(0, 200) });
        }
      }
      const amountUnits = String(paid.reduce((sum, row) => sum + BigInt(row.amount), 0n));
      if (!paid.length && pending.length) return json(res, 202, { ...base, status:'verification-pending', wallet, amountUnits, pending, failures });
      if (!paid.length) return json(res, 409, { ...base, error:failures[0]?.error || 'The payout could not be completed. Try again shortly.', retryable:true });
      return json(res, 200, { ...base, status:failures.length || pending.length ? 'partial' : 'paid', wallet, amountUnits, payouts:paid, pending, failures });
    } catch (error) {
      return json(res, error?.status || 503, { error:String(error?.message || 'Pair-token claim unavailable.').slice(0, 300), retryable:true });
    } finally { busy.delete(lock); }
  };
}

export const pairedClaimPath = path => ROUTE.test(path);
