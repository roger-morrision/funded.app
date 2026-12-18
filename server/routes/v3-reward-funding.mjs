import { isDeepStrictEqual } from 'node:util';import {ADMIN_EMAIL_AUTHORIZED} from '../admin-email-verification.mjs';import {buildV3PolicyApproval,buildV3PolicyDisbursement} from '../v3-policy-builders.mjs';import {verifyWalletPaidClaim,walletClaimExpiry,walletClaimRequest} from '../wallet-paid-claim.mjs';import {appFirstClaimRequest,completeAppFirst,sendExact} from '../app-first-claim.mjs';
import bs58 from 'bs58';import {assertQaAncillaryActor} from '../community-qa-ancillary-budget.mjs';
import { PublicKey, Transaction } from '@solana/web3.js';import {SharedRpcConnection as Connection} from '../rpc-connection.mjs';
import {ensureMintAutomationV3} from '../mint-automation-v3.mjs';import {deriveMintPolicyV3} from '../../mint-router-v3.js';
import {deriveAgencyPolicyV3} from '../../agency-mint-router-v3.js';import { buildMintRouterV3DisbursementInstruction } from '../../mint-router-v3.js';
import { buildProtectedMintV3ApprovalInstruction, buildProtectedMintV3DisbursementInstruction } from '../../protected-mint-router-v3.js';import { createAutomaticRewardChain,rewardAddresses } from '../automatic-reward-chain.mjs';
import {executeXWalletPrefunding} from '../x-wallet-prefund.mjs';import { createRewardScheduler } from '../reward-scheduler.mjs';
import { holderFundingMinimumLamports } from '../reward-scheduler.mjs';import { AUTOMATIC_REWARDS } from '../../automatic-rewards.js';
import { prepareCreatorSettlement, verifyCreatorSettlement, submitCreatorSettlement, creatorSettlementRetryState } from '../creator-settlement-transaction.mjs';
import { verifyV3LaunchRouterReadiness, retryUnavailableReadiness, readinessRejection } from '../v3-launch-readiness.mjs';
import { loadFinalizedV3Settlement } from '../v3-settlement-proof.mjs';
import { loadRowFunding } from '../v3-batch-funding.mjs';
import { v3AllocationPlan } from '../v3-allocation-plan.mjs';
import {reviewV3AllocationResiduals} from '../v3-allocation-residuals.mjs';
import {v3ResidualAllocation,residualDisbursementId} from '../v3-residual-source.mjs';
import { loadFinalizedV3RewardFunding } from '../v3-reward-funding-proof.mjs';
import { v3DisbursementId } from '../v3-disbursement-id.mjs';
import { holderShareFundedByCombinedRecord } from '../v3-reward-funding-records.mjs';
import { allowedAuthOrigin } from '../x-auth.mjs';
import { v3ReferralEntitlement } from '../v3-referral-entitlement.mjs';
import {referralMinimumMessage} from '../../referral-claim-minimum.js';import {referralClaimMinimumLamports} from '../devnet-qa-minimums.mjs';
import { QA_HOLDER_POLICY, qaHolderMinimums, qaShortHolderMintSelected } from '../devnet-qa-minimums.mjs';
import {financialRecordNetwork} from '../financial-network.mjs';
import { signTransaction } from '../transaction-signing.mjs';
import {recoverRecipientV3Claim,pendingV3Claim} from '../v3-recipient-claim-recovery.mjs';
import {withFundingProofDeadline} from '../v3-funding-proof-deadline.mjs';
import {ensureJournaledClaimAutomation,boundedClaimWork} from '../v3-claim-automation.mjs';
import {createWalletClaimJobs} from '../v3-wallet-claim-jobs.mjs';
import {claimReadinessAnswer,claimOriginalAnswer} from './v3-claim-wallet-steps.mjs';
import {admitGenerationHttpSources} from '../devnet-generation-http.mjs';
import {v3RewardFundingDestination} from '../v3-reward-funding-destination.mjs';
import {verifyRecipientFunding} from '../v3-recipient-funding-verification.mjs';
export function createV3RewardFundingRoutes({ body, store, solanaCluster, solanaRpcUrl,
  v3AuthorityKeypair, rewardStore, generation, requireAuthorized = () => false, respond, env = process.env,
  referralSession = async () => null,
  ensureAutomation = ensureMintAutomationV3,
  initializeClaimAutomation = ensureJournaledClaimAutomation,
  xWalletPrefunding = executeXWalletPrefunding,
  connectionFactory = (url,options='finalized') => new Connection(url, options),
  proofTimeoutMs = 85_000,
  claimProofTimeoutMs = 30_000,
  claimSubmissionTimeoutMs = 8_000,
  claimSignTimeoutMs = 8_000,
  jobWaitMs = 25_000, claimDeadlineMs = 240_000,
  verifyReadiness = verifyV3LaunchRouterReadiness,
  rewardChainFactory = createAutomaticRewardChain,
  schedulerFactory = createRewardScheduler,
  loadSettlement = loadFinalizedV3Settlement,
  loadFunding = loadFinalizedV3RewardFunding,
  reviewResiduals = reviewV3AllocationResiduals,
  prepareTransaction = prepareCreatorSettlement,
  verifyTransaction = verifyCreatorSettlement,
  submitTransaction = submitCreatorSettlement,
  retryState = creatorSettlementRetryState,
  originAllowed = allowedAuthOrigin }) {
  const {runClaimJob,json,awaitWalletInput,preparationAvailable}=createWalletClaimJobs({respond,waitMs:jobWaitMs});
  return async function handleV3RewardFunding(req, res, url) {
    const automatic=req.method==='POST'&&url.pathname==='/api/keeper/disburse-v3';
    if(automatic&&!requireAuthorized(req,res))return true;
    const automaticInput=automatic?await body(req):null;
    const match = automatic ? [null,String(automaticInput?.mint||''),String(automaticInput?.action||''),
      String(automaticInput?.collectionSignature||''),automaticInput?.level] : req.method === 'POST'
      ? url.pathname.match(/^\/api\/tokens\/([^/]+)\/v3-(community-funding|creator-reward-funding|holder-reward-funding|creator-wallet-payout|referral-payout|operations-payout)\/([^/]+)(?:\/([1-3]))?$/) : null;
    if (!match) return false;
    if(automatic&&(!['community-funding','creator-reward-funding','holder-reward-funding','creator-wallet-payout','referral-payout','operations-payout'].includes(match[2])
      ||env.FUNDED_V3_AUTO_DISBURSEMENT_ENABLED!=='true'))return json(res,503,{error:'Automatic category disbursement is not activated.'});
    const kind = match[2].replace(/-(funding|payout)$/, '');
    if(automatic&&['creator-wallet','referral'].includes(kind))
      return json(res,409,{error:'Creator fees and three-level referral rewards require a manual recipient claim.'});
    const level = kind === 'referral' ? Number(match[4]) : null;
    if (kind === 'referral' && ![1,2,3].includes(level) || kind !== 'referral' && match[4])
      return json(res, 400, { error:'A V3 referral payout requires one level from 1 to 3.' });
    const {category,ledger}=v3RewardFundingDestination(kind,level);
    if (solanaCluster !== 'devnet' || !automatic && !originAllowed(req, env.CORS_ORIGIN)) {
      return json(res, 403, { error:'V3 category disbursement requires the Devnet app origin.' });
    }
    const enabled = kind === 'referral' ? env.FUNDED_V3_REFERRAL_PAYOUT_ENABLED
      : kind === 'operations' ? env.FUNDED_V3_OPERATIONS_PAYOUT_ENABLED
      : kind === 'community' ? env.FUNDED_V3_COMMUNITY_FUNDING_ENABLED
      : kind === 'creator-reward' || kind === 'holder-reward' ? env.FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED
      : env.FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED;
    if (enabled !== 'true') {
      return json(res, 503, { error:'Creator-signed V3 category disbursement is not activated.' });
    }
    let mint;
    try { mint = new PublicKey(decodeURIComponent(match[1])).toBase58(); }
    catch { return json(res, 400, { error:'A valid mint is required.' }); }
    await assertQaAncillaryActor({store,mint,actor:match[2]});
    const collectionSignature = decodeURIComponent(match[3]);
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(collectionSignature)) {
      return json(res, 400, { error:'A valid collection signature is required.' });
    }
    let input = automatic?automaticInput:await body(req);
    const residualHash=input?.residualPlanHash;
    if(residualHash!==undefined&&req[ADMIN_EMAIL_AUTHORIZED]?.path!=='/api/admin/v3-allocations/transfer')
      return json(res,403,{error:'Administrative residual transfers require the admin wallet session and email confirmation.'});
    if(residualHash!==undefined&&(!/^[a-f0-9]{64}$/.test(String(residualHash))
      ||!['creator-wallet','creator-reward'].includes(kind)))
      return json(res,400,{error:'A valid audited residual hash and creator beneficiary are required.'});
    // User claims use the existing wallet-ownership session. Administrative
    // residual transfers retain their separate OTP and creator approval flow.
    const recipientClaim=!automatic&&(kind==='referral'||kind==='creator-wallet'&&residualHash===undefined);
    const walletFundingClaim=recipientClaim||automatic&&kind==='creator-reward'&&Boolean(input?.claimFeePayer);
    const xWalletFunding=walletFundingClaim&&!recipientClaim;
    if(walletFundingClaim&&!recipientClaim&&(input!==req.internalInput||!Number.isSafeInteger(input.claimFeePayerExpiresAt)||input.claimFeePayerExpiresAt<=Date.now()))
      return json(res,403,{error:'Wallet-funded X claims require the current internal wallet session.'});
    const claimSession=recipientClaim?await referralSession(req):null;
    if(recipientClaim&&(!claimSession?.wallet||!Number.isFinite(claimSession.expiresAt)||claimSession.expiresAt<=Date.now()))
      return json(res,401,{error:'Sign in with the earning wallet to claim this payout.'});
    if(!await admitGenerationHttpSources({generation,store,rewardStore,mints:[mint],req,url,input,context:{wallet:claimSession?.wallet||input?.claimFeePayer||null},respond,res}))return true;
    const claimDeadlineAt=Math.min(Date.now()+claimDeadlineMs,recipientClaim?claimSession.expiresAt:walletFundingClaim?input.claimFeePayerExpiresAt:Infinity);
    const walletClaimCurrent=()=>Date.now()<claimDeadlineAt;
    const programId = String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || '').trim();
    const approvedHash = String(env.FUNDED_V3_PROGRAM_DATA_SHA256 || '').trim();
    if (!programId || !/^[a-f0-9]{64}$/i.test(approvedHash)) {
      return json(res, 503, { error:'The approved V3 Devnet program is not configured.' });
    }
    let authority;
    try { authority = v3AuthorityKeypair(); } catch {}
    let state = await store.read();
    const launch = state.launches?.[mint];
    if(recipientClaim&&kind==='creator-wallet'&&claimSession.wallet!==launch?.creatorWallet)
      return json(res,403,{error:'These creator fees belong to a different wallet.'});
    const collection = state.collections?.[collectionSignature];
    let settled = state.v3Settlements?.[collectionSignature];
    if (!authority?.publicKey || !launch?.onchainVerified || !financialRecordNetwork(launch,solanaCluster)
      || launch.mint !== mint || launch.pumpFeeRoute?.scope !== 'per-mint-v3'
      || launch.pumpFeeRoute.programId !== programId
      || collection?.mint !== mint || collection.signature !== collectionSignature
      || collection.scope !== 'per-mint-v3' || !financialRecordNetwork(collection,solanaCluster)
      || collection.status !== 'collected' || collection.onchainVerified !== true
      || collection.attribution !== 'mint-verified'
      || collection.programId !== programId || !/^[a-f0-9]{64}$/.test(String(collection.claimId || ''))
      || !financialRecordNetwork(settled,solanaCluster,{legacyDevnet:true})
      || settled?.status !== 'finalized' || settled.collectionSignature !== collectionSignature
      || settled.mint !== mint || settled.allocationPlan?.status !== 'allocated-not-funded') {
      return json(res, 409, { error:'A matching finalized V3 settlement and payable allocation are required.' });
    }
    // Authentication, the bounded body, ownership and stored source identity
    // are checked on every HTTP call before joining any detached proof work.
    async function executeFunding(res,scopedConnectionFactory=typeof req.internalXOuterFeeReader?.getConnection==='function'?req.internalXOuterFeeReader.getConnection:connectionFactory){
    const claimRead=async read=>(await withFundingProofDeadline({connectionFactory:scopedConnectionFactory,url:solanaRpcUrl,
      store,timeoutMs:Math.max(1,Math.min(proofTimeoutMs,claimProofTimeoutMs,claimDeadlineAt-Date.now()))},read)).value;
    const claimWork=work=>boundedClaimWork(work,Math.min(claimSignTimeoutMs,claimDeadlineAt-Date.now()));
    const pendingClaim=row=>json(res,202,pendingV3Claim({row,mint,collectionSignature,category,level,cluster:solanaCluster}));
    const recovered=await recoverRecipientV3Claim({recipientClaim,kind,level,claimSession,settled,
      collectionSignature,state,store,ledger,solanaCluster,mint,programId,launch,authority,claimRead,loadFunding,retryState});
    if(recovered)return json(res,recovered.status,recovered.data);
    if(walletFundingClaim&&!xWalletFunding&&input?.walletSignedTransaction&&!preparationAvailable(res)
      &&!state[ledger]?.[kind==='referral'?`${collectionSignature}:${level}`:collectionSignature]?.signature)
      return json(res,409,{code:'WALLET_CLAIM_PREPARATION_REQUIRED',error:'This signing preparation is unavailable. Recover any original payment before preparing again.'});
    let verified,commitReconciliation;
    try {
      const completed=await verifyRecipientFunding({connectionFactory:scopedConnectionFactory,url:solanaRpcUrl,store,
        timeoutMs:walletFundingClaim?Math.max(1,Math.min(proofTimeoutMs,claimDeadlineAt-Date.now())):proofTimeoutMs,
        verifyReadiness,rewardChainFactory,loadSettlement,programId,cluster:solanaCluster,approvedHash,mint,
        launch,collection,collectionSignature,kind,residualHash,authority,state,settled});
      verified=completed.value;
      commitReconciliation=completed.commit;
    } catch(error) {
      if(error?.code!=='V3_PROOF_TIMEOUT')throw error;
      return json(res,503,{error:error.message,code:error.code,retryable:true});
    }
    if(verified.rejection)return json(res,verified.rejection.status,{error:verified.rejection.error});
    if(walletFundingClaim&&!walletClaimCurrent())return json(res,401,{error:'Your wallet claim expired. Sign in again before preparing it.'});
    const {readiness,proof}=verified;
    state=verified.state;settled=verified.settled;
    if(!xWalletFunding&&kind==='creator-reward'&&state.v3CreatorRewardFunding?.[collectionSignature]?.xWalletPreFunding&&state.v3CreatorRewardFunding[collectionSignature].status!=='finalized')return json(res,409,{code:'X_WALLET_ORIGINAL_PENDING',originalOnly:true,error:'This X funding source is reserved for its receiving-wallet approval.'});
    // Account initialization and broadcasts retain their own journal/recovery
    // behavior and never inherit the read-only proof deadline.
    const connection=scopedConnectionFactory(solanaRpcUrl);
    const chain=rewardChainFactory({connection,programId,authority,cluster:solanaCluster,
      expectedProgramDataSha256:approvedHash});
    let plan;
    try { plan = v3AllocationPlan({ launch, cluster:solanaCluster, settlement:{ ...proof,
      position:settled.allocationPlan?.allocationVersion===2?proof.position:undefined,programId,
      collectionSignature, settlementSignature:settled.settlementSignature } }); }
    catch { return json(res, 409, { error:'The signed V3 allocation cannot be reconstructed.' }); }
    if (!isDeepStrictEqual(plan, settled.allocationPlan)) {
      return json(res, 409, { error:'The saved V3 allocation differs from finalized chain evidence.' });
    }
    try { await commitReconciliation(); }
    catch(error) { return json(res,409,{error:String(error.message||error)}); }
    const originalPlan=plan;
    let residual=null;
    if(residualHash){
      try{
        if(!proof.position)throw new Error('Finalized cumulative settlement position is required.');
        residual=v3ResidualAllocation({state,collectionSignature,residualPlanHash:residualHash,
          canonicalTarget:v3AllocationPlan({launch,settlement:{...proof,programId,collectionSignature,
            settlementSignature:settled.settlementSignature}})});
        plan=residual.allocation;
      }catch(error){return json(res,409,{error:String(error.message||error)});}
    }
    let entitlement = null;
    if (kind === 'referral') {
      try { entitlement = v3ReferralEntitlement({ settlement:settled, plan, level }); }
      catch { return json(res, 409, { error:'The V3 referral attribution is invalid.' }); }
      if (!entitlement) return json(res, 409, { error:'No inviter frozen at the first qualified V3 fee event has a payable allocation for this level.' });
      if (claimSession.wallet !== entitlement.recipient)
        return json(res, 403, { error:'This referral reward belongs to a different wallet.' });
    }
    if (kind === 'holder-reward' && holderShareFundedByCombinedRecord(state, collectionSignature, plan.creatorDirected))
      return json(res, 409, { error:'The holder share was already funded by an earlier combined reward funding.' });
    // X funding is X-only; a stored combined record keeps its own amount so it still verifies.
    const priorReward = kind === 'creator-reward' && !residualHash ? state.v3CreatorRewardFunding?.[collectionSignature] : null;
    const priorRewardAmount = /^[1-9]\d*$/.test(String(priorReward?.amount || '')) ? BigInt(priorReward.amount) : null;
    const amount = kind === 'referral' ? BigInt(entitlement.amount)
      : kind === 'operations' ? BigInt(plan.protocol.operationsLamports)
      : kind === 'community' ? BigInt(plan.protocol.communityLamports)
      : kind === 'holder-reward' ? BigInt(plan.creatorDirected.holderLamports)
      : kind === 'creator-reward' ? (residualHash ? BigInt(plan.creatorDirected.holderLamports)
        + BigInt(plan.creatorDirected.xLamports) : priorRewardAmount ?? BigInt(plan.creatorDirected.xLamports))
        : BigInt(plan.creatorDirected.walletLamports);
    if (amount <= 0n) return json(res, 409, { error:'This settlement has no payable allocation for this category.' });
    if(kind==='creator-reward'&&!automatic&&!xWalletFunding&&BigInt(plan.creatorDirected.xLamports)>0n&&!state[ledger]?.[residual?.ledgerKey||collectionSignature]?.signature)return json(res,409,{code:'X_WALLET_APPROVAL_REQUIRED',error:'X setup and funding require the receiving wallet to approve its network fees.'});
    let operationsRecipient;
    if (kind === 'operations') {
      try { operationsRecipient = new PublicKey(env.FUNDED_V3_OPERATIONS_RECIPIENT); }
      catch { return json(res, 503, { error:'The approved Devnet operations recipient is not configured.' }); }
    }
    const recipient = kind === 'referral' ? new PublicKey(entitlement.recipient)
      : kind === 'operations' ? operationsRecipient
      : kind === 'creator-wallet' ? new PublicKey(launch.creatorWallet)
      : kind==='creator-reward'&&(xWalletFunding||state[ledger]?.[residual?.ledgerKey||collectionSignature]?.signature)?rewardAddresses({programId,authority:authority.publicKey,mint}).vault:await chain.ensureVault(mint);
    const withdrawalId = residualHash?residualDisbursementId(kind,settled.settlementSignature,residualHash)
      :v3DisbursementId(kind === 'referral' ? `referral-${level}` : kind,settled.settlementSignature);
    const ledgerKey = residual?.ledgerKey||(kind === 'referral' ? `${collectionSignature}:${level}` : collectionSignature);
    const residualMetadata=residualHash?{residualPlanHash:residualHash}:{};
    const protectedPolicy = readiness.protectedPolicy === true;
    const operatorSigned=automatic||recipientClaim;
    if(recipientClaim&&!protectedPolicy)return json(res,409,{error:'User claims require a verified protected payout policy.'});
    if(operatorSigned&&!protectedPolicy)return json(res,409,{error:'Automatic payouts require protected on-chain shares.'});
    const beneficiary = kind === 'creator-wallet' ? 0 : kind === 'creator-reward' || kind === 'holder-reward' ? 1
      : category + 2;
    const holderAmount = kind === 'holder-reward' ? amount
      : kind === 'creator-reward' ? (residualHash ? BigInt(plan.creatorDirected.holderLamports)
        : priorRewardAmount === null || priorRewardAmount === BigInt(plan.creatorDirected.xLamports) ? 0n
          : priorReward.holderAmount === undefined ? BigInt(plan.creatorDirected.holderLamports) : BigInt(priorReward.holderAmount))
      : 0n;
    const payoutInput = { programId, mint, authority:authority.publicKey,
      creator:launch.creatorWallet, withdrawalId, category, amount, recipient,split:launch.pumpFeeRoute.protocolSplit,auto:operatorSigned };
    const payout = protectedPolicy
      ? buildV3PolicyDisbursement({ ...payoutInput, beneficiary, holderAmount })
      : buildMintRouterV3DisbursementInstruction(payoutInput);
    const approval = protectedPolicy && ['referral','operations'].includes(kind)
      ? buildV3PolicyApproval({ ...payoutInput, beneficiary }) : null;
    const payoutInstructions = approval ? [approval.instruction, payout.instruction]
      : payout.instruction;
    const loadProof = async (signature,row=null) => {
      const proof=await loadRowFunding(loadFunding,row,{ connection, signature, programId, mint,cluster:solanaCluster,
      authority:authority.publicKey, creator:launch.creatorWallet,
      initialAuthority:launch.pumpFeeRoute.initialAuthority,
      withdrawalId, category, amount, recipient, split:launch.pumpFeeRoute.protocolSplit,
        protectedPolicy, beneficiary, holderAmount },collectionSignature);
      return financialRecordNetwork(proof,solanaCluster,{legacyDevnet:true})?proof:null;
    };
    const enrollHolderPool = async funded => {
      if (!['creator-reward','holder-reward'].includes(kind) || holderAmount === 0n) return;
      if (!funded?.balanceDeltaVerified || funded.amount !== String(amount)
        || funded.recipient !== recipient.toBase58())
        throw new Error('Holder pool enrollment requires exact finalized V3 reward funding.');
      if (!rewardStore) throw new Error('V3 holder reward ledger is unavailable.');
      const activatedAt = Number(launch.createdTimestamp);
      const fundedAt = Math.floor(Date.parse(funded.finalizedAt) / 1000);
      if (!Number.isSafeInteger(activatedAt) || activatedAt <= 0
        || !Number.isSafeInteger(fundedAt) || fundedAt < activatedAt)
        throw new Error('Verified launch and funding times are required for holder enrollment.');
      const scheduler = schedulerFactory({ store:rewardStore, chain,
        indexer:{ capture:async () => { throw new Error('Funding enrollment does not capture holder snapshots.'); } } });
      const existingProgram = (await rewardStore.read()).programs?.[mint];
      const qaShort = qaShortHolderMintSelected(mint, solanaCluster, env);
      const qaMinimums = qaHolderMinimums(mint, solanaCluster, env);
      const eligibilityPolicy = qaMinimums ? QA_HOLDER_POLICY : 'usd-20-hourly-v1';
      if (qaShort) holderFundingMinimumLamports({ mint, periodSeconds:300,
        eligibilityPolicy, qaMinimums },
        { ...env, SOLANA_CLUSTER:'devnet' });
      if (existingProgram && (existingProgram.activatedAt !== activatedAt
        || existingProgram.asset !== 'SOL'))
        throw new Error('Holder schedule conflicts with the verified V3 launch.');
      if (qaShort && existingProgram && ![300, 3600, 86400]
        .includes(existingProgram.periodSeconds))
        throw new Error('The QA holder schedule conflicts with an existing reward period.');
      const periodSeconds = qaShort ? 300 : AUTOMATIC_REWARDS.periodSeconds;
      const excludedWallets = [...new Set([
        ...(existingProgram?.excludedWallets || []), recipient.toBase58()])];
      if (!existingProgram || existingProgram.periodSeconds !== periodSeconds
        || existingProgram.eligibilityPolicy !== eligibilityPolicy
        || JSON.stringify(existingProgram.qaMinimums || null) !== JSON.stringify(qaMinimums)
        || !existingProgram.excludedWallets?.includes(recipient.toBase58())) {
        const firstPeriodStart = !existingProgram || existingProgram.periodSeconds !== periodSeconds
          || existingProgram.eligibilityPolicy !== eligibilityPolicy
          || JSON.stringify(existingProgram.qaMinimums || null) !== JSON.stringify(qaMinimums)
          ? Math.ceil(Math.max(activatedAt, fundedAt, Math.floor(Date.now() / 1000)) / periodSeconds) * periodSeconds
          : existingProgram.firstPeriodStart;
        await scheduler.register({ mint, asset:'SOL', activatedAt,
          excludedWallets, eligibilityPolicy, qaMinimums,
          periodSeconds, sampleIntervalSeconds:qaShort ? 60 : AUTOMATIC_REWARDS.sampleIntervalSeconds,
          payoutDelaySeconds:0, firstPeriodStart });
      }
      await scheduler.recordFundedPool({ id:`v3:${ledgerKey}`,
        mint, asset:'SOL', amount:plan.creatorDirected.holderLamports,
        fundingSignature:funded.signature, balanceDeltaVerified:true, fundedAt });
    };
    const existing = state[ledger]?.[ledgerKey];
    if (existing?.batch && existing.status !== 'finalized')
      return json(res, 409, { error:'This payout is part of a combined claim. Use the combined claim to finish it.' });
    if(existing&&!financialRecordNetwork(existing,solanaCluster,{legacyDevnet:true}))
      return json(res,409,{error:'The saved payout belongs to a different network.'});
    if (kind === 'referral' && existing && (existing.recipient !== recipient.toBase58()
      || existing.amount !== String(amount) || existing.category !== category))
      return json(res, 409, { error:'The saved V3 payout conflicts with its immutable entitlement.' });
    const minimum=kind==='referral'&&!existing?referralClaimMinimumLamports(solanaCluster,env):0n;if(amount<minimum)/* a saved claim is always finished */return json(res,409,{code:'REFERRAL_BELOW_MINIMUM',error:referralMinimumMessage(minimum),minimumLamports:String(minimum)});
    if (existing?.status === 'finalized') {
      const verified = await loadProof(existing.signature,existing);
      if (!verified) return json(res, 409, { error:'Saved V3 funding lacks finalized proof.' });
      await enrollHolderPool(existing);
      return json(res, 200, existing);
    }
    if(xWalletFunding&&(!existing?.signature||existing.xWalletPreFunding)){
      const result=await xWalletPrefunding({store,connection,authority,programId,approvedHash,mint,launch,sources:[{source:collectionSignature,amount:String(amount)}],wallet:input.claimFeePayer,input,
        expiresAt:claimDeadlineAt,operationsRecipient:env.FUNDED_V3_OPERATIONS_RECIPIENT,verifyReadiness,loadFunding,readOuterUserFees:req.internalXOuterFeeReader,authorize:walletClaimCurrent});
      return json(res,result.status,result.data);
    }
    if (existing?.signature && !recipientClaim) {
      const funded = await loadProof(existing.signature,existing);
      if (funded) {
        const result = await store.update(current => {
          const row = current[ledger]?.[ledgerKey];
          if (row?.signature !== existing.signature) return null;
          return current[ledger][ledgerKey] = { ...funded,
            collectionSignature, ...residualMetadata, ...(level ? { level } : {}), status:'finalized', finalizedAt:new Date().toISOString() };
        });
        if (!result) return json(res, 409, { error:'Funding state changed during recovery.' });
        await enrollHolderPool(result);
        return json(res, 200, result);
      }
      if(kind==='creator-reward')return json(res,409,{status:'verification-pending',code:'X_WALLET_ORIGINAL_PENDING',signature:existing.signature,originalOnly:true,retryable:true});
      const retry = await retryState({ connection, signatures:[existing.signature],
        blockhash:existing.blockhash,receiptAddress:existing.receiptAddress,lastValidBlockHeight:existing.lastValidBlockHeight });
      if (!retry.retry) return json(res, 409, { error:retry.reason });
    }
    if(walletFundingClaim&&!walletClaimCurrent())
      return json(res,401,{error:'Your wallet sign-in expired. Sign in again to claim.'});
    if(operatorSigned){
      const automationInput={programId,mint,creator:launch.creatorWallet,
        policy:(launch.pumpFeeRoute.protocolSplit?.agencyPercent!==undefined?deriveAgencyPolicyV3:deriveMintPolicyV3)(programId,mint).address,
        recipients:[env.FUNDED_V3_OPERATIONS_RECIPIENT,...[0,1,2].map(index=>settled.referralUpline?.[index]||PublicKey.default)]};
      if(walletFundingClaim){
        try{
          const setup=await initializeClaimAutomation({store,connection,authority,input:automationInput,read:claimRead,run:claimWork,
            submit:submitTransaction,retryState,submissionTimeoutMs:()=>Math.max(1,Math.min(claimSubmissionTimeoutMs,claimSignTimeoutMs,claimDeadlineAt-Date.now())),
            authorize:current=>walletClaimCurrent()
              &&isDeepStrictEqual(current.v3Settlements?.[collectionSignature]?.allocationPlan,originalPlan)
              &&(!recipientClaim||(kind==='creator-wallet'?current.launches?.[mint]?.creatorWallet===claimSession.wallet
                :current.v3Settlements?.[collectionSignature]?.referralUpline?.[level-1]===claimSession.wallet))});
          if(!setup.ready)return json(res,503,{error:'Payout setup is pending verification. Check this claim again.',
            code:'V3_AUTOMATION_INITIALIZING',retryable:true,initializationSignature:setup.initializationSignature});
        }catch{return json(res,503,{error:'Payout setup could not be verified. Retry this claim shortly.',retryable:true});}
      }else await ensureAutomation({connection,authority,...automationInput});
    }
    const financialBaseline=residual?structuredClone({wallet:state.v3CreatorWalletPayout||{},reward:state.v3CreatorRewardFunding||{}}):null;
    if(residual){
      try{
        const reviewed=await reviewResiduals({store,connection,mint,loadSettlement,loadFunding,cluster:solanaCluster,
          ignorePendingResidual:existing?.signature?{bucket:ledger,key:ledgerKey,signature:existing.signature}:null});
        const source=reviewed.sources.find(row=>row.collectionSignature===collectionSignature);
        const indexes=kind==='creator-wallet'?[0]:[1,2];
        if(!source||!isDeepStrictEqual(source.target,residual.source.target)
          ||indexes.some(index=>source.unreleasedLamports[index]!==residual.source.unreleasedLamports[index]))
          throw new Error('The reviewed residual is no longer fully unpaid; review its current balances.');
      }catch(error){return json(res,409,{error:String(error.message||error)});}
    }
    if (kind === 'referral' || kind === 'operations') {
      const readBalances=connection=>Promise.all([connection.getBalance(recipient,'finalized'),connection.getMinimumBalanceForRentExemption(0,'finalized')]);
      let balance,rentMinimum;
      try{[balance,rentMinimum]=recipientClaim?await claimRead(({connection})=>readBalances(connection)):await readBalances(connection);}
      catch(error){if(!recipientClaim)throw error;return json(res,503,{error:'Payout recipient balances could not be verified. Retry shortly.',retryable:true});}
      if (BigInt(balance) + amount < BigInt(rentMinimum))
        return json(res, 409, { error:'The payout recipient needs a funded Devnet wallet before this small SOL payout can satisfy account rent.',
          recipient:recipient.toBase58(), minimumTopUpLamports:String(BigInt(rentMinimum) - BigInt(balance)) });
    }
    if (!operatorSigned&&!input?.creatorSignedTransaction) {
      const latest = await connection.getLatestBlockhash('finalized');
      return json(res, 202, { status:'awaiting-creator-signature', mint,
        collectionSignature, ...residualMetadata, ...(level ? { level } : {}), amountLamports:String(amount),
        recipient:recipient.toBase58(),
        transaction:prepareTransaction({ instruction:payoutInstructions,
          authority:authority.publicKey, blockhash:latest.blockhash }),
        lastValidBlockHeight:latest.lastValidBlockHeight });
    }
    // Claims are paid for by the claimer's wallet (for X funding, the X owner's receiving wallet).
    const walletPayer=recipientClaim?claimSession.wallet:automatic&&kind==='creator-reward'&&input?.claimFeePayer||null;
    // Manual claims: the app signs first (readiness, simulation, payout signature), the wallet last.
    let presign=null;const stop=answer=>answer&&json(res,...answer),steps={claimRead,verifyReadiness,programId,solanaCluster,approvedHash,mint,launch,router:collection.router,store,state,ledger,ledgerKey,
      recover:current=>recoverRecipientV3Claim({recipientClaim,kind,level,claimSession,settled,collectionSignature,state:current,store,ledger,solanaCluster,mint,programId,launch,authority,claimRead,loadFunding,retryState})};
    if(walletPayer&&!recipientClaim&&!input?.walletSignedTransaction){
      const request=await walletClaimRequest({claimRead,wallet:walletPayer,instructions:payoutInstructions,
        details:{mint,collectionSignature,amountLamports:String(amount),recipient:recipient.toBase58()}});
      json(res,...request);if(request[1].status!=='awaiting-wallet-signature'||!(input=await awaitWalletInput(res)))return true;
      if(!walletClaimCurrent())return json(res,401,{error:'Sign in with the earning wallet again.'});
      if(stop(await claimOriginalAnswer(steps)||await claimReadinessAnswer(steps)))return true;
    }
    if(walletPayer&&recipientClaim){
      if(!preparationAvailable(res))return json(res,409,{code:'WALLET_APPROVAL_EXPIRED',error:'This approval expired. Claim again to approve a fresh one.'});
      if(stop(await claimReadinessAnswer(steps)))return true;
      let prepared;try{prepared=await appFirstClaimRequest({claimRead,wallet:walletPayer,instructions:payoutInstructions,signers:[authority],
        details:{mint,collectionSignature,...(level?{level}:{}),amountLamports:String(amount),recipient:recipient.toBase58()}});}
      catch(error){return json(res,error?.status||503,{error:error?.status?error.message:'This claim could not be prepared. Retry shortly.',retryable:true});}
      json(res,...prepared.response);if(prepared.response[1].status!=='awaiting-wallet-signature'||!(input=await awaitWalletInput(res)))return true;
      presign=prepared.presigns[0];
      if(!walletClaimCurrent())return json(res,401,{error:'Sign in with the earning wallet again.'});
      if(stop(await claimOriginalAnswer(steps)))return true;
    }
    let latest=null,walletSigned=null;
    try{
      if(walletPayer){
        walletSigned=presign?completeAppFirst({signed:input.walletSignedTransaction,presign}).transaction:verifyWalletPaidClaim({signedTransaction:input.walletSignedTransaction,instructions:payoutInstructions,wallet:walletPayer,authority:authority.publicKey});
        // An app-first claim carries its prepared lifetime: no chain read before it is journaled and sent.
        const expiry=presign?presign.lastValidBlockHeight:await claimRead(({connection})=>walletClaimExpiry(connection,walletSigned));
        if(expiry===null)return json(res,409,{error:'The wallet approval expired. Claim again.',code:'WALLET_APPROVAL_EXPIRED'});
        latest={lastValidBlockHeight:expiry};
      }else if(operatorSigned)latest=recipientClaim?await claimRead(({connection})=>connection.getLatestBlockhash('finalized')):await connection.getLatestBlockhash('finalized');}
    catch(error){if(error?.status)return json(res,error.status,{error:error.message,...(error.code?{code:error.code}:{})});if(!recipientClaim)throw error;return json(res,503,{error:'A recent payout blockhash is unavailable. Retry shortly.',retryable:true});}
    const transaction = walletSigned || (operatorSigned ? new Transaction({feePayer:authority.publicKey,
      recentBlockhash:latest.blockhash})
      .add(...(Array.isArray(payoutInstructions)?payoutInstructions:[payoutInstructions]))
      : verifyTransaction({ signedTransaction:input.creatorSignedTransaction,
        instruction:payoutInstructions, authority:authority.publicKey,creator:launch.creatorWallet }));
    try{
      if(presign){/* Already carries the payout signature from preparation. */}else if(walletFundingClaim)await claimWork(()=>signTransaction(transaction,[authority],{mode:'partial'}));
      else await signTransaction(transaction,[authority],{mode:'partial'});
    }catch(error){if(!walletFundingClaim)throw error;return json(res,503,{error:'Payout signing did not finish. Retry this claim shortly.',retryable:true});}
    const signature = bs58.encode(transaction.signature);
    const locked = await store.update(current => {
      if(walletFundingClaim&&!walletClaimCurrent())return false;
      if(recipientClaim && claimSession.expiresAt <= Date.now())return false;
      if(recipientClaim&&kind==='creator-wallet'&&current.launches?.[mint]?.creatorWallet!==claimSession.wallet)return false;
      const row = current[ledger]?.[ledgerKey];
      let currentEntitlement = entitlement;
      if (kind === 'referral') {
        try { currentEntitlement = v3ReferralEntitlement({ settlement:current.v3Settlements?.[collectionSignature],
          plan:current.v3Settlements?.[collectionSignature]?.allocationPlan, level }); }
        catch { return false; }
      }
      if (current.v3Settlements?.[collectionSignature]?.status !== 'finalized'
        || !isDeepStrictEqual(current.v3Settlements[collectionSignature].allocationPlan,originalPlan)
        ||residual&&(!isDeepStrictEqual(current.v3AllocationResidualPlans?.[residualHash],residual.approval)
          ||!isDeepStrictEqual(current.v3CreatorWalletPayout||{},financialBaseline.wallet)
          ||!isDeepStrictEqual(current.v3CreatorRewardFunding||{},financialBaseline.reward))
        || row?.xWalletPreFunding || row?.status === 'finalized' || row?.signature !== existing?.signature
        || kind === 'referral' && (currentEntitlement?.recipient !== entitlement.recipient
          || currentEntitlement?.amount !== entitlement.amount)) return false;
      current[ledger] ||= {};
      current[ledger][ledgerKey] = { status:'verification-pending',
        signature, collectionSignature, ...residualMetadata, mint, category, ...(level ? { level } : {}),
        recipient:recipient.toBase58(), amount:String(amount),
        cluster:solanaCluster,programId,signedTransaction:transaction.serialize().toString('base64'),
        receiptAddress:payout.withdrawal.toBase58(),...(latest?{lastValidBlockHeight:latest.lastValidBlockHeight}:{}),
        blockhash:transaction.recentBlockhash, startedAt:new Date().toISOString() };
      return true;
    });
    if (!locked) return json(res, 409, { error:'V3 funding state changed before submission.' });
    let submitted,funded;
    if(walletFundingClaim){
      // The durable signed journal is the broadcast guard. An in-flight send
      // may settle after this response, so recovery retains its exact ID.
      try{
        if(!walletClaimCurrent())return pendingClaim({signature,recipient:recipient.toBase58(),amount:String(amount)});
        // The journaled app-first original is sent byte-for-byte at once; an expired one never lands and recovery returns it.
        if(presign){await sendExact(connection,transaction.serialize());submitted=signature;}
        else submitted=await submitTransaction({connection,transaction,authority,automatic:true,
          waitForFinalization:false,timeoutMs:Math.max(1,Math.min(claimSubmissionTimeoutMs,claimDeadlineAt-Date.now()))});
        if(submitted!==signature)return pendingClaim({signature,recipient:recipient.toBase58(),amount:String(amount)});
        funded=await claimRead(({connection})=>loadFunding({connection,signature,programId,mint,cluster:solanaCluster,
          authority:authority.publicKey,creator:launch.creatorWallet,initialAuthority:launch.pumpFeeRoute.initialAuthority,
          withdrawalId,category,amount,recipient,split:launch.pumpFeeRoute.protocolSplit,protectedPolicy,beneficiary,holderAmount}));
      }catch{return pendingClaim({signature,recipient:recipient.toBase58(),amount:String(amount)});}
      if(!funded||!financialRecordNetwork(funded,solanaCluster,{legacyDevnet:true})||funded.balanceDeltaVerified!==true
        ||funded.signature!==signature||funded.mint!==mint||funded.programId!==programId
        ||funded.recipient!==recipient.toBase58()||funded.amount!==String(amount)||funded.category!==category)
        return pendingClaim({signature,recipient:recipient.toBase58(),amount:String(amount)});
    }else{
      submitted=await submitTransaction({connection,transaction,authority,automatic:operatorSigned});
      if(submitted!==signature)throw new Error('Finalized V3 funding signature changed.');
      funded=await loadProof(submitted);
      if(!funded)throw new Error('Finalized V3 disbursement proof is unavailable; reconcile before retrying.');
    }
    const result = await store.update(current => {
      const row = current[ledger]?.[ledgerKey];
      if (row?.signature !== submitted || row.status !== 'verification-pending') return null;
      return current[ledger][ledgerKey] = { ...funded,
        collectionSignature, ...residualMetadata, ...(level ? { level } : {}), status:'finalized', finalizedAt:new Date().toISOString() };
    });
    if (!result) return json(res, 409, { error:'Finalized funding state changed; reconcile its signature.' });
    await enrollHolderPool(result);
    return json(res, 200, result);
    }
    if(!walletFundingClaim||xWalletFunding)return executeFunding(res);
    return runClaimJob({key:`${kind}:${mint}:${collectionSignature}:${level||''}:${claimSession?.wallet||input.claimFeePayer}:${programId}:${approvedHash}`,
      input,deadlineAt:claimDeadlineAt,res,start:target=>executeFunding(target)});
  };
}
