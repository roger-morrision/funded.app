import { isDeepStrictEqual } from 'node:util';
import {admitGenerationHttpSources} from '../devnet-generation-http.mjs';
import bs58 from 'bs58';
import {assertQaAncillaryActor} from '../community-qa-ancillary-budget.mjs';
import { PublicKey, Transaction } from '@solana/web3.js';
import { SharedRpcConnection as Connection } from '../rpc-connection.mjs';
import { deriveMintPolicyV3 } from '../../mint-router-v3.js';
import { deriveAgencyPolicyV3 } from '../../agency-mint-router-v3.js';
import { buildV3PolicyApproval, buildV3PolicyDisbursement } from '../v3-policy-builders.mjs';
import { createAutomaticRewardChain, rewardAddresses } from '../automatic-reward-chain.mjs';
import { submitCreatorSettlement, creatorSettlementRetryState } from '../creator-settlement-transaction.mjs';
import { verifyV3LaunchRouterReadiness, retryUnavailableReadiness, readinessRejection } from '../v3-launch-readiness.mjs';
import { loadFinalizedV3Settlement } from '../v3-settlement-proof.mjs';
import { loadFinalizedV3RewardFunding } from '../v3-reward-funding-proof.mjs';
import { reconcileV3Allocations } from '../v3-allocation-reconciliation.mjs';
import { v3ReferralEntitlement } from '../v3-referral-entitlement.mjs';
import { referralMinimumMessage } from '../../referral-claim-minimum.js';
import { referralClaimMinimumLamports } from '../devnet-qa-minimums.mjs';
import { financialRecordNetwork } from '../financial-network.mjs';
import { withFundingProofDeadline } from '../v3-funding-proof-deadline.mjs';
import { ensureJournaledClaimAutomation, boundedClaimWork } from '../v3-claim-automation.mjs';
import { allowedAuthOrigin } from '../x-auth.mjs';
import { batchWithdrawalId } from '../v3-batch-funding.mjs';
import { walletClaimExpiry } from '../wallet-paid-claim.mjs';
import { appFirstClaimRequest, completeAppFirst } from '../app-first-claim.mjs';
import { createWalletClaimJobs,resumedClaimState } from '../v3-wallet-claim-jobs.mjs';
import {executeXWalletPrefunding} from '../x-wallet-prefund.mjs';
import {hasXWalletPrefundingMarker} from '../v3-reward-funding-records.mjs';

const ROUTE = /^\/api\/tokens\/([^/]+)\/v3-(creator-wallet|referral)-claim-batch(?:\/([1-3]))?$/;

// Internal only: funds the reward vault once for several X rewards of one token.
const X_FUNDING_ROUTE = /^\/api\/tokens\/([^/]+)\/v3-x-funding-batch$/;

// One claim click pays every payable collection of a token to the signed-in wallet
// in a single disbursement (creator-wallet, or one referral level). Each member
// keeps its own settlement checks and ledger row; the signed transaction is
// journaled on every member row before broadcast so recovery never double pays.
export function createV3RecipientBatchRoutes({ store, generation, solanaCluster, solanaRpcUrl, v3AuthorityKeypair,
  respond, env = process.env, referralSession = async () => null,
  initializeClaimAutomation = ensureJournaledClaimAutomation,
  xWalletPrefunding = executeXWalletPrefunding,
  connectionFactory = (url, options = 'finalized') => new Connection(url, options),
  proofTimeoutMs = 150_000, claimProofTimeoutMs = 10_000, claimSubmissionTimeoutMs = 8_000, claimSignTimeoutMs = 8_000,
  deadlineMs = 240_000, internalX = false, jobWaitMs = 25_000,
  verifyReadiness = verifyV3LaunchRouterReadiness,
  rewardChainFactory = createAutomaticRewardChain,
  loadSettlement = loadFinalizedV3Settlement,
  loadFunding = loadFinalizedV3RewardFunding,
  submitTransaction = submitCreatorSettlement,
  retryState = creatorSettlementRetryState,
  originAllowed = allowedAuthOrigin, body = async () => ({}) }) {
  const {runClaimJob,json,awaitWalletInput,preparationAvailable,claimDeadline}=createWalletClaimJobs({respond,waitMs:jobWaitMs});
  const claimBody = async req => req.claimBody ??= (await body(req)) || {};
  async function claimBatch(req, res, url) {
    const scopedConnectionFactory=(...args)=>internalX&&typeof req.internalXOuterFeeReader?.getConnection==='function'
      ?req.internalXOuterFeeReader.getConnection(...args):connectionFactory(...args);
    const match = req.method === 'POST' ? url.pathname.match(internalX ? X_FUNDING_ROUTE : ROUTE) : null;
    if (!match) return false;
    const kind = internalX ? 'creator-reward' : match[2] === 'referral' ? 'referral' : 'creator-wallet';
    const level = kind === 'referral' ? Number(match[3]) : null;
    if (kind === 'referral' && ![1, 2, 3].includes(level) || kind === 'creator-wallet' && match[3])
      return json(res, 400, { error:'A referral claim needs one level from 1 to 3.' });
    if (solanaCluster !== 'devnet' || !internalX && !originAllowed(req, env.CORS_ORIGIN))
      return json(res, 403, { error:'V3 claims require the Devnet app origin.' });
    if ((kind === 'referral' ? env.FUNDED_V3_REFERRAL_PAYOUT_ENABLED : kind === 'creator-reward'
      ? env.FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED : env.FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED) !== 'true')
      return json(res, 503, { error:'This payout is not activated.' });
    let mint;
    try { mint = new PublicKey(decodeURIComponent(match[1])).toBase58(); }
    catch { return json(res, 400, { error:'A valid mint is required.' }); }
    const claimSession = await referralSession(req);
    if (!claimSession?.wallet || !Number.isFinite(claimSession.expiresAt) || claimSession.expiresAt <= Date.now())
      return json(res, 401, { error:'Sign in with the earning wallet to claim this payout.' });
    const wallet = claimSession.wallet;
    if(!await admitGenerationHttpSources({generation,store,mints:[mint],req,url,input:internalX?req.internalInput:await claimBody(req),context:{wallet},respond,res}))return true;
    const programId = String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || '').trim();
    const approvedHash = String(env.FUNDED_V3_PROGRAM_DATA_SHA256 || '').trim();
    if (!programId || !/^[a-f0-9]{64}$/i.test(approvedHash))
      return json(res, 503, { error:'The approved V3 Devnet program is not configured.' });
    await assertQaAncillaryActor({store,mint,actor:'recipient-batch-claim'});
    let authority;
    try { authority = v3AuthorityKeypair(); } catch {}
    const deadlineAt = Math.min(Date.now() + deadlineMs,claimSession.expiresAt,claimDeadline(res));
    const ledger = kind === 'referral' ? 'v3ReferralPayouts' : kind === 'creator-reward' ? 'v3CreatorRewardFunding' : 'v3CreatorWalletPayout';
    const category = kind === 'referral' ? level + 1 : 0;
    const beneficiary = kind === 'creator-wallet' ? 0 : kind === 'creator-reward' ? 1 : category + 2;
    const xUserId = String(req.internalInput?.xUserId || '');
    const requested = new Set(req.internalInput?.sources || []);
    const idKind = kind === 'referral' ? `referral-${level}` : kind;
    const keyOf = source => kind === 'referral' ? `${source}:${level}` : source;
    let state = await store.read();
    const launch = state.launches?.[mint];
    if (!authority?.publicKey || !launch?.onchainVerified || !financialRecordNetwork(launch, solanaCluster)
      || launch.mint !== mint || launch.pumpFeeRoute?.scope !== 'per-mint-v3' || launch.pumpFeeRoute.programId !== programId)
      return json(res, 409, { error:'A verified V3 launch is required.' });
    if (kind === 'creator-wallet' && wallet !== launch.creatorWallet)
      return json(res, 403, { error:'These creator fees belong to a different wallet.' });
    if (kind === 'creator-reward' && (!xUserId || String(launch.xUserId) !== xUserId))
      return json(res, 403, { error:'This X account does not own the reward for this token.' });
    const claimRead = async read => (await withFundingProofDeadline({ connectionFactory:scopedConnectionFactory, url:solanaRpcUrl, store,
      timeoutMs:Math.max(1, Math.min(proofTimeoutMs, claimProofTimeoutMs, deadlineAt - Date.now())) }, read)).value;
    const claimWork = work => boundedClaimWork(work, Math.min(claimSignTimeoutMs, deadlineAt - Date.now()));
    // X rewards are funded into the token's reward vault; every other claim pays the wallet.
    const recipient = kind === 'creator-reward' ? rewardAddresses({ programId, authority:authority.publicKey, mint }).vault : new PublicKey(wallet);
    const payee = recipient.toBase58();
    const proofInput = batch => ({ programId, mint, cluster:solanaCluster, authority:authority.publicKey,
      creator:launch.creatorWallet, initialAuthority:launch.pumpFeeRoute.initialAuthority,
      withdrawalId:Buffer.from(batch.withdrawalId, 'hex'), category, amount:BigInt(batch.totalAmount), recipient,
      split:launch.pumpFeeRoute.protocolSplit, protectedPolicy:true, beneficiary, holderAmount:0n });
    const pending = (signature, batch) => json(res, 202, { status:'verification-pending', signature, mint, kind,
      ...(level ? { level } : {}), collections:batch.sources.map(item => item.source), amountLamports:batch.totalAmount,
      cluster:solanaCluster, retryable:true, message:'Payment verification is pending. Check this existing claim again.' });
    const finalizeRows = (current, batch, funded, signature) => {
      for (const item of batch.sources) {
        const row = current[ledger]?.[keyOf(item.source)];
        if (!row || internalX && hasXWalletPrefundingMarker(row)
          || row.signature !== signature || row.recipient !== payee || !isDeepStrictEqual(row.batch, batch)) return false;
      }
      for (const item of batch.sources) {
        const row = current[ledger][keyOf(item.source)];
        current[ledger][keyOf(item.source)] = { ...funded, amount:item.amount, batchTotalAmount:batch.totalAmount,
          collectionSignature:item.source, ...(level ? { level } : {}), batch, status:'finalized',
          finalizedAt:row.finalizedAt || new Date().toISOString() };
      }
      return true;
    };
    // An interrupted combined payout is completed or retried before anything new starts.
    const open = Object.values(state[ledger] || {}).find(row => row?.batch && row.status !== 'finalized'
      && row.mint === mint && row.recipient === payee && row.category === category);
    let openBatch = null, openSignature = null;
    const readOpen = () => claimRead(async ({ connection }) => {
      const proof = await loadFunding({ connection, signature:openSignature, ...proofInput(openBatch) });
      if (proof && financialRecordNetwork(proof, solanaCluster, { legacyDevnet:true }) && proof.signature === openSignature
        && proof.amount === openBatch.totalAmount && proof.balanceDeltaVerified === true) return { funded:proof };
      return { retry:await retryState({ connection, signatures:[openSignature], blockhash:open.blockhash,
        receiptAddress:open.receiptAddress, lastValidBlockHeight:open.lastValidBlockHeight }) };
    });
    const finishOpen = async funded => {
      const done = await store.update(current => finalizeRows(current, openBatch, funded, openSignature));
      return done ? json(res, 200, { status:'finalized', mint, kind, ...(level ? { level } : {}), wallet,
        collections:openBatch.sources.map(item => item.source), amountLamports:openBatch.totalAmount, signature:openSignature })
        : json(res, 409, { error:'Claim state changed during recovery.' });
    };
    if (open) {
      openBatch = open.batch; openSignature = open.signature;
      const members = openBatch.sources.map(item => state[ledger]?.[keyOf(item.source)]);
      if (members.some(row => !row || row.signature !== openSignature || !isDeepStrictEqual(row.batch, openBatch)))
        return json(res, 409, { error:'The saved combined claim is inconsistent. Contact support before retrying.' });
      if (internalX && members.some(hasXWalletPrefundingMarker) && members.some(row => !row.xWalletPreFunding))
        return json(res, 409, { error:'The retained combined X funding original is unavailable.' });
      if(!internalX||!open.xWalletPreFunding){
      let funded, retry;
      try {
        ({ funded, retry } = await readOpen());
      } catch { return pending(openSignature, openBatch); }
      if (funded) return finishOpen(funded);
      if(internalX)return json(res,409,{status:'verification-pending',code:'X_WALLET_ORIGINAL_PENDING',signature:openSignature,originalOnly:true,retryable:true});
      if (!retry?.retry) return pending(openSignature, openBatch);
      }
    }
    if(!internalX&&(req.internalInput||req.claimBody)?.walletSignedTransaction&&!preparationAvailable(res)&&!open)
      return json(res,409,{code:'WALLET_CLAIM_PREPARATION_REQUIRED',error:'This signing preparation is unavailable. Recover any original payment before preparing again.'});
    // Choose the members: the open batch exactly, else every payable collection.
    const payable = new Map();
    const consider = source => {
      const settled = state.v3Settlements?.[source], collection = state.collections?.[source];
      if (settled?.mint !== mint || settled.status !== 'finalized' || settled.allocationPlan?.status !== 'allocated-not-funded'
        || collection?.mint !== mint || collection.status !== 'collected' || collection.onchainVerified !== true) return;
      if (kind === 'referral') {
        let entitlement; try { entitlement = v3ReferralEntitlement({ settlement:settled, plan:settled.allocationPlan, level }); } catch { return; }
        if (!entitlement || entitlement.recipient !== wallet || !/^[1-9]\d*$/.test(String(entitlement.amount))) return;
        payable.set(source, String(entitlement.amount));
      } else if (kind === 'creator-reward') {
        if (!openBatch && !requested.has(source)) return;
        const direct = settled.allocationPlan.creatorDirected;
        if (String(direct?.xUserId) !== xUserId || !/^[1-9]\d*$/.test(String(direct?.xLamports || ''))) return;
        payable.set(source, String(direct.xLamports));
      } else {
        const amount = settled.allocationPlan.creatorDirected?.walletLamports;
        if (/^[1-9]\d*$/.test(String(amount || ''))) payable.set(source, String(amount));
      }
    };
    if (openBatch) openBatch.sources.forEach(item => consider(item.source));
    else for (const source of Object.keys(state.v3Settlements || {}))
      if (!state[ledger]?.[keyOf(source)]) consider(source);
    let sources = [...payable.keys()].sort();
    if (openBatch && !isDeepStrictEqual(sources, openBatch.sources.map(item => item.source).sort()))
      return json(res, 409, { error:'A saved combined claim no longer matches its collections. Contact support before retrying.' });
    if (sources.length < 2) return json(res, 409, { error:sources.length
      ? 'Only one payable collection was found. Use the single-collection claim.'
      : 'No payable collections were found for this wallet.' });
    // A new combined referral claim pays at least the minimum; an open one is always finished.
    const minimum = kind === 'referral' && !openBatch ? referralClaimMinimumLamports(solanaCluster, env) : 0n;
    if (sources.reduce((total, source) => total + BigInt(payable.get(source)), 0n) < minimum)
      return json(res, 409, { code:'REFERRAL_BELOW_MINIMUM', error:referralMinimumMessage(minimum), minimumLamports:String(minimum) });
    // One cumulative pass verifies every finalized settlement of the token, however many unpaid collections there are.
    let verified;
    try {
      const completed = await withFundingProofDeadline({ connectionFactory:scopedConnectionFactory, url:solanaRpcUrl, store,
        timeoutMs:Math.max(1, Math.min(proofTimeoutMs, deadlineAt - Date.now())) }, async ({ connection, store:proofStore, signal }) => {
        const reject = (status, error) => ({ rejection:{ status, error } });
        const first = state.collections?.[sources[0]];
        const readiness = await retryUnavailableReadiness(() => verifyReadiness({ connection, programId, cluster:solanaCluster,
          expectedProgramDataSha256:approvedHash, mint, creatorWallet:launch.creatorWallet,
          initialAuthority:launch.pumpFeeRoute.initialAuthority, split:launch.pumpFeeRoute.protocolSplit }));
        if (!readiness.ready || readiness.configuredRouter !== first.router) {
          const rejection = readinessRejection(readiness); return reject(rejection.status, rejection.error);
        }
        if (!readiness.protectedPolicy) return reject(409, 'Combined claims require the protected V3 on-chain policy.');
        let current;
        try { current = await reconcileV3Allocations({ store:proofStore, connection, mint, loadSettlement, cluster:solanaCluster }); }
        catch (error) { signal.throwIfAborted(); return reject(409, String(error.message || error)); }
        const chain = rewardChainFactory({ connection, programId, authority, cluster:solanaCluster, expectedProgramDataSha256:approvedHash });
        if (!(await chain.readiness()).constrainedPayouts)
          return reject(503, 'The V3 reward vault program or current authority is not verified.');
        signal.throwIfAborted();
        return { current };
      });
      verified = completed.value; await completed.commit();
    } catch (error) {
      if (error?.code !== 'V3_PROOF_TIMEOUT') throw error;
      return json(res, 503, { error:error.message, code:error.code, retryable:true });
    }
    if (verified.rejection) return json(res, verified.rejection.status, { error:verified.rejection.error });
    state = verified.current;
    const members = sources.map(source => ({ source, amount:payable.get(source), settlementSignature:state.v3Settlements[source].settlementSignature }));
    const total = members.reduce((sum, item) => sum + BigInt(item.amount), 0n);
    const batch = openBatch || { withdrawalId:batchWithdrawalId(idKind, members.map(item => item.settlementSignature)).toString('hex'),
      totalAmount:String(total), sources:members.map(({ source, amount }) => ({ source, amount })) };
    if (String(total) !== batch.totalAmount) return json(res, 409, { error:'The combined claim amount changed. Refresh and retry.' });
    const connection = scopedConnectionFactory(solanaRpcUrl);
    const firstSettled = state.v3Settlements[sources[0]];
    if(internalX){
      const result=await xWalletPrefunding({store,connection,authority,programId,approvedHash,mint,launch,sources:members.map(({source,amount})=>({source,amount})),wallet,input:req.internalInput,
        expiresAt:deadlineAt,operationsRecipient:env.FUNDED_V3_OPERATIONS_RECIPIENT,verifyReadiness,loadFunding,readOuterUserFees:req.internalXOuterFeeReader,authorize:()=>Date.now()<deadlineAt&&claimSession.expiresAt>Date.now()});
      return json(res,result.status,result.data);
    }
    try {
      const setup = await initializeClaimAutomation({ store, connection, authority, read:claimRead, run:claimWork,
        input:{ programId, mint, creator:launch.creatorWallet,
          policy:(launch.pumpFeeRoute.protocolSplit?.agencyPercent !== undefined ? deriveAgencyPolicyV3 : deriveMintPolicyV3)(programId, mint).address,
          recipients:[env.FUNDED_V3_OPERATIONS_RECIPIENT, ...[0, 1, 2].map(index => firstSettled.referralUpline?.[index] || PublicKey.default)] },
        submit:submitCreatorSettlement, retryState,
        submissionTimeoutMs:() => Math.max(1, Math.min(claimSubmissionTimeoutMs, claimSignTimeoutMs, deadlineAt - Date.now())),
        authorize:current => Date.now() < deadlineAt && claimSession.expiresAt > Date.now()
          && sources.every(source => isDeepStrictEqual(current.v3Settlements?.[source]?.allocationPlan, state.v3Settlements[source].allocationPlan)) });
      if (!setup.ready) return json(res, 503, { error:'Payout setup is pending verification. Check this claim again.',
        code:'V3_AUTOMATION_INITIALIZING', retryable:true, initializationSignature:setup.initializationSignature });
    } catch { return json(res, 503, { error:'Payout setup could not be verified. Retry this claim shortly.', retryable:true }); }
    if (kind === 'creator-reward') {
      try { await rewardChainFactory({ connection, programId, authority, cluster:solanaCluster, expectedProgramDataSha256:approvedHash }).ensureVault(mint); }
      catch { return json(res, 503, { error:'The reward vault could not be verified. Retry this claim shortly.', retryable:true }); }
    }
    const payoutInput = { programId, mint, authority:authority.publicKey, creator:launch.creatorWallet,
      withdrawalId:Buffer.from(batch.withdrawalId, 'hex'), category, amount:total, recipient, split:launch.pumpFeeRoute.protocolSplit, auto:true };
    const payout = buildV3PolicyDisbursement({ ...payoutInput, beneficiary, holderAmount:0n });
    const approval = kind === 'referral' ? buildV3PolicyApproval({ ...payoutInput, beneficiary }) : null;
    if (kind === 'referral') {
      let balance, rentMinimum;
      try { [balance, rentMinimum] = await claimRead(({ connection:read }) => Promise.all([read.getBalance(recipient, 'finalized'), read.getMinimumBalanceForRentExemption(0, 'finalized')])); }
      catch { return json(res, 503, { error:'Payout recipient balances could not be verified. Retry shortly.', retryable:true }); }
      if (BigInt(balance) + total < BigInt(rentMinimum))
        return json(res, 409, { error:'The payout recipient needs a funded Devnet wallet before this small SOL payout can satisfy account rent.',
          recipient:wallet, minimumTopUpLamports:String(BigInt(rentMinimum) - BigInt(balance)) });
    }
    // The claimer's wallet (the X owner's receiving wallet for X funding) pays the network fee.
    const instructions = approval ? [approval.instruction, payout.instruction] : [payout.instruction];
    // App signs first: readiness, simulation and the payout authority's signature all happen
    // before the wallet is asked. After the wallet approves, only the message is compared.
    try{const ready=await claimRead(({connection})=>verifyReadiness({connection,programId,cluster:solanaCluster,
      expectedProgramDataSha256:approvedHash,mint,creatorWallet:launch.creatorWallet,
      initialAuthority:launch.pumpFeeRoute.initialAuthority,split:launch.pumpFeeRoute.protocolSplit}));
      if(!ready.ready||ready.configuredRouter!==state.collections[sources[0]].router)return json(res,503,{error:'The current claim deployment is not verified.',retryable:true});
    }catch{return json(res,503,{error:'Current claim readiness is unavailable. Retry this claim.',retryable:true});}
    // A signed body without its live preparation cannot be completed: the app signature it
    // needs belonged to that preparation. The claim is simply prepared again.
    if(!preparationAvailable(res))return json(res,409,{code:'WALLET_APPROVAL_EXPIRED',error:'This approval expired. Claim again to approve a fresh one.'});
    let prepared;
    try{prepared=await appFirstClaimRequest({claimRead,wallet,instructions,signers:[authority],
      details:{mint,kind,recipient:recipient.toBase58(),...(level?{level}:{}),collections:sources,amountLamports:String(total)}});}
    catch(error){return json(res,error?.status||503,{error:error?.status?error.message:'This claim could not be prepared. Retry shortly.',retryable:true});}
    json(res,...prepared.response);if(prepared.response[1].status!=='awaiting-wallet-signature')return true;
    const input=await awaitWalletInput(res);if(!input)return true;
    if(claimSession.expiresAt<=Date.now())return json(res,401,{error:'Sign in with the earning wallet again.'});
    const fresh=await resumedClaimState({store,state,mint,ledger,keys:sources.map(keyOf)});
    if(fresh.original){
      if(!open||sources.some(source=>!isDeepStrictEqual(fresh.current[ledger]?.[keyOf(source)],state[ledger]?.[keyOf(source)])))
        return json(res,409,{error:'The original combined claim changed. Recover its payment before preparing again.'});
      let recovered;try{recovered=await readOpen();}catch{return pending(openSignature,openBatch);}
      if(recovered.funded)return finishOpen(recovered.funded);
      if(!recovered.retry?.retry)return pending(openSignature,openBatch);
    }
    if(fresh.changed)return json(res,409,{error:'The frozen combined claim sources changed. Review this claim again.'});
    let transaction, latest;
    try {
      transaction = completeAppFirst({ signed:input.walletSignedTransaction, presign:prepared.presigns[0] }).transaction;
      // App-first claims were checked against the prepared message; only the blockhash lifetime remains.
      const expiry = await claimRead(({ connection:read }) => walletClaimExpiry(read, transaction.recentBlockhash));
      if (expiry === null) return json(res, 409, { error:'The wallet approval expired. Claim again.', code:'WALLET_APPROVAL_EXPIRED' });
      latest = { lastValidBlockHeight:expiry };
    } catch (error) {
      return json(res, error?.status || 503, error?.status ? { error:error.message, ...(error.code?{code:error.code}:{}) } : { error:'A recent payout blockhash is unavailable. Retry shortly.', retryable:true });
    }
    const signature = bs58.encode(transaction.signature);
    const locked = await store.update(current => {
      if (Date.now() >= deadlineAt || claimSession.expiresAt <= Date.now()) return false;
      for (const source of sources) {
        const settled = current.v3Settlements?.[source], row = current[ledger]?.[keyOf(source)];
        if (settled?.status !== 'finalized' || !isDeepStrictEqual(settled.allocationPlan, state.v3Settlements[source].allocationPlan)
          || row?.status === 'finalized' || (row?.signature ?? null) !== openSignature) return false;
        if (kind === 'creator-wallet' && current.launches?.[mint]?.creatorWallet !== wallet) return false;
      }
      current[ledger] ||= {};
      for (const item of batch.sources) current[ledger][keyOf(item.source)] = { status:'verification-pending', signature,
        collectionSignature:item.source, mint, category, ...(level ? { level } : {}), recipient:payee, amount:item.amount,
        cluster:solanaCluster, programId, batch, signedTransaction:transaction.serialize().toString('base64'),
        receiptAddress:payout.withdrawal.toBase58(), lastValidBlockHeight:latest.lastValidBlockHeight,
        blockhash:transaction.recentBlockhash, startedAt:new Date().toISOString() };
      return true;
    });
    if (!locked) return json(res, 409, { error:'V3 claim state changed before submission.' });
    let funded;
    try {
      const submitted = await submitTransaction({ connection, transaction, authority, automatic:true, waitForFinalization:false,
        timeoutMs:Math.max(1, Math.min(claimSubmissionTimeoutMs, deadlineAt - Date.now())) });
      if (submitted !== signature) return pending(signature, batch);
      funded = await claimRead(({ connection:read }) => loadFunding({ connection:read, signature, ...proofInput(batch) }));
    } catch { return pending(signature, batch); }
    if (!funded || !financialRecordNetwork(funded, solanaCluster, { legacyDevnet:true }) || funded.balanceDeltaVerified !== true
      || funded.signature !== signature || funded.mint !== mint || funded.programId !== programId
      || funded.recipient !== payee || funded.amount !== batch.totalAmount || funded.category !== category)
      return pending(signature, batch);
    const done = await store.update(current => finalizeRows(current, batch, funded, signature));
    return done ? json(res, 200, { status:'finalized', mint, kind, ...(level ? { level } : {}), wallet,
      collections:sources, amountLamports:batch.totalAmount, signature })
      : json(res, 409, { error:'Finalized funding state changed; reconcile its signature.' });
  }
  // User claims run detached (verification can outlast an HTTP request); the internal X funding call waits for its result.
  return async function handleV3RecipientBatchClaims(req, res, url) {
    const match = req.method === 'POST' ? url.pathname.match(internalX ? X_FUNDING_ROUTE : ROUTE) : null;
    if (!match) return false;
    const session = await referralSession(req);
    if (!session?.wallet || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()
      || solanaCluster !== 'devnet' || !internalX&&!originAllowed(req, env.CORS_ORIGIN)) return claimBatch(req, res, url);
    // Ending the HTTP response can drain an unread IncomingMessage. Retain the
    // bounded, validated body before any job can answer202 and outlive it.
    const input=internalX?req.internalInput:await claimBody(req);
    if(internalX)return claimBatch(req,res,url);
    let sourceMint;try{sourceMint=new PublicKey(decodeURIComponent(match[1])).toBase58();}catch{return claimBatch(req,res,url);}
    if(!await admitGenerationHttpSources({generation,store,mints:[sourceMint],req,url,input,context:{wallet:session.wallet},respond,res}))return true;
    return runClaimJob({key:`${internalX?'x-funding':match[2]}:${match[1]}:${match[3]||''}:${session.wallet}:${env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID}:${env.FUNDED_V3_PROGRAM_DATA_SHA256}:${internalX?JSON.stringify([input.xUserId,[...input.sources].sort()]):''}`,
      input,deadlineAt:Math.min(Date.now()+deadlineMs,session.expiresAt),res,
      start:target => claimBatch(req, target, url) });
  };
}
