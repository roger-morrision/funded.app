import { createHash } from 'node:crypto';
import {admitGenerationHttpSources}from'../devnet-generation-http.mjs';
import {assertQaAncillaryActor} from '../community-qa-ancillary-budget.mjs';
import { isDeepStrictEqual } from 'node:util';
import { Connection, PublicKey, Transaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { createAutomaticRewardChain, rewardAddresses } from '../automatic-reward-chain.mjs';
import { createRewardScheduler } from '../reward-scheduler.mjs';
import { loadFinalizedV3Settlement } from '../v3-settlement-proof.mjs';
import { loadFinalizedV3RewardFunding } from '../v3-reward-funding-proof.mjs';
import { v3AllocationPlan } from '../v3-allocation-plan.mjs';
import { allowedAuthOrigin } from '../x-auth.mjs';
import { verifyMintPolicyV3Account } from '../../mint-router-v3.js';
import {parseV3SourceKey,v3ResidualAllocation,residualDisbursementId} from '../v3-residual-source.mjs';
import {financialRecordNetwork} from '../financial-network.mjs';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {expectedCreatorRewardAmount,creatorRewardHolderLamports} from '../v3-reward-funding-records.mjs';
import {xBatchId} from '../v3-x-claim-batch.mjs';
import {loadRowFunding} from '../v3-batch-funding.mjs';
import {prepareXBatch} from '../v3-x-batch-prepare.mjs';
import {createXBatchClaimJobs} from './v3-x-batch-claim-jobs.mjs';
import {createXClaimRpcScope} from '../x-claim-rpc-scope.mjs';
import {WALLET_SIGNATURE_STATUS} from '../wallet-paid-claim.mjs';
import {allowsXFundingPayer,xClaimSourceHash,xClaimFundingFees,createXClaimOuterFeeReader} from '../x-wallet-claim-source.mjs';
import {xWalletContext,requireXWalletOriginal} from '../x-wallet-reward-proof.mjs';
import {expiryObjectHash} from '../reward-expiry-attempt.mjs';
import {projectXWalletPending,projectXWalletApproval,refusedXWalletPublicResponse} from '../x-wallet-public-response.mjs';
import {trackProcessOperation} from '../process-lifecycle.mjs';
import {awaitingAutomaticXFunding} from '../custody-funding-kinds.mjs';
import {sendApprovedXEarly} from '../x-wallet-early-send.mjs';

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const OUTER_FEES=Symbol('captured-X-outer-fee-scope');
const RPC_SCOPE=Symbol('X-claim-execute-RPC-scope');
// Both the X identity and the receiving wallet must already be signed in.
// A claim binds that wallet once. Every fresh setup/funding/payment network
// fee requires an explicit receiving-wallet signature; old originals only reconcile.
export function createV3XClaimRoutes({ store, rewardStore, generation, xSession,
  referralSession = async () => null, v3AuthorityKeypair, solanaCluster, solanaRpcUrl,
  respond, env = process.env, fundCreatorReward = null, fundXRewardsBatch = null,
  connectionFactory = (url, options = 'finalized') => new Connection(url, options),
  rewardChainFactory = createAutomaticRewardChain,
  schedulerFactory = createRewardScheduler,
  loadSettlement = loadFinalizedV3Settlement,
  loadFunding = loadFinalizedV3RewardFunding,
  verifyPolicy = verifyMintPolicyV3Account,
  originAllowed = allowedAuthOrigin, body = async () => ({}),jobWaitMs=25000,deadlineMs=240000 }) {
  const claimBody = async req => req.claimBody ??= (await body(req)) || {};
  const rpcScope=req=>req[RPC_SCOPE]??=createXClaimRpcScope(connectionFactory,solanaRpcUrl);
  const readXSession=req=>trackProcessOperation('x-claim-x-session',()=>xSession(req));
  const readWalletSession=req=>trackProcessOperation('x-claim-wallet-session',()=>referralSession(req));
  const receivingWalletCurrent=async(req,res,wallet)=>{
    const input=await claimBody(req);
    if(!Object.hasOwn(input,'expectedReceivingWallet')||input.expectedReceivingWallet===wallet)return true;
    json(res,409,{code:'WALLET_CLAIM_CHANGED',error:'Your connected receiving wallet changed. Refresh Rewards and start the claim with your current wallet.'});return false;
  };
  const sessionsCurrent = async (req, {userId, wallet, deadline}) => {
    const [currentX, currentWallet] = await Promise.all([readXSession(req), readWalletSession(req)]);
    return Date.now() < deadline && String(currentX?.user?.id || '') === userId && currentWallet?.wallet === wallet
      && Number.isFinite(currentWallet?.expiresAt) && currentWallet.expiresAt > Date.now();
  };
  const {json,awaitWalletInput,claimDeadline,handleBatchJob}=createXBatchClaimJobs({respond,waitMs:jobWaitMs,deadlineMs,
    store,rewardStore,generation,solanaCluster,originAllowed,env,xSession,referralSession,sessionsCurrent,claimBody,receivingWalletCurrent,executeBatch,
    sendApprovalEarly:(req,args)=>sendApprovedXEarly({store,rewardStore,connection:rpcScope(req)(),...args})});
  const fundingReply=(res,result,binding)=>{
    try{
      if(result.data?.status===WALLET_SIGNATURE_STATUS){if(result.status!==202)throw Error('Approval response status differs.');return json(res,202,{...projectXWalletApproval(result.data,{...binding,phases:['automation','vault','funding']}),step:'x-funding'});}
      if(!Number.isInteger(result.status)||result.status!==202&&(result.status<400||result.status>599))throw Error('Pending response status differs.');
      return json(res,result.status,projectXWalletPending(result.data,binding));
    }catch{return json(res,409,refusedXWalletPublicResponse(binding));}
  };
  async function walletBinding({mint,userId,wallet,sources}){
    const current=await store.read(),args={mint,userId,wallet,sources};
    return{wallet,userId,sourceHash:xClaimSourceHash(current,args),...xClaimFundingFees(current,{sources,wallet})};
  }
  async function payWalletX({req,res,schedule,scheduler,mint,userId,wallet,sources,connection,authority,programId,approvedHash,readOuterUserFees}){
    if(schedule.feePayerMode!=='recipient-wallet-v1'){
      await scheduler.execute(Math.floor(Date.now()/1000),[schedule.id]);
      const payment=(await rewardStore.read()).schedules?.[schedule.id]?.payments?.[wallet];
      if(payment?.status==='paid')return payment;
      json(res,409,{status:'verification-pending',code:'X_LEGACY_ORIGINAL_RECONCILIATION_REQUIRED',mint,wallet,originalOnly:true,
        error:'This X claim retains its earlier authority-paid original state. Reconcile that original; it cannot be converted into a new wallet-paid attempt.'});return null;
    }
    const args={mint,userId,wallet,sources},deadline=Math.min(claimDeadline(res),res.walletClaimDeadlineAt??Infinity);
    const assertCurrent=async()=>{
      const [x,w,current]=await Promise.all([
        readXSession(req),readWalletSession(req),trackProcessOperation('x-claim-source-read',()=>store.read()),
      ]);
      if(Date.now()>=deadline||String(x?.user?.id||'')!==userId||w?.wallet!==wallet||!Number.isFinite(w.expiresAt)||w.expiresAt<=Date.now()
        ||xClaimSourceHash(current,args)!==schedule.xClaim.sourceHash)throw Error('The exact X source or signed-in receiving wallet changed.');
    };
    try{
      await assertCurrent();const input=await claimBody(req);
      const requestApproval=async request=>{
        if(input.walletSignedTransaction&&input.walletApprovalId===request.walletApprovalId)return input;
        if(input.walletSignedTransaction&&input.walletApprovalId){
          const state=await store.read(),saved=(await rewardStore.read()).schedules?.[schedule.id],prior=Object.values(saved?.xWalletAttempts||{}).find(a=>a.walletApprovalId===input.walletApprovalId&&a.state==='verified');
          let signature;try{signature=bs58.encode(Transaction.from(Buffer.from(input.walletSignedTransaction,'base64')).signature);}catch{}
          const funded=sources.some(source=>state.v3CreatorRewardFunding?.[source]?.signature===signature
            ||state.v3CreatorRewardFunding?.[source]?.xWalletFeeProofs?.some(p=>p.signature===signature));
          if(!prior&&!funded)throw Object.assign(Error('This wallet approval belongs to another X claim phase.'),{code:'WALLET_CLAIM_CHANGED'});
        }
        return undefined;
      };
      const walletChain=rewardChainFactory({connection,programId,authority,cluster:solanaCluster,expectedProgramDataSha256:approvedHash,
        xWalletClaim:{plan:schedule,store:rewardStore,assertCurrent,requestApproval,readOuterUserFees,walletApprovalId:input.walletSignedTransaction?input.walletApprovalId:undefined}});
      if(typeof walletChain.executeWalletX!=='function')throw Error('The reviewed X wallet-fee runtime is unavailable.');
      return await walletChain.executeWalletX(schedule);
    }catch(error){
      if(error.code==='X_WALLET_APPROVAL_REQUIRED'&&error.data){try{json(res,202,{...projectXWalletApproval(error.data,{mint,wallet,authority:String(authority.publicKey),phases:['vault','reserve','cycle','payout']}),step:'x-'+error.data.phase});}catch{json(res,409,refusedXWalletPublicResponse({mint,wallet}));}return null;}
      if(error.code==='X_WALLET_ORIGINAL_PENDING'){try{json(res,409,projectXWalletPending(error.data,{mint,wallet}));}catch{json(res,409,refusedXWalletPublicResponse({mint,wallet}));}return null;}
      json(res,error.code==='WALLET_CLAIM_CHANGED'?409:503,{status:'verification-pending',code:error.code==='WALLET_CLAIM_CHANGED'?error.code:'X_WALLET_CLAIM_PENDING',mint,wallet,
        error:'This exact X claim needs verification. Check its existing approvals and original receipts before signing again.',originalOnly:true,retryable:true});return null;
    }
  }
  // A capture target lets the combined claim run each collection's checks and read its result.
  async function executeBatch(req, res, m) {
    if (solanaCluster !== 'devnet' || !originAllowed(req, env.CORS_ORIGIN))
      return json(res, 403, { error:'V3 X claims require the Devnet app origin.' });
    if (env.FUNDED_V3_X_CLAIMS_ENABLED !== 'true')
      return json(res, 503, { error:'V3 X claims are not activated.' });
    let mint;
    try { mint = new PublicKey(decodeURIComponent(m[1])).toBase58(); }
    catch { return json(res, 400, { error:'A valid V3 mint is required.' }); }
    const session = await xSession(req);
    if (!/^\d{1,24}$/.test(String(session?.user?.id || '')))
      return json(res, 401, { error:'Sign in with the selected X account.' });
    const walletSession = await referralSession(req);
    if (!walletSession?.wallet || !Number.isFinite(walletSession.expiresAt) || walletSession.expiresAt <= Date.now())
      return json(res, 401, { error:'Sign in with your receiving wallet to claim this reward.' });
    const wallet = walletSession.wallet, userId = String(session.user.id);
    if(!await receivingWalletCurrent(req,res,wallet))return true;
    if(!await admitGenerationHttpSources({generation,store,rewardStore,mints:[mint],req,url:{pathname:m[0]},input:await claimBody(req),context:{wallet,userId},respond,res}))return true;
    const deadline = Math.min(walletSession.expiresAt, claimDeadline(res));
    const checkSessions = () => sessionsCurrent(req, {userId, wallet, deadline});
    let state = await store.read();
    const launch = state.launches?.[mint];
    if (!launch?.onchainVerified || String(launch.xUserId) !== userId || launch.pumpFeeRoute?.scope !== 'per-mint-v3')
      return json(res, 403, { error:'This X account does not own the reward for this token.' });
    // An interrupted combined payout finishes first so its members never change.
    const open = [...new Set(Object.values(state.v3XClaims || {}).filter(row => row.mint === mint
      && row.xUserId === userId && row.batchId && row.status !== 'paid').map(row => row.batchId))].sort();
    const existing = (await rewardStore.read()).schedules || {};
    let sources = open.length
      ? Object.entries(state.v3XClaims).filter(([, row]) => row.batchId === open[0]).map(([key]) => key).sort()
      : Object.entries(state.v3Settlements || {}).filter(([key, row]) => row.mint === mint && row.status === 'finalized'
        && row.allocationPlan?.status === 'allocated-not-funded'
        && String(row.allocationPlan.creatorDirected?.xUserId) === userId
        && /^[1-9]\d*$/.test(String(row.allocationPlan.creatorDirected?.xLamports || ''))
        && state.v3XClaims?.[key]?.status !== 'paid' && !state.v3XClaims?.[key]?.batchId
        && !existing[`direct:x:${key}`]).map(([key]) => key).sort();
    if(sources.length){
      req[OUTER_FEES]=await createXClaimOuterFeeReader({store,mint,userId,wallet,sources,programId:String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID||''),authority:launch.pumpFeeRoute.initialAuthority,approvedHash:String(env.FUNDED_V3_PROGRAM_DATA_SHA256||''),sessionsCurrent:checkSessions,getConnection:rpcScope(req)});
      try{await req[OUTER_FEES]();}catch{return json(res,409,refusedXWalletPublicResponse({mint,wallet}));}
    }
    const forward = async (key, step) => {
      const target = { captured:{},walletClaimDeadlineAt:claimDeadline(res) };
      await handleV3XClaims(req, target, new URL(`http://internal/api/tokens/${encodeURIComponent(mint)}/v3-x-claim/${encodeURIComponent(key)}/${step}`));
      return target.captured.value || { status:503, data:{ error:'X claim check did not finish.' } };
    };
    const executeSingle=async key=>{
      let result=await forward(key,'execute');
      if(result.data?.status===WALLET_SIGNATURE_STATUS&&!result.data.walletApprovalId){
        json(res,result.status,result.data);if(!await awaitWalletInput(res))return null;
        result=await forward(key,'execute');
      }
      return result;
    };
    // A single claim started before batching resumes on its own schedule, never in a batch.
    let resumedPaid = null;
    if (!open.length) for (const [key, row] of Object.entries(state.v3XClaims || {})) {
      if (row.mint !== mint || row.xUserId !== userId || row.batchId || row.status === 'paid' || !existing[`direct:x:${key}`]) continue;
      const resumed = await executeSingle(key);if(!resumed)return true;
      if (resumed.status !== 200) return json(res, resumed.status, resumed.data);
      resumedPaid = { ...resumed.data, collections:[...(resumedPaid?.collections || []), key] };
    }
    // The resumed single claim is this request's answer when nothing else is ready.
    if (!sources.length && resumedPaid) return json(res, 200, resumedPaid);
    if (!sources.length) {
      // A lost final HTTP response must still resolve to its retained paid original.
      const candidates=Object.values(existing).filter(p=>p.kind==='x'&&p.mint===mint&&p.status==='paid'&&p.feePayerMode==='recipient-wallet-v1'&&p.xClaim?.wallet===wallet&&p.xClaim?.userId===userId&&p.batch?.sources?.length>1)
        .sort((a,b)=>String(b.paidAt).localeCompare(String(a.paidAt))||a.id.localeCompare(b.id));
      if(candidates.length){
        const saved=candidates[0],payment=saved.payments?.[wallet],members=saved.batch.sources,keys=members.map(s=>s.source),attempt=saved.xWalletAttempts?.payout;
        try{
          const context=xWalletContext(saved,{programId:String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID||''),authority:launch.pumpFeeRoute.initialAuthority,programDataSha256:String(env.FUNDED_V3_PROGRAM_DATA_SHA256||'')});
          requireXWalletOriginal(attempt,{plan:saved,context});
          if(attempt.state!=='verified'||attempt.proofHash!==expiryObjectHash(attempt.proof)||attempt.signature!==payment?.signature||payment.status!=='paid'||!payment.finalized||!payment.balanceDeltaVerified||!payment.xWalletTransactionVerified
            ||saved.xClaim.sourceHash!==xClaimSourceHash(state,{mint,userId,wallet,sources:keys})||new Set(keys).size!==keys.length
            ||members.some(m=>{const r=state.v3XClaims?.[m.source];return r?.mint!==mint||r.wallet!==wallet||r.xUserId!==userId||r.status!=='paid'||r.batchId!==saved.sourceId||r.fundingSignature!==m.fundingSignature||r.payment?.signature!==payment.signature||r.amountLamports!==m.amount;}))throw Error('Paid X batch differs.');
          return json(res,200,{status:'paid',mint,wallet,collections:keys,amountLamports:saved.manifest.totalAmount,payment,feePayerMode:saved.feePayerMode,originalOnly:true});
        }catch{return json(res,409,{status:'verification-pending',code:'X_WALLET_ORIGINAL_PENDING',mint,wallet,originalOnly:true,error:'The retained X batch needs its exact original proof before it can be reported paid.'});}
      }
      return json(res, 409, { error:'No ready X rewards were found for this token.' });
    }
    if (sources.length === 1) {
      const single = await executeSingle(sources[0]);if(!single)return true;
      return json(res, single.status, single.status === 200 ? { ...single.data, collections:sources } : single.data);
    }
    await assertQaAncillaryActor({store,mint,actor:'x-claim'});
    let authority;
    try { authority = v3AuthorityKeypair(); } catch {}
    const programId = String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || ''), approvedHash = String(env.FUNDED_V3_PROGRAM_DATA_SHA256 || '');
    if (!authority?.publicKey || authority.publicKey.toBase58() !== launch.pumpFeeRoute.initialAuthority)
      return json(res, 503, { error:'The approved V3 reward authority is unavailable.' });
    const connection = rpcScope(req)();
    const chain = rewardChainFactory({ connection, programId, authority, cluster:solanaCluster, expectedProgramDataSha256:approvedHash });
    if (!(await chain.readiness()).constrainedPayouts)
      return json(res, 503, { error:'The approved V3 payout program is not verified.' });
    const {walletSignedTransaction, walletApprovalId} = await claimBody(req);
    let approval = {walletSignedTransaction, walletApprovalId};
    const fundingArgs = {mint, expiresAt:deadline, readOuterUserFees:req[OUTER_FEES]};
    const vault = String(rewardAddresses({programId,authority:authority.publicKey,mint}).vault);
    // Resume existing transfers before grouping any fresh sources. A lone source
    // uses single-source funding and joins the same combined claim after finality.
    for (let round = 0; round <= sources.length; round++) {
      const fundingState = await store.read();
      try { req[OUTER_FEES].assertState(fundingState); }
      catch { return json(res,409,refusedXWalletPublicResponse({mint,wallet})); }
      const rows = fundingState.v3CreatorRewardFunding || {};
      const unfunded = sources.filter(key => !rows[key]);
      const interruptedBatch = Object.values(rows).find(row => row?.mint === mint && row.batch
        && row.recipient === vault && row.category === 0 && row.status !== 'finalized');
      const interruptedSingles = sources.filter(key => rows[key]?.xWalletPreFunding && !rows[key].batch && rows[key].status !== 'finalized');
      const interruptedSingle = interruptedSingles.find(key => Object.values(rows[key].xWalletPreFunding.attempts || {})
        .some(attempt => approval.walletApprovalId && attempt?.walletApprovalId === approval.walletApprovalId)) ?? interruptedSingles[0];
      const single = interruptedSingle ?? (unfunded.length === 1 ? unfunded[0] : null);
      const useBatch = Boolean(interruptedBatch) || !interruptedSingle && unfunded.length > 1;
      if (useBatch ? !fundXRewardsBatch : !single || !fundCreatorReward) break;
      if (sources.some(key => fundingState.v3XClaims?.[key]?.wallet && fundingState.v3XClaims[key].wallet !== wallet))
        return json(res,403,{error:'A selected X reward is already bound to another wallet.'});
      if (!await checkSessions()) return json(res,401,{error:'Your sign-in changed or expired. Sign in again to claim.'});
      const relay = !interruptedBatch || interruptedBatch.xWalletPreFunding?.context?.wallet === wallet;
      const funded = useBatch
        ? await fundXRewardsBatch({...fundingArgs, xUserId:userId, wallet, sources:unfunded, ...(relay ? approval : {})})
        : await fundCreatorReward({...fundingArgs, collectionSignature:single, feePayer:wallet, ...approval});
      if (relay) approval = {};
      if (funded.status !== 200) return fundingReply(res,funded,{mint,wallet,authority:String(authority.publicKey)});
    }
    const batchId = xBatchId(sources);
    try{await req[OUTER_FEES]?.();}catch{return json(res,409,refusedXWalletPublicResponse({mint,wallet}));}
    const prepared = await prepareXBatch({ store, mint, userId, wallet, sources, batchId, programId, approvedHash, authority,
      connection, solanaCluster, loadSettlement, loadFunding, verifyPolicy, sessionsCurrent:checkSessions });
    if (prepared.error) return json(res, prepared.error.status, prepared.error.data);
    state = await store.read();
    const members = sources.map(key => ({ key, claim:state.v3XClaims?.[key], funding:state.v3CreatorRewardFunding?.[key] }));
    if (members.some(({ claim, funding }) => !claim || claim.wallet !== wallet || claim.xUserId !== userId || claim.batchId !== batchId
      || funding?.status !== 'finalized' || funding.balanceDeltaVerified !== true || claim.fundingSignature !== funding.signature
      || claim.status === 'paid'))
      return json(res, 409, { error:'The X rewards changed before the combined claim. Refresh and retry.' });
    const total = members.reduce((sum, { claim }) => sum + BigInt(claim.amountLamports), 0n);
    const fundedAt = Math.max(...members.map(({ funding }) => Math.floor(Date.parse(funding.finalizedAt) / 1000)));
    if (!Number.isSafeInteger(fundedAt) || fundedAt <= 0)
      return json(res, 409, { error:'The finalized V3 funding time is unavailable.' });
    const scheduler = schedulerFactory({ store:rewardStore, chain,
      indexer:{ capture:async () => { throw new Error('X payouts do not use holder indexing.'); } } });
    const xClaim=await walletBinding({mint,userId,wallet,sources});
    const schedule = await scheduler.recordDirectFunded({ kind:'x', id:batchId, mint, recipient:wallet, asset:'SOL',feePayerMode:'recipient-wallet-v1',xClaim,
      amount:String(total), fundingSignature:members[0].funding.signature, balanceDeltaVerified:true, fundedAt,
      batch:{ sources:members.map(({ key, claim, funding }) => ({ source:key, amount:claim.amountLamports,
        fundingSignature:funding.signature })) } });
    if (schedule.mint !== mint || schedule.manifest.leaves.length !== 1 || schedule.manifest.leaves[0].recipient !== wallet
      || schedule.manifest.totalAmount !== String(total))
      return json(res, 409, { error:'The immutable combined X reward manifest conflicts with these claims.' });
    const outcome=await payWalletX({req,res,schedule,scheduler,mint,userId,wallet,sources,connection,authority,programId,approvedHash,readOuterUserFees:req[OUTER_FEES]});
    if(!outcome)return true;
    const paid = (await rewardStore.read()).schedules?.[schedule.id], payment = paid?.payments?.[wallet];
    if (payment?.status === 'awaiting-recipient-funding') return json(res, 409, { status:payment.status,
      code:'RECIPIENT_RENT_REQUIRED', error:payment.reason, minimumFundingLamports:payment.minimumFundingLamports });
    if (paid?.status !== 'paid' || payment?.status !== 'paid' || !payment.balanceDeltaVerified || !payment.finalized)
      return json(res, 503, { error:'X payout is pending finalized on-chain verification.' });
    const done = await store.update(current => {
      for (const key of sources) {
        const row = current.v3XClaims?.[key];
        if (!row || row.wallet !== wallet || row.xUserId !== userId || row.batchId !== batchId) return false;
      }
      for (const key of sources) {
        const row = current.v3XClaims[key];
        row.status = 'paid'; row.payment = payment; row.paidAt ||= new Date().toISOString();
      }
      return true;
    });
    return done ? json(res, 200, { status:'paid', mint, wallet, amountLamports:String(total), collections:sources, payment,feePayerMode:schedule.feePayerMode||'legacy-authority-original-only' })
      : json(res, 409, { error:'The X claims changed after finalized payout.' });
  }
  async function handleV3XClaims(req, res, url) {
    if (await handleBatchJob(req, res, url)) return true;
    const match = req.method === 'POST' ? url.pathname.match(
      /^\/api\/tokens\/([^/]+)\/v3-x-claim\/([^/]+)\/(prepare|verify|execute)$/) : null;
    if (!match) return false;
    if (solanaCluster !== 'devnet' || !originAllowed(req, env.CORS_ORIGIN))
      return json(res, 403, { error:'V3 X claims require the Devnet app origin.' });
    if (env.FUNDED_V3_X_CLAIMS_ENABLED !== 'true')
      return json(res, 503, { error:'V3 X claims are not activated.' });
    let mint;
    try { mint = new PublicKey(decodeURIComponent(match[1])).toBase58(); }
    catch { return json(res, 400, { error:'A valid V3 mint is required.' }); }
    let sourceIdentity;
    try{sourceIdentity=parseV3SourceKey(decodeURIComponent(match[2]));}catch{}
    if (!sourceIdentity)
      return json(res, 400, { error:'A valid V3 collection signature is required.' });
    const {collectionSignature,ledgerKey:claimKey,residualPlanHash}=sourceIdentity;
    const session = await xSession(req);
    if (!/^\d{1,24}$/.test(String(session?.user?.id || '')))
      return json(res, 401, { error:'Sign in with the selected X account.' });
    const walletSession = await referralSession(req);
    if (!walletSession?.wallet || !Number.isFinite(walletSession.expiresAt) || walletSession.expiresAt <= Date.now())
      return json(res, 401, { error:'Sign in with your receiving wallet to claim this reward.' });
    const wallet = walletSession.wallet;
    if(!await receivingWalletCurrent(req,res,wallet))return true;
    if(!await admitGenerationHttpSources({generation,store,rewardStore,mints:[mint],req,url,input:await claimBody(req),context:{wallet,userId:String(session.user.id)},respond,res}))return true;
    let state = await store.read();
    let readOuterUserFees=req[OUTER_FEES]||null;
    // Fee settlements no longer fund the reward vault. The first claim does, once
    // the X owner and receiving wallet are both signed in.
    const priorFunding=state.v3CreatorRewardFunding?.[claimKey];
    if(!priorFunding&&awaitingAutomaticXFunding(env,state.v3Settlements?.[collectionSignature]))
      return json(res,409,{status:'funding',code:'X_AUTOMATIC_FUNDING_PENDING',error:'This X reward is being funded into its reward vault. It can be claimed in a few minutes.'});
    if ((!priorFunding || priorFunding.xWalletPreFunding&&priorFunding.status!=='finalized') && !residualPlanHash && fundCreatorReward
      && String(state.launches?.[mint]?.xUserId) === String(session.user.id)
      && state.v3Settlements?.[collectionSignature]?.allocationPlan?.status === 'allocated-not-funded') {
      const deadline = Math.min(walletSession.expiresAt,claimDeadline(res),res.walletClaimDeadlineAt??Infinity);
      readOuterUserFees||=await createXClaimOuterFeeReader({store,mint,userId:String(session.user.id),wallet,sources:[claimKey],programId:String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID||''),authority:state.launches[mint].pumpFeeRoute?.initialAuthority,approvedHash:String(env.FUNDED_V3_PROGRAM_DATA_SHA256||''),
        sessionsCurrent:() => sessionsCurrent(req, {userId:String(session.user.id),wallet,deadline}),getConnection:rpcScope(req)});
      // The receiving wallet signs (and pays the fee for) the transfer into the reward vault.
      const funded = await fundCreatorReward({ mint, collectionSignature, feePayer:wallet,readOuterUserFees,
        expiresAt:deadline,
        walletSignedTransaction:(await claimBody(req)).walletSignedTransaction,walletApprovalId:(await claimBody(req)).walletApprovalId });
      if (funded.status !== 200) return fundingReply(res,funded,{mint,wallet,authority:state.launches[mint].pumpFeeRoute.initialAuthority});
      state = await store.read();
    }
    const launch = state.launches?.[mint];
    const collection = state.collections?.[collectionSignature];
    const settled = state.v3Settlements?.[collectionSignature];
    const funding = state.v3CreatorRewardFunding?.[claimKey];
    const programId = String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || '');
    const approvedHash = String(env.FUNDED_V3_PROGRAM_DATA_SHA256 || '');
    if (!launch?.onchainVerified || !financialRecordNetwork(launch,solanaCluster) || launch.mint !== mint
      || launch.pumpFeeRoute?.scope !== 'per-mint-v3'
      || launch.pumpFeeRoute.programId !== programId
      || String(launch.xUserId) !== String(session.user.id)
      || collection?.mint !== mint || collection.signature !== collectionSignature
      || !financialRecordNetwork(collection,solanaCluster) || collection.scope !== 'per-mint-v3'
      || collection.status !== 'collected' || collection.onchainVerified !== true
      || collection.attribution !== 'mint-verified' || collection.programId !== programId
      || !/^[a-f0-9]{64}$/.test(String(collection.claimId || ''))
      || !financialRecordNetwork(settled,solanaCluster,{legacyDevnet:true}) || settled?.status !== 'finalized' || settled.mint !== mint
      || settled.collectionSignature !== collectionSignature
      || !financialRecordNetwork(funding,solanaCluster,{legacyDevnet:true}) || funding?.status !== 'finalized' || funding.mint !== mint
      ||residualPlanHash&&funding.residualPlanHash!==residualPlanHash
      || !SIGNATURE.test(String(funding.signature || ''))
      || !/^[a-f0-9]{64}$/i.test(approvedHash))
      return json(res, 409, { error:'A matching finalized V3 X allocation and funding record are required.' });
    if (state.v3XClaims?.[claimKey]?.batchId && match[3] === 'execute')
      return json(res, 409, { error:'This X reward is part of a combined payout. Use the combined claim.' });
    if (state.v3XClaims?.[claimKey]?.wallet && state.v3XClaims[claimKey].wallet !== wallet)
      return json(res, 403, { error:'This X reward is already bound to another wallet.' });
    await assertQaAncillaryActor({store,mint,actor:'x-claim'});
    let authority;
    try { authority = v3AuthorityKeypair(); } catch {}
    if (!authority?.publicKey || authority.publicKey.toBase58() !== launch.pumpFeeRoute.initialAuthority)
      return json(res, 503, { error:'The approved V3 reward authority is unavailable.' });
    const connection = rpcScope(req)();
    const chain = rewardChainFactory({ connection, programId, authority,cluster:solanaCluster,
      expectedProgramDataSha256:approvedHash });
    if (!(await chain.readiness()).constrainedPayouts)
      return json(res, 503, { error:'The approved V3 payout program is not verified.' });
    const settlement = await loadSettlement({ connection,cluster:solanaCluster,
      signature:settled.settlementSignature, programId, mint,
      authority:launch.pumpFeeRoute.initialAuthority,
      creator:launch.creatorWallet, claimId:Buffer.from(collection.claimId, 'hex'),
      expectedLamports:collection.collectedLamports, split:launch.pumpFeeRoute.protocolSplit,
      includePosition:Boolean(residualPlanHash)||settled.allocationPlan?.allocationVersion === 2 });
    if (!financialRecordNetwork(settlement,solanaCluster,{legacyDevnet:true}) || settlement.signature !== settled.settlementSignature)
      return json(res, 409, { error:'Finalized V3 settlement proof is unavailable.' });
    let plan;
    try { plan = v3AllocationPlan({ launch, cluster:solanaCluster,settlement:{ ...settlement,
      position:settled.allocationPlan?.allocationVersion===2?settlement.position:undefined,programId,
      collectionSignature, settlementSignature:settled.settlementSignature } }); }
    catch { return json(res, 409, { error:'The V3 X allocation cannot be reconstructed.' }); }
    if (!isDeepStrictEqual(plan, settled.allocationPlan))return json(res,409,{error:'The original V3 allocation differs from signed source evidence.'});
    if(residualPlanHash){
      try{if(!settlement.position)throw new Error('Finalized cumulative settlement position is required.');
        plan=v3ResidualAllocation({state,collectionSignature,residualPlanHash,
        canonicalTarget:v3AllocationPlan({launch,cluster:solanaCluster,settlement:{...settlement,programId,collectionSignature,
          settlementSignature:settled.settlementSignature}})}).allocation;}
      catch{return json(res,409,{error:'The audited residual X allocation cannot be verified.'});}
    }
    if (plan.creatorDirected.xUserId !== String(session.user.id)
      || BigInt(plan.creatorDirected.xLamports) <= 0n)
      return json(res, 409, { error:'The stored V3 X allocation differs from the signed launch policy.' });
    // Older records moved holder and X together; split records hold the X share only.
    const amount = expectedCreatorRewardAmount(funding, plan.creatorDirected);
    const policy = await verifyPolicy({ connection, programId, mint,
      creator:launch.creatorWallet, initialAuthority:launch.pumpFeeRoute.initialAuthority,
      split:launch.pumpFeeRoute.protocolSplit });
    if (!policy.verified || residualPlanHash&&!policy.protectedPolicy) return json(res, 409, {
      error:'The immutable V3 creator fee policy is not verified.' });
    const withdrawalId = residualPlanHash?residualDisbursementId('creator-reward',settled.settlementSignature,residualPlanHash)
      :createHash('sha256').update(`funded.v3.creator-reward-funding.v1:${settled.settlementSignature}`).digest();
    const { vault } = rewardAddresses({ programId, authority:authority.publicKey, mint });
    if (funding.amount !== String(amount) || funding.recipient !== vault.toBase58())
      return json(res, 409, { error:'The recorded V3 reward funding does not match its allocation.' });
    const proof = await loadRowFunding(loadFunding, funding, { connection, cluster:solanaCluster,signature:funding.signature,
      programId, mint, authority:authority.publicKey, creator:launch.creatorWallet,
      initialAuthority:launch.pumpFeeRoute.initialAuthority, withdrawalId,
      category:0, amount, recipient:vault,
      split:launch.pumpFeeRoute.protocolSplit,
      protectedPolicy:policy.protectedPolicy, beneficiary:1,
      holderAmount:creatorRewardHolderLamports(funding, plan.creatorDirected) }, claimKey);
    if (!financialRecordNetwork(proof,solanaCluster,{legacyDevnet:true}) || !proof?.balanceDeltaVerified || proof.signature !== funding.signature
      || proof.amount !== String(amount))
      return json(res, 409, { error:'Finalized V3 reward-vault funding proof is unavailable.' });
    if (!allowsXFundingPayer(funding, {wallet, authority:launch.pumpFeeRoute.initialAuthority, proof}))
      return json(res, 409, refusedXWalletPublicResponse({mint,wallet}));
    if(!residualPlanHash||funding.xWalletPreFunding){
      readOuterUserFees||=await createXClaimOuterFeeReader({store,mint,userId:String(session.user.id),wallet,sources:[claimKey],programId,authority:String(authority.publicKey),approvedHash,getConnection:rpcScope(req)});
      try{await readOuterUserFees();}catch{return json(res,409,refusedXWalletPublicResponse({mint,wallet}));}
    }
    // RPC verification can be slow. Recheck both sessions before binding funds.
    const [currentX, currentWallet] = await Promise.all([readXSession(req), readWalletSession(req)]);
    if (String(currentX?.user?.id || '') !== String(session.user.id)
      || currentWallet?.wallet !== wallet || !Number.isFinite(currentWallet?.expiresAt)
      || currentWallet.expiresAt <= Date.now())
      return json(res, 401, { error:'Your sign-in changed or expired. Sign in again to claim.' });
    const claim = await store.update(current => {
      if (currentWallet.expiresAt <= Date.now()
        || !isDeepStrictEqual(current.launches?.[mint], launch)
        || !isDeepStrictEqual(current.v3Settlements?.[collectionSignature], settled)
        || !isDeepStrictEqual(current.v3CreatorRewardFunding?.[claimKey], funding)) return null;
      current.v3XClaims ||= {};
      const prior = current.v3XClaims[claimKey];
      if (prior && (!financialRecordNetwork(prior, solanaCluster, {legacyDevnet:true})
        || prior.mint !== mint || prior.xUserId !== String(session.user.id)
        || prior.amountLamports !== plan.creatorDirected.xLamports
        || prior.fundingSignature !== funding.signature || prior.wallet && prior.wallet !== wallet)) return null;
      const row = prior || {
        cluster:solanaCluster, genesisHash:SOLANA_GENESIS[solanaCluster],
        collectionSignature:claimKey, sourceCollectionSignature:collectionSignature,
        ...(residualPlanHash ? {residualPlanHash} : {}), mint, xUserId:String(session.user.id),
        amountLamports:plan.creatorDirected.xLamports, fundingSignature:funding.signature,
        createdAt:new Date().toISOString(),
      };
      row.wallet = wallet;
      row.status = ['paid','verification-pending'].includes(row.status) ? row.status : 'ready';
      row.verifiedAt ||= new Date().toISOString();
      current.v3XClaims[claimKey] = row;
      return structuredClone(row);
    });
    if (!claim) return json(res, 409, {error:'The X reward or receiving wallet changed. Refresh before retrying.'});
    // Older clients may still call these steps; no new signature is requested.
    if (match[3] !== 'execute') return json(res, 200, {status:claim.status,
      wallet:claim.wallet, amountLamports:claim.amountLamports});
    const fundedAt = Math.floor(Date.parse(funding.finalizedAt) / 1000);
    if (!Number.isSafeInteger(fundedAt) || fundedAt <= 0)
      return json(res, 409, { error:'The finalized V3 funding time is unavailable.' });
    const scheduler = schedulerFactory({ store:rewardStore, chain,
      indexer:{ capture:async () => { throw new Error('X payouts do not use holder indexing.'); } } });
    const xClaim=await walletBinding({mint,userId:String(session.user.id),wallet:claim.wallet,sources:[claimKey]});
    const schedule = await scheduler.recordDirectFunded({ kind:'x',feePayerMode:'recipient-wallet-v1',xClaim,
      id:claimKey, mint, recipient:claim.wallet, asset:'SOL',
      amount:claim.amountLamports, fundingSignature:funding.signature,
      balanceDeltaVerified:true, fundedAt });
    if (schedule.mint !== mint || schedule.manifest.leaves[0]?.recipient !== claim.wallet
      || schedule.manifest.totalAmount !== claim.amountLamports)
      return json(res, 409, { error:'The immutable X reward manifest conflicts with this claim.' });
    readOuterUserFees||=await createXClaimOuterFeeReader({store,mint,userId:String(session.user.id),wallet:claim.wallet,sources:[claimKey],programId,authority:String(authority.publicKey),approvedHash,getConnection:rpcScope(req)});
    const outcome=await payWalletX({req,res,schedule,scheduler,mint,userId:String(session.user.id),wallet:claim.wallet,sources:[claimKey],connection,authority,programId,approvedHash,readOuterUserFees});
    if(!outcome)return true;
    const paid = (await rewardStore.read()).schedules?.[schedule.id];
    const payment = paid?.payments?.[claim.wallet];
    if(payment?.status==='awaiting-recipient-funding')return json(res,409,{
      status:payment.status,code:'RECIPIENT_RENT_REQUIRED',error:payment.reason,
      minimumFundingLamports:payment.minimumFundingLamports,
    });
    if (paid?.status !== 'paid' || payment?.status !== 'paid'
      || !payment.balanceDeltaVerified || !payment.finalized)
      return json(res, 503, { error:'X payout is pending finalized on-chain verification.' });
    const result = await store.update(current => {
      const row = current.v3XClaims?.[claimKey];
      if (!row || row.wallet !== claim.wallet || row.xUserId !== claim.xUserId) return null;
      row.status = 'paid'; row.payment = payment;
      row.paidAt ||= new Date().toISOString();
      return row;
    });
    return result ? json(res, 200, { status:'paid', mint, collectionSignature:claimKey, wallet:result.wallet,
      amountLamports:result.amountLamports, payment:result.payment,feePayerMode:schedule.feePayerMode||'legacy-authority-original-only' })
      : json(res, 409, { error:'The V3 X claim changed after finalized payout.' });
  }
  return handleV3XClaims;
}
