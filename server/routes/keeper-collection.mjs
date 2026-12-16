import{getQaSourceAdmission,qaSourceStore}from'../devnet-qa-source-admission.mjs';
import{admitGenerationHttpSources,filterGenerationHttpCandidates}from'../devnet-generation-http.mjs';
import{qaSourceFencePublic,finishQaSourceOperation}from'../devnet-qa-source-fence.mjs';
import{rememberQaSourceRequest,qaSourceBeforeSign,qaSourceBeforeSend,qaSourceBindOriginal,finalizeQaSourceSignature}from'../devnet-qa-source-http-gate.mjs';
import { PublicKey, Connection } from '@solana/web3.js';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import { deriveMintRouterV3 } from '../../mint-router-v3.js';
import { verifyV3LaunchRouterReadiness as verifyV3Readiness, retryUnavailableReadiness, readinessRejection } from '../v3-launch-readiness.mjs';
import { loadFinalizedV3PumpCollection as loadV3Collection } from '../v3-finalized-collection.mjs';
import { isFinalizedNoFeeCollection } from '../v3-no-fee-collection.mjs';
import { loadFinalizedV3Settlement as loadV3Settlement } from '../v3-settlement-proof.mjs';
import { recordedV3AllocationPlan } from '../v3-allocation-plan.mjs';
import { pausedFeeCollectionMints } from '../fee-collection-pause.mjs';
import {batchedAutomaticV3Actions} from '../automatic-v3-batch-actions.mjs';
import {recordedV3Collections} from '../v3-settlement-status.mjs';

const collectionResponse=({signedTransaction,...receipt})=>receipt;
const originalFields=['signature','mint','scope','router','programId','cluster','blockhash','lastValidBlockHeight','wireHash','messageHash','signedTransaction'];
const completedNoFeeAttempt=(state,mint,signature,audited,cluster)=>{
  const row=state.collections?.[signature];
  return Object.hasOwn(state.collections||{},signature)&&row?.mint===mint
    &&row.scope==='per-mint-v3'&&row.cluster===cluster&&!Object.hasOwn(audited,signature);
};
const collectionAlertStatus=(state,mint,audited,cluster)=>{
  const alert=state.alerts?.[`fee-collect:${mint}`];
  // Older reconciliation closed the collection but retained its review alert.
  // Only the exact strictly recognized terminal attempt may release that lock.
  return alert?.status==='review-required'
    &&completedNoFeeAttempt(state,mint,alert.signature,audited,cluster)?'no-fees':alert?.status||null;
};

// Called after the shared request policy, rate limit, and authorization checks.
// Return true only after sending a response; false lets the router continue.
export function createKeeperCollectionRoutes({
  requireAuthorized,
  body,
  fetchPump,
  normalizePumpToken,
  store:baseStore,
  solanaCluster,
  collectPumpCreatorFees,
  solanaRpcUrl,
  respond,
  env = process.env,
  generation,
  qaSourceAdmission=getQaSourceAdmission({env}),
  connectionFactory = url => new Connection(url, 'finalized'),
  verifyV3LaunchRouterReadiness = verifyV3Readiness,
  loadFinalizedV3PumpCollection = loadV3Collection,
  loadFinalizedV3Settlement = loadV3Settlement,
  isNoFeeCollection = isFinalizedNoFeeCollection,
}) {
  const store=baseStore;
  const pausedMints=pausedFeeCollectionMints(env);
  const json = (...args) => { respond(...args); return true; };
  return async function handleKeeperCollectionRoutes(req, res, url) {
    if (req.method === 'POST' && url.pathname === '/api/indexer/sync') {
      if (!requireAuthorized(req, res)) return true;
      const input = await body(req); const mint = String(input.mint || '').trim();
      if (!mint) return json(res, 400, { error: 'mint is required.' });
      if(!await admitGenerationHttpSources({generation,store:baseStore,mints:[mint],req,url,input,respond,res}))return true;
      const launch = await store.readLaunch(mint);
      if (!launch?.onchainVerified || launch.cluster !== 'devnet'
        || launch.pumpFeeRoute?.scope !== 'per-mint-v3'
        || launch.pumpFeeRoute?.verified !== true)
        return json(res, 410, { error: 'Indexer sync requires a verified V3 launch.' });
      const items = await fetchPump('/coins', { offset: '0', limit: '100', sort: 'created_timestamp', order: 'DESC', includeNsfw: 'false' });
      const token = items.map(normalizePumpToken).find(item => item?.mint === mint);
      if (!token) return json(res, 404, { error: 'Mint was not returned by the Pump indexer provider.' });
      // Provider metadata is untrusted. Keep the signed launch policy and router
      // identity intact while refreshing only market observations.
      const record = { mint, marketCapUsd: token.marketCapUsd, complete: token.complete,
        bondingCurve: token.bondingCurve, raydiumPool: token.raydiumPool,
        virtualSolReserves: token.virtualSolReserves, virtualTokenReserves: token.virtualTokenReserves,
        realSolReserves: token.realSolReserves, realTokenReserves: token.realTokenReserves,
        lastTradeTimestamp: token.lastTradeTimestamp, replyCount: token.replyCount,
        indexedAt: new Date().toISOString() };
      const saved = await store.update(state => {
        const current = state.launches?.[mint];
        if (!current?.onchainVerified || current.cluster !== 'devnet'
          || current.pumpFeeRoute?.scope !== 'per-mint-v3'
          || current.pumpFeeRoute?.verified !== true) return null;
        state.launches[mint] = { ...current, ...record };
        state.lastIndexedAt = record.indexedAt;
        return state.launches[mint];
      });
      if (!saved) return json(res, 409, { error: 'The verified V3 launch changed during indexer sync.' });
      return json(res, 200, saved);
    }
    if (req.method === 'GET' && url.pathname === '/api/keeper/collection-candidates') {
      if (!requireAuthorized(req, res)) return true;
      const state = await store.read();
      const selection=await filterGenerationHttpCandidates({generation,store:baseStore,rows:Object.values(state.launches||{}),respond,res});if(selection===null)return true;
      const eligible=selection.active?new Set(selection.rows.map(row=>row.mint)):null;
      const audited=recordedV3Collections(state,solanaCluster);
      // Match POST admission exactly: malformed originals still hold the mint
      // even when they cannot qualify for the settlement/pending projections.
      const unresolvedCollectionMints=new Set(Object.entries(state.collections||{}).filter(([signature,row])=>
        row?.scope==='per-mint-v3'&&!completedNoFeeAttempt(state,row.mint,signature,audited,solanaCluster)
        &&state.v3Settlements?.[row.signature]?.status!=='finalized').map(([,row])=>row.mint));
      const launches = Object.values(state.launches || {}).filter(row => !row.archivedAt && row.onchainVerified
        &&(!eligible||eligible.has(row.mint))
        && row.cluster === 'devnet' && row.pumpFeeRoute?.router
        && row.pumpFeeRoute.router === row.creator
        && process.env.FUNDED_V3_COLLECTION_ENABLED === 'true'
        && row.pumpFeeRoute.scope === 'per-mint-v3');
      const pendingV3Settlements = Object.values(state.collections || {}).filter(row =>
        row.scope === 'per-mint-v3' && row.status === 'collected'&&(!eligible||eligible.has(row.mint))
        && row.onchainVerified === true && row.attribution === 'mint-verified'
        && row.cluster === 'devnet' && Number.isSafeInteger(row.collectedLamports)
        && row.collectedLamports > 0 && /^[a-f0-9]{64}$/.test(String(row.claimId || ''))
        && state.launches?.[row.mint]?.onchainVerified === true
        && !state.launches[row.mint].archivedAt
        && state.launches[row.mint].pumpFeeRoute?.scope === 'per-mint-v3'
        && state.launches[row.mint].pumpFeeRoute?.programId === row.programId
        && state.v3Settlements?.[row.signature]?.status !== 'finalized')
        .map(row => ({ mint:row.mint, collectionSignature:row.signature,
          claimId:row.claimId, amountLamports:String(row.collectedLamports),
          ...(state.v3Settlements?.[row.signature]?.startedAt?{startedAt:state.v3Settlements[row.signature].startedAt}:{}),
          status:state.v3Settlements?.[row.signature]?.status || (env.FUNDED_V3_AUTO_SETTLEMENT_ENABLED === 'true'
            ? 'ready-for-automatic-settlement' : 'awaiting-creator-signature') }));
      return json(res, 200, { cluster:solanaCluster, automaticSettlementEnabled:env.FUNDED_V3_AUTO_SETTLEMENT_ENABLED === 'true',
        pendingV3Collections:Object.values(state.collections||{}).filter(row=>row.scope==='per-mint-v3'
          &&row.cluster==='devnet'&&row.status==='verification-pending'&&row.signature&&row.mint
          &&launches.some(launch=>launch.mint===row.mint)).map(row=>({mint:row.mint,signature:row.signature})),
        pendingV3Disbursements:env.FUNDED_V3_AUTO_DISBURSEMENT_ENABLED==='true'?batchedAutomaticV3Actions(state).filter(row=>!eligible||eligible.has(row.mint)):[],
        minimumCollectionLamports:'10000000', mints:launches.map(row => ({ mint:row.mint,
        scope:row.pumpFeeRoute.scope, collectionStatus:pausedMints.has(row.mint) ? 'collection-paused' : pendingV3Settlements.some(source=>source.mint===row.mint)
          ? env.FUNDED_V3_AUTO_SETTLEMENT_ENABLED === 'true' ? 'awaiting-automatic-settlement'
            : 'awaiting-creator-settlement' : unresolvedCollectionMints.has(row.mint)?'review-required'
            : collectionAlertStatus(state,row.mint,audited,solanaCluster) })),
        pendingSettlements:[], pendingV3Settlements, ...(qaSourceAdmission?{qaSourceIsolation:{schemaVersion:1,enabled:true,mint:qaSourceAdmission.mint,reviewedManifestHash:qaSourceAdmission.configuration.manifestHash,fence:qaSourceFencePublic(state,qaSourceAdmission.mint)}}:{}) });
    }
    if (req.method === 'POST' && url.pathname === '/api/keeper/collect') {
      if (!requireAuthorized(req, res)) return true;
      const input = await body(req); const mint = String(input.mint || '').trim();
      if (!mint) return json(res, 400, { error: 'mint is required.' });
      if (solanaCluster !== 'devnet') return json(res, 403, { error:'Automatic fee collection is Solana only.' });
      let mintKey;
      try { mintKey = new PublicKey(mint).toBase58(); } catch { return json(res, 400, { error:'A valid mint is required.' }); }
      if(pausedMints.has(mintKey))return json(res,409,{status:'collection-paused',mint:mintKey,
        error:'Fee collection is paused for this mint. Existing collection and settlement records remain available.'});
      if(!await admitGenerationHttpSources({generation,store:baseStore,mints:[mintKey],req,url,input,respond,res}))return true;
      const store=qaSourceStore(baseStore,qaSourceAdmission,mintKey);
      const launch = await store.readLaunch(mintKey);
      if (launch?.pumpFeeRoute?.scope !== 'per-mint-v3')
        return json(res, 410, { error:'Legacy fee collection is retired. A verified V3 launch is required.' });
      const attemptId=randomUUID(),alertKey='fee-collect:'+mintKey;
      let qaTicket=null,journal=null;
      const started = await store.update(state => {
        const key = `fee-collect:${mintKey}`;
        const audited=recordedV3Collections(state,solanaCluster);
        if (state.alerts?.[key] && !['complete','nothing-to-collect','no-fees','retryable-before-submission']
          .includes(collectionAlertStatus(state,mintKey,audited,solanaCluster))) return false;
        const pending = Object.entries(state.collections || {}).find(([signature,row])=>row?.mint===mintKey
          && row.scope==='per-mint-v3' && !completedNoFeeAttempt(state,mintKey,signature,audited,solanaCluster)
          && state.v3Settlements?.[row.signature]?.status!=='finalized')?.[1];
        if(pending) return { awaitingSettlement:pending.signature };
        if(qaSourceAdmission&&mintKey===qaSourceAdmission.mint)qaTicket=qaSourceAdmission.admit(state,{req,mint:mintKey,kind:'collection'});
        state.alerts ||= {};
        state.alerts[key] = { mint:mintKey, attemptId, status:'executing', startedAt:new Date().toISOString(),...(qaTicket?{qaOperationId:qaTicket.operationId,qaCaseId:qaTicket.caseId}:{}) };
        return true;
      });
      if(started?.awaitingSettlement) return json(res,409,{status:env.FUNDED_V3_AUTO_SETTLEMENT_ENABLED === 'true'
        ? 'awaiting-automatic-settlement' : 'awaiting-creator-settlement',
        collectionSignature:started.awaitingSettlement,error:'Settle the existing V3 collection before collecting more fees. No transaction was submitted.'});
      if (!started) return json(res, 409, { error:'A previous fee collection needs operator reconciliation before retry.' });
      if(qaTicket)rememberQaSourceRequest(req,{admission:qaSourceAdmission,mint:mintKey,kind:'collection',ticket:qaTicket});
      let result;
      try { result = await collectPumpCreatorFees({ requestedMint: mintKey,...(qaTicket?{beforeSign:transaction=>qaSourceBeforeSign(req,{transaction,role:'keeper'})}:{}),onSigned:async signed=>{
        if(signed.mint!==mintKey||signed.scope!=='per-mint-v3'||signed.status!=='verification-pending'
          ||!Number.isSafeInteger(signed.lastValidBlockHeight)||!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signed.signature))
          throw Error('A bound signed collection identity is required before broadcast.');
        await store.update(state=>{
          const alert=state.alerts?.[`fee-collect:${mintKey}`];
          if(alert?.status!=='executing'||alert.attemptId!==attemptId||alert.signature||state.collections?.[signed.signature])
            throw Error('The collection lock or original changed before broadcast.');
          if(qaTicket){if(alert.qaOperationId!==qaTicket.operationId)throw Error('Collection admission changed.');qaSourceBindOriginal(req,state,{signature:signed.signature,messageHash:signed.messageHash});}
          journal=structuredClone({id:signed.signature,...signed,recordedAt:new Date().toISOString()});
          state.collections||={};state.collections[signed.signature]=structuredClone(journal);
          alert.signature=signed.signature;
        });
      }}); }
      catch (error) {
        // The signed identity is journaled before broadcast, so a lock without one means nothing was sent.
        await store.update(state => {
          const alert=state.alerts?.[alertKey];
          if(alert?.attemptId!==attemptId||alert.status!=='executing'||alert.signature!==journal?.signature)return;
          const ticket=qaTicket&&state.communityExecutions?.__devnet_qa_source_fences_v1?.tickets?.[qaTicket.operationId];
          const unsigned=!alert.signature&&(!qaTicket||ticket?.status==='admitted'&&!ticket.original),retryable=unsigned;
          if(qaTicket&&unsigned)finishQaSourceOperation(state,{configuration:qaSourceAdmission.configuration,ticket:qaTicket,outcome:'unsigned-refused'});
          state.alerts[`fee-collect:${mintKey}`] = { ...state.alerts[`fee-collect:${mintKey}`],
          status:retryable?'retryable-before-submission':'review-required',
          ...(retryable?{code:error.code,transactionSubmitted:false}:{}),reason:String(error.message || error).slice(0, 240) }; });
        throw error;
      }
      const saved=await store.update(state => {
        const alert=state.alerts?.[alertKey];
        if(alert?.attemptId!==attemptId||alert.status!=='executing'||alert.signature!==journal?.signature
          ||(result.signature??undefined)!==journal?.signature
          ||journal&&(!isDeepStrictEqual(state.collections?.[journal.signature],journal)
            ||originalFields.some(field=>Object.hasOwn(result,field)&&result[field]!==journal[field])))return false;
        const recordedAt = new Date().toISOString();
        if (journal) state.collections[journal.signature] = {...journal,...result,id:journal.signature,recordedAt:journal.recordedAt};
        if(qaTicket&&result.onchainVerified&&result.status==='collected')finalizeQaSourceSignature(state,{admission:qaSourceAdmission,mint:mintKey,signature:result.signature});
        else if(qaTicket&&!result.signature&&['nothing-to-collect','no-fees'].includes(result.status))finishQaSourceOperation(state,{configuration:qaSourceAdmission.configuration,ticket:qaTicket,outcome:'unsigned-refused'});
        state.alerts[`fee-collect:${mintKey}`] = { ...state.alerts[`fee-collect:${mintKey}`], status:result.onchainVerified && result.status === 'collected' ? 'complete' : result.status === 'nothing-to-collect' || result.status === 'no-fees' ? result.status : 'review-required', signature:result.signature || null, recordedAt };
        return result;
      });
      if(!saved)return json(res,409,{error:'The collection lock or original changed. Reconcile the retained signature.'});
      return json(res, 200, collectionResponse(result));
    }
    if (req.method === 'POST' && url.pathname === '/api/keeper/reconcile-v3-collection') {
      if (!requireAuthorized(req, res)) return true;
      if (solanaCluster !== 'devnet') return json(res, 403, { error:'V3 collection reconciliation requires Devnet.' });
      const input = await body(req);
      let mint;
      try { mint = new PublicKey(String(input.mint || '')).toBase58(); }
      catch { return json(res, 400, { error:'A valid mint is required.' }); }
      const signature = String(input.signature || '').trim();
      if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) {
        return json(res, 400, { error:'A valid collection signature is required.' });
      }
      if(!await admitGenerationHttpSources({generation,store:baseStore,mints:[mint],req,url,input,respond,res}))return true;
      const programId = String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || '').trim();
      const approvedHash = String(env.FUNDED_V3_PROGRAM_DATA_SHA256 || '').trim();
      if (!programId || !/^[a-f0-9]{64}$/i.test(approvedHash)) {
        return json(res, 503, { error:'The approved V3 Devnet program is not configured.' });
      }
      let router;
      try { router = deriveMintRouterV3(programId, mint).address.toBase58(); }
      catch { return json(res, 503, { error:'The configured V3 program ID is invalid.' }); }
      const state = await store.read();
      const collection = structuredClone(state.collections?.[signature]);
      const launch = state.launches?.[mint];
      if (!collection || collection.signature !== signature || collection.mint !== mint
        || collection.scope !== 'per-mint-v3' || collection.cluster !== 'devnet'
        || collection.programId !== programId || collection.router !== router
        || !['verification-pending', 'collected'].includes(collection.status)
        || launch?.pumpFeeRoute?.scope !== 'per-mint-v3'
        || launch.pumpFeeRoute.programId !== programId || launch.pumpFeeRoute.router !== router) {
        return json(res, 409, { error:'A matching recorded V3 collection and launch are required.' });
      }
      const connection = connectionFactory(solanaRpcUrl);
      const readiness = await retryUnavailableReadiness(() => verifyV3LaunchRouterReadiness({ connection, programId,
        expectedProgramDataSha256:approvedHash, mint, creatorWallet:launch.creatorWallet,
        initialAuthority:launch.pumpFeeRoute.initialAuthority, split:launch.pumpFeeRoute.protocolSplit }));
      if (!readiness.ready || readiness.configuredRouter !== router) {
        { const rejection = readinessRejection(readiness); return json(res, rejection.status, { error:rejection.error }); }
      }
      const proof = await loadFinalizedV3PumpCollection({ connection, signature,
        programId, mint, launch });
      if ((!proof || proof.expectedLamports === 0n) && collection.status === 'verification-pending') {
        const empty = await isNoFeeCollection({ connection, signature });
        if (empty) {
          const closed = await store.update(current => {
            const prior = current.collections?.[signature];
            if (!isDeepStrictEqual(prior,collection)) return null;
            current.collections[signature] = { ...prior, status:'no-fees', collectedLamports:0,
              slot:empty.slot, reconciledAt:new Date().toISOString(),
              reason:'Finalized collect found no creator fee to collect.' };
            return current.collections[signature];
          });
          if (closed) return json(res, 200, collectionResponse(closed));
        }
      }
      if (!proof || proof.signature !== signature || proof.mint !== mint || proof.router !== router
        || typeof proof.expectedLamports !== 'bigint' || proof.expectedLamports <= 0n
        || proof.expectedLamports > BigInt(Number.MAX_SAFE_INTEGER)
        || !Buffer.isBuffer(proof.claimId) || proof.claimId.length !== 32
        || !Number.isSafeInteger(proof.slot) || proof.slot <= 0
        || collection.collectedLamports != null && !/^\d+$/.test(String(collection.collectedLamports))
        || collection.claimId && collection.claimId !== proof.claimId.toString('hex')
        || collection.collectedLamports != null
          && BigInt(collection.collectedLamports) !== proof.expectedLamports) {
        return json(res, 409, { error:'A matching finalized V3 Pump collection proof is required.' });
      }
      const recorded = await store.update(current => {
        const prior = current.collections?.[signature];
        if (!isDeepStrictEqual(prior,collection) || prior.signature !== signature || prior.mint !== mint
          || prior.scope !== 'per-mint-v3' || prior.programId !== programId
          || prior.router !== router || !['verification-pending', 'collected'].includes(prior.status)) {
          return null;
        }
        if (prior.claimId && prior.claimId !== proof.claimId.toString('hex')) return null;
        if (prior.collectedLamports != null && !/^\d+$/.test(String(prior.collectedLamports))) return null;
        if (prior.collectedLamports != null
          && BigInt(prior.collectedLamports) !== proof.expectedLamports) return null;
        const next = { ...prior, status:'collected', attribution:'mint-verified',
          onchainVerified:true, collectedLamports:Number(proof.expectedLamports),
          claimId:proof.claimId.toString('hex'), slot:proof.slot,
          reconciledAt:new Date().toISOString() };
        finalizeQaSourceSignature(current,{admission:qaSourceAdmission,mint,signature});
        current.collections[signature] = next;
        current.alerts ||= {};
        const alert=current.alerts[`fee-collect:${mint}`];
        if(!alert||alert.signature===signature)current.alerts[`fee-collect:${mint}`] = { ...alert,
          mint, status:'complete', signature };
        return next;
      });
      if (!recorded) return json(res, 409, { error:'The collection changed during reconciliation.' });
      return json(res, 200, collectionResponse(recorded));
    }
    if (req.method === 'POST' && url.pathname === '/api/keeper/reconcile-v3-settlement') {
      if (!requireAuthorized(req, res)) return true;
      if (solanaCluster !== 'devnet') return json(res, 403, { error:'V3 settlement reconciliation requires Devnet.' });
      const input = await body(req);
      const collectionSignature = String(input.collectionSignature || '').trim();
      const settlementSignature = String(input.settlementSignature || '').trim();
      if (![collectionSignature, settlementSignature].every(value => /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value))) {
        return json(res, 400, { error:'Valid collection and settlement signatures are required.' });
      }
      const programId = String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || '').trim();
      const approvedHash = String(env.FUNDED_V3_PROGRAM_DATA_SHA256 || '').trim();
      if (!programId || !/^[a-f0-9]{64}$/i.test(approvedHash)) {
        return json(res, 503, { error:'The approved V3 Devnet program is not configured.' });
      }
      const state = await store.read();
      const collection = state.collections?.[collectionSignature];
      const launch = state.launches?.[collection?.mint];
      if(collection?.mint&&!await admitGenerationHttpSources({generation,store:baseStore,mints:[collection.mint],req,url,input,respond,res}))return true;
      const prior = state.v3Settlements?.[collectionSignature];
      if (!collection || collection.signature !== collectionSignature
        || collection.scope !== 'per-mint-v3' || collection.cluster !== 'devnet'
        || collection.status !== 'collected' || collection.onchainVerified !== true
        || collection.attribution !== 'mint-verified' || collection.programId !== programId
        || !Number.isSafeInteger(collection.collectedLamports) || collection.collectedLamports <= 0
        || !/^[a-f0-9]{64}$/.test(String(collection.claimId || ''))
        || launch?.pumpFeeRoute?.scope !== 'per-mint-v3'
        || launch.pumpFeeRoute.programId !== programId
        || prior && prior.settlementSignature !== settlementSignature) {
        return json(res, 409, { error:'A matching verified V3 collection and settlement attempt are required.' });
      }
      const connection = connectionFactory(solanaRpcUrl);
      const readiness = await retryUnavailableReadiness(() => verifyV3LaunchRouterReadiness({ connection, programId,
        expectedProgramDataSha256:approvedHash, mint:collection.mint,
        creatorWallet:launch.creatorWallet, initialAuthority:launch.pumpFeeRoute.initialAuthority,
        split:launch.pumpFeeRoute.protocolSplit }));
      if (!readiness.ready || readiness.configuredRouter !== collection.router
        || launch.pumpFeeRoute.router !== collection.router) {
        { const rejection = readinessRejection(readiness); return json(res, rejection.status, { error:rejection.error }); }
      }
      const collectionProof = await loadFinalizedV3PumpCollection({ connection,
        signature:collectionSignature, programId, mint:collection.mint, launch });
      if (!collectionProof || collectionProof.signature !== collectionSignature
        || collectionProof.router !== collection.router
        || collectionProof.expectedLamports !== BigInt(collection.collectedLamports)
        || collectionProof.claimId.toString('hex') !== collection.claimId) {
        return json(res, 409, { error:'The finalized source collection no longer matches its record.' });
      }
      const proof = await loadFinalizedV3Settlement({ connection, signature:settlementSignature,
        programId, mint:collection.mint, authority:launch.pumpFeeRoute.initialAuthority,
        creator:launch.creatorWallet, claimId:collectionProof.claimId,
        expectedLamports:collectionProof.expectedLamports, split:launch.pumpFeeRoute.protocolSplit, includePosition:true });
      if (!proof || proof.signature !== settlementSignature || proof.mint !== collection.mint
        || proof.router !== collection.router || proof.claimId !== collection.claimId
        || proof.expectedLamports !== String(collection.collectedLamports)) {
        return json(res, 409, { error:'The finalized V3 category settlement proof is missing or mismatched.' });
      }
      const recorded = await store.update(current => {
        const row = current.collections?.[collectionSignature];
        const existing = current.v3Settlements?.[collectionSignature];
        if (!row || row.signature !== collectionSignature || row.mint !== collection.mint
          || row.claimId !== collection.claimId || row.collectedLamports !== collection.collectedLamports
          || row.status !== 'collected' || row.onchainVerified !== true
          || existing && existing.settlementSignature !== settlementSignature) return null;
        current.v3Settlements ||= {};
        return current.v3Settlements[collectionSignature] = existing?.status === 'finalized'
          ? existing : { ...proof, collectionSignature, settlementSignature,
            status:'finalized', cluster:'devnet', finalizedAt:new Date().toISOString(),
            allocationPlan:recordedV3AllocationPlan({ launch, settlement:{ ...proof,
              programId, collectionSignature, settlementSignature } }) };
      });
      if (!recorded) return json(res, 409, { error:'The collection changed during settlement reconciliation.' });
      return json(res, 200, recorded);
    }
    return false;
  };
}
