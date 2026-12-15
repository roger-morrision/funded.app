import{createQaSourcePhysicalGuard,guardQaSourceAncillaryConnection}from'../devnet-qa-source-physical-v4.mjs';
import{admitGenerationHttpSources}from'../devnet-generation-http.mjs';
import{qaSourceRequestV4}from'../devnet-qa-source-request-v4.mjs';
import{getQaSourceAdmission,qaSourceStore}from'../devnet-qa-source-admission.mjs';
import{enterQaSourceRequest,qaSourceReconcileOnly,qaSourceBeforeSign,qaSourceBeforeSend,qaSourceBindOriginal,finalizeQaSourceSignature,qaSourceFinalSubmitGuard,finalizeQaSourceCommitted}from'../devnet-qa-source-http-gate.mjs';
import { isDeepStrictEqual } from 'node:util';
import {buybackPriceService,cosignBuyback} from '../buyback-price-signer.mjs';
import {isDeletedDevnetMint} from '../deleted-devnet-mints.mjs';
import bs58 from 'bs58';
import { Connection, PublicKey, TransactionInstruction, VersionedTransaction } from '@solana/web3.js';
import { deriveMintVaultsV3 } from '../../mint-router-v3.js';
import { verifyV3LaunchRouterReadiness, readinessRejection } from '../v3-launch-readiness.mjs';
import { loadFinalizedV3Settlement } from '../v3-settlement-proof.mjs';
import { v3AllocationPlan } from '../v3-allocation-plan.mjs';
import { buildV3BuybackInstruction, v3BuybackId, v3BuybackOnchainId } from '../v3-buyback-instruction.mjs';
import { quoteV3Buyback } from '../v3-buyback-quote.mjs';
import { loadFinalizedV3Buyback } from '../v3-buyback-proof.mjs';
import { prepareV3BuybackTransaction, submitV3BuybackTransaction } from '../v3-buyback-transaction.mjs';
import {v3BuybackFeeSetup,verifyV3BuybackAuthorityReserve} from '../v3-buyback-setup.mjs';
import { readV3BuybackDashboard } from '../v3-buyback-dashboard.mjs';
import { buybackTriggerLamports } from '../devnet-qa-minimums.mjs';
import { v3BuybackNextOrder, v3BuybackSourceSpent, verifiedV3BuybackOrder } from '../v3-buyback-orders.mjs';
import { onchainBuybackSource, queueV3BuybackCycle } from '../v3-buyback-cycle.mjs';
import { finalizedUnindexedV3Budget } from '../v3-unindexed-buyback.mjs';
import { allowedAuthOrigin } from '../x-auth.mjs';
import {aggregateBuybackSource,aggregateSourceBudget,verifyAggregateSources,activeAggregateOrder} from '../v3-buyback-aggregate.mjs';
import {buybackExecutionPolicy,buybackAgeEligible,remainingBuybackDailyBudget} from '../v3-buyback-execution-policy.mjs';
import {expiredTransactionAbsent} from '../expired-transaction-recovery.mjs';
import {estimateBuybackComputeBudget} from '../buyback-compute-budget.mjs';
import { signTransaction } from '../transaction-signing.mjs';
import {verifyBuybackLifetime} from '../buyback-signing-lifetime.mjs';
import {getMint,getAccountLenForMint} from '@solana/spl-token';
import {isCurveBuy} from '../v3-buyback-curve.mjs';
import {qaAncillaryBudget,assertQaAncillaryScope,quoteQaAncillaryMaximum,qaAncillaryRentBound,reserveQaAncillaryAttempt,assertQaAncillaryHeld,bindQaAncillarySigned,reconcileQaAncillaryAttempt,guardQaAncillaryConnection} from '../community-qa-ancillary-budget.mjs';

const SIGNATURE=/^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

function storedPumpInstruction(row) {
  return new TransactionInstruction({ programId:new PublicKey(row.pumpProgram),
    data:Buffer.from(row.pumpData,'base64'), keys:row.pumpKeys.map(key=>({
      pubkey:new PublicKey(key.pubkey),isSigner:key.isSigner,isWritable:key.isWritable })) });
}

export function createV3BuybackRoutes({ body, store:baseStore, solanaCluster,
  solanaRpcUrl, v3AuthorityKeypair, generation, respond, env=process.env, qaSourceAdmission=getQaSourceAdmission({env}),
  connectionFactory=url=>new Connection(url,'finalized'),
  verifyReadiness=verifyV3LaunchRouterReadiness,
  loadSettlement=loadFinalizedV3Settlement,
  quote=quoteV3Buyback, loadProof=loadFinalizedV3Buyback, requestPriceSignature=fetch, reviewUnsigned=null,
  submit=submitV3BuybackTransaction, originAllowed=allowedAuthOrigin,
  readDashboard=readV3BuybackDashboard }) {
  const json=(...args)=>{respond(...args);return true;};
  return async function handleV3Buyback(req,res,url) {
    const match=req.method==='POST' ? url.pathname.match(
      /^\/api\/tokens\/([^/]+)\/v3-buyback\/([^/]+)$/) : null;
    if(!match) return false;
    if(solanaCluster!=='devnet'||!originAllowed(req,env.CORS_ORIGIN))
      return json(res,403,{error:'V3 buybacks require the Devnet app origin.'});
    if(env.FUNDED_V3_BUYBACK_ENABLED!=='true')
      return json(res,503,{error:'V3 buyback is not activated.'});
    let mint;
    try{mint=new PublicKey(decodeURIComponent(match[1])).toBase58();}
    catch{return json(res,400,{error:'A valid V3 source mint is required.'});}
    if(isDeletedDevnetMint(mint))return json(res,410,{error:'This old Devnet launch was permanently removed from the app.'});
    const requestedSource=decodeURIComponent(match[2]);
    const aggregate=requestedSource==='aggregate';
    if(aggregate&&env.FUNDED_V3_BUYBACK_AGGREGATION_ENABLED!=='true')
      return json(res,503,{error:'Same-mint buyback aggregation is not activated.'});
    const unindexed=requestedSource==='onchain';
    if(!unindexed && !aggregate && !SIGNATURE.test(requestedSource))
      return json(res,400,{error:'A finalized V3 collection signature is required.'});
    const collectionSignature=aggregate?aggregateBuybackSource(mint):unindexed?onchainBuybackSource(mint):requestedSource;
    let inputPromise;const readInput=()=>inputPromise??=Promise.resolve().then(()=>body(req));
    if(!await admitGenerationHttpSources({generation,store:baseStore,mints:[mint],req,url,readInput,respond,res}))return true;
    const programId=String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID||'');
    const thresholdLamports=buybackTriggerLamports(solanaCluster,env);
    const thresholdSol=`${Number(thresholdLamports)/1_000_000_000} SOL`;
    const hash=String(env.FUNDED_V3_PROGRAM_DATA_SHA256||'');
    const lookupAddress=String(env.FUNDED_V3_BUYBACK_LOOKUP_TABLE||'');
    const executionPolicy=buybackExecutionPolicy(env);
    if(!programId||!/^[a-f0-9]{64}$/i.test(hash)||!lookupAddress)
      return json(res,503,{error:'Approved V3 program and buyback lookup table are required.'});
    const store=qaSourceStore(baseStore,qaSourceAdmission,mint);
    await enterQaSourceRequest({req,admission:qaSourceAdmission,mint,kind:'buyback',sourceSignature:collectionSignature,findOriginal:s=>v3BuybackNextOrder(s,collectionSignature).row});
    const state=await store.read(),qa=qaAncillaryBudget(state,mint);
    if(qa&&unindexed)throw Error('Enrolled QA mint denies unbudgeted onchain-policy buybacks without an enrolled collection source.');
    let authority;
    try{authority=qa?{publicKey:new PublicKey(qa.configuration.authority)}:v3AuthorityKeypair();}
    catch{return json(res,503,{error:'V3 authority signer is unavailable.'});}
    if(qa)assertQaAncillaryScope(qa.configuration,{cluster:solanaCluster,mint,authority:String(authority.publicKey),programId,approvedHash:hash});
    const connection=connectionFactory(solanaRpcUrl);
    let creator, initialAuthority, split=null, remaining, settlementSignature=null,sourceBudgets=null;
    if(!aggregate&&activeAggregateOrder(state,mint))
      return json(res,409,{error:'A same-mint aggregate buyback requires reconciliation before another source can spend.'});
    if(aggregate){
      let verified;
      try{verified=await verifyAggregateSources({state,mint,programId,connection,loadSettlement});}
      catch{return json(res,409,{error:'Every same-mint aggregate source requires exact finalized settlement and allocation proof.'});}
      creator=verified.launch.creatorWallet;initialAuthority=verified.launch.pumpFeeRoute.initialAuthority;
      split=verified.launch.pumpFeeRoute.protocolSplit;
      if(initialAuthority!==authority.publicKey.toBase58())return json(res,409,{error:'Aggregate mint authority differs.'});
      const readiness=await verifyReadiness({connection,programId,expectedProgramDataSha256:hash,mint,
        creatorWallet:creator,initialAuthority,split});
      if(!readiness.ready){
        const rejection=readinessRejection(readiness);
        return json(res,rejection.status,{error:rejection.error});
      }
      const prior=v3BuybackNextOrder(state,collectionSignature).row;
      sourceBudgets=prior?.sourceBudgets||verified.sources;
      if(sourceBudgets.some(row=>!verified.sources.some(source=>source.source===row.source
        &&BigInt(source.amountLamports)>=BigInt(row.amountLamports))))
        return json(res,409,{error:'Aggregate source budgets changed; reconciliation is required.'});
      remaining=sourceBudgets.reduce((sum,row)=>sum+BigInt(row.amountLamports),0n);
      if(Object.values(state.v3BuybackOrders||{}).some(row=>row.mint===mint&&row.sourceKind!=='aggregate-collections'
        &&row.signature&&!verifiedV3BuybackOrder(row)))return json(res,409,{error:'An individual source buyback requires reconciliation first.'});
    }else if(unindexed){
      if(Object.values(state.v3Settlements||{}).some(row=>row.mint===mint))
        return json(res,409,{error:'This mint has indexed settlements; use their verified collection routes.'});
      const pending=v3BuybackNextOrder(state,collectionSignature).row;
      const reconciling=Boolean(pending?.signature&&pending.sourceKind==='onchain-policy'
        &&pending.mint===mint&&pending.programId===programId);
      let vault;
      if(reconciling){
        creator=pending.creator;initialAuthority=pending.initialAuthority;
      }else{
        const dashboard=await readDashboard({state,programId,connection,thresholdLamports});
        vault=dashboard.unindexedVaults?.find(row=>row.mint===mint);
        if(dashboard.unindexedStatus!=='verified'||vault?.status!=='verified')
          return json(res,409,{error:'Finalized unindexed policy and exact vault custody are required.'});
        creator=vault.creator;initialAuthority=vault.initialAuthority;
      }
      if(!authority?.publicKey||initialAuthority!==authority.publicKey.toBase58()||!creator)
        return json(res,409,{error:'Finalized unindexed policy and exact vault custody are required.'});
      const readiness=await verifyReadiness({connection,programId,
        expectedProgramDataSha256:hash,mint,creatorWallet:creator,
        initialAuthority,split:null});
      if(!readiness.ready){
        const rejection=readinessRejection(readiness);
        return json(res,rejection.status,{error:rejection.error});
      }
      if(reconciling) remaining=0n;
      else{
        const budget=await finalizedUnindexedV3Budget({connection,programId,mint,
          creator,initialAuthority});
        if(!budget || budget.vault.toBase58()!==vault.address
          ||String(budget.remaining)!==String(vault.pendingLamports))
          return json(res,409,{error:'Finalized unindexed policy and exact vault custody changed.'});
        remaining=budget.remaining;
      }
    } else {
    const launch=state.launches?.[mint];
    const collection=state.collections?.[collectionSignature];
    const settled=state.v3Settlements?.[collectionSignature];
    if(!authority?.publicKey||!launch?.onchainVerified||launch.cluster!=='devnet'
      ||launch.mint!==mint||launch.pumpFeeRoute?.scope!=='per-mint-v3'
      ||launch.pumpFeeRoute.programId!==programId
      ||launch.pumpFeeRoute.initialAuthority!==authority.publicKey.toBase58()
      ||collection?.mint!==mint||collection.signature!==collectionSignature
      ||collection.scope!=='per-mint-v3'||collection.status!=='collected'
      ||collection.onchainVerified!==true||collection.programId!==programId
      ||!/^[a-f0-9]{64}$/.test(String(collection.claimId||''))
      ||settled?.status!=='finalized'||settled.mint!==mint
      ||settled.collectionSignature!==collectionSignature)
      return json(res,409,{error:'Matching verified V3 launch, collection, and settlement are required.'});
    const readiness=await verifyReadiness({connection,programId,
      expectedProgramDataSha256:hash,mint,creatorWallet:launch.creatorWallet,
      initialAuthority:launch.pumpFeeRoute.initialAuthority,split:launch.pumpFeeRoute.protocolSplit});
    if(!readiness.ready){
      const rejection=readinessRejection(readiness);
      return json(res,rejection.status,{error:rejection.error});
    }
    if(readiness.configuredRouter!==collection.router)
      return json(res,409,{error:'The approved V3 buyback program or mint policy is not verified.'});
    const settlement=await loadSettlement({connection,
      signature:settled.settlementSignature,programId,mint,
      authority:launch.pumpFeeRoute.initialAuthority,creator:launch.creatorWallet,
      claimId:Buffer.from(collection.claimId,'hex'),
      expectedLamports:collection.collectedLamports,split:launch.pumpFeeRoute.protocolSplit,
      includePosition:settled.allocationPlan?.allocationVersion===2});
    if(!settlement||settlement.signature!==settled.settlementSignature)
      return json(res,409,{error:'Finalized V3 settlement proof is unavailable.'});
    let plan;
    try{plan=v3AllocationPlan({launch,settlement:{...settlement,programId,
      collectionSignature,settlementSignature:settled.settlementSignature}});}
    catch{return json(res,409,{error:'The buyback allocation cannot be reconstructed.'});}
    if(!isDeepStrictEqual(plan,settled.allocationPlan)
      ||BigInt(plan.protocol.buybackLamports)<=0n)
      return json(res,409,{error:'An exact payable V3 buyback allocation is required.'});
    creator=launch.creatorWallet;initialAuthority=launch.pumpFeeRoute.initialAuthority;
    split=launch.pumpFeeRoute.protocolSplit;
    settlementSignature=settled.settlementSignature;
    remaining=BigInt(plan.protocol.buybackLamports)
      -v3BuybackSourceSpent(state,collectionSignature,programId);
    }
    const input=await readInput();
    if (input && Object.keys(input).length) return json(res,400,{error:'Automatic buyback accepts no wallet-signed input.'});
    let next=v3BuybackNextOrder(state,collectionSignature);
    let saved=next.row;
    let id=aggregate?v3BuybackId(sourceBudgets.map(row=>row.source),next.round):unindexed?v3BuybackOnchainId(mint,next.round)
      :v3BuybackId([collectionSignature],next.round);
    if(saved && (saved.programId!==programId
      || saved.approvedHash!==hash.toLowerCase()
      || saved.buybackId!==id.toString('hex')
      || unindexed && (saved.sourceKind!=='onchain-policy'
        || saved.creator!==creator || saved.initialAuthority!==initialAuthority)
      || !saved.signature && BigInt(saved.maxTotalDebit||'0')>remaining))
      return json(res,409,{error:'The V3 buyback belongs to a different approved program or allocation.'});
    const proofFor=async row=>loadProof({connection,signature:row.signature,
      programId,sourceMint:mint,creator,
      initialAuthority,
      authority:authority.publicKey,baseTokenProgram:row.baseTokenProgram,priceSigner:row.priceSigner,
      buybackId:Buffer.from(row.buybackId,'hex'),spendableQuoteIn:row.spendableQuoteIn,
      minBaseAmountOut:row.minBaseAmountOut,maxTotalDebit:row.maxTotalDebit,
      pumpBuyInstruction:storedPumpInstruction(row),curveCreatorVaultRentLamports:row.curveCreatorVaultRentLamports,split});
    if(saved?.signature){
      const proof=await proofFor(saved);
      if(proof){
        if(qa)await reconcileQaAncillaryAttempt({store,mint,signature:saved.signature,connection});
        const finalized=await store.update(current=>{
          const row=current.v3BuybackOrders?.[next.key];
          if(row?.signature!==saved.signature) return null;
          return current.v3BuybackOrders[next.key]={...row,...proof,
            status:'finalized',finalizedAt:new Date().toISOString()};
        });
        if(finalized)await finalizeQaSourceCommitted(req,saved.signature);
        return finalized?json(res,200,finalized)
          :json(res,409,{error:'The V3 buyback changed during reconciliation.'});
      }
      if(qaSourceReconcileOnly(req))return json(res,409,{error:'Exact original is proof-only; no replacement, quote, signature or send.'});
      const outcome=(await connection.getSignatureStatuses([saved.signature],{
        searchTransactionHistory:true })).value?.[0];
      if(outcome===null&&await expiredTransactionAbsent(connection,saved)){
        await store.update(current=>{
          const active=current.v3BuybackOrders?.[next.key];
          if(active?.signature!==saved.signature)return;
          const {signature,signedTransaction,preparedTransaction,...rest}=active;
          current.v3BuybackOrders[next.key]={...rest,status:'queued',
            expiredSignatures:[...(active.expiredSignatures||[]),signature]};
        });
        return json(res,409,{error:'The expired transaction has no observed signature or receipt; the same immutable buyback ID is queued for recovery.'});
      }
      if(outcome?.confirmationStatus==='finalized'&&outcome.err){
        if(qa)await reconcileQaAncillaryAttempt({store,mint,signature:saved.signature,connection});
        const retried=await store.update(current=>{
          const row=current.v3BuybackOrders?.[next.key];
          if(row?.signature!==saved.signature)return null;
          const {signature,signedTransaction,preparedTransaction,expiresAt,
            submittedAt,...rest}=row;
          return current.v3BuybackOrders[next.key]={...rest,status:'queued',
            failedSignatures:[...(row.failedSignatures||[]),saved.signature]};
        });
        return retried?json(res,409,{error:'Finalized buyback attempt failed without a vault debit; queued for a new protected quote.'})
          :json(res,409,{error:'The failed V3 buyback changed during reconciliation.'});
      }
      return json(res,409,{error:'A submitted V3 buyback is awaiting finalized burn proof; reconcile its recorded signature.'});
    }
    if(remaining<=0n)return json(res,409,{error:'This V3 buyback allocation is fully spent.'});
    if(saved?.status==='prepared'&&Date.parse(saved.expiresAt)>Date.now())
      return json(res,409,{error:'An older creator-signed quote must expire before automatic execution.'});
    if(saved?.status==='prepared'){
      let cycleId=saved.cycleId;
      if(!cycleId){
        const dashboard=await readDashboard({state,programId,connection,thresholdLamports});
        if(dashboard.status!=='verified'||!dashboard.triggerReached)
          return json(res,409,{error:`Finalized buyback vaults have not reached the ${thresholdSol} trigger.`});
        cycleId=`v3-buyback:${Date.now()}`;
      }
      saved=await store.update(current=>{
        const row=current.v3BuybackOrders?.[next.key];
        if(row?.status!=='prepared'||Date.parse(row.expiresAt)>Date.now())return null;
        const {preparedTransaction,expiresAt,...rest}=row;
        return current.v3BuybackOrders[next.key]={...rest,status:'queued',cycleId};
      });
      if(!saved)return json(res,409,{error:'The expired V3 quote changed during recovery.'});
    }
    const priceService=buybackPriceService(env);
    if(!priceService)return json(res,200,{status:'paused',reason:'Independent Devnet buyback price signer is not configured.'});
    if(saved?.status!=='queued') {
      // A finished round's residue waits for a new threshold cycle. An
      // already queued row may finish after the dashboard drops below it.
      const dashboard=await readDashboard({state,programId,connection,thresholdLamports});
      const ageEligible=buybackAgeEligible(state,{mint,sourceCollectionSignature:requestedSource,
        amountLamports:String(remaining)},executionPolicy);
      if(dashboard.status!=='verified'||!dashboard.triggerReached&&!ageEligible)
        return json(res,409,{error:`Finalized buyback vaults have not reached the ${thresholdSol} trigger.`});
      const cycleId=`v3-buyback:${Date.now()}`;
      saved=await store.update(current=>{
        if(dashboard.triggerReached)queueV3BuybackCycle(current,{dashboard,programId,hash,cycleId});
        else if(!aggregate)current.v3BuybackOrders[next.key]={status:'queued',mint,collectionSignature,
          programId,approvedHash:hash.toLowerCase(),buybackId:id.toString('hex'),
          maxTotalDebit:String(remaining),round:next.round,cycleId,queuedAt:new Date().toISOString()};
        if(aggregate&&!current.v3BuybackOrders[next.key])current.v3BuybackOrders[next.key]={status:'queued',
          mint,collectionSignature,sourceKind:'aggregate-collections',sourceBudgets,
          programId,approvedHash:hash.toLowerCase(),buybackId:id.toString('hex'),
          maxTotalDebit:String(remaining),round:next.round,cycleId,queuedAt:new Date().toISOString()};
        return structuredClone(current.v3BuybackOrders[next.key]||null);
      });
      if(!saved||saved.status!=='queued')
        return json(res,409,{error:`The ${thresholdSol} buyback cycle could not be queued.`});
    }
    const vault=deriveMintVaultsV3(programId,mint)[6];
    const dailyBudget=remainingBuybackDailyBudget(state,programId,executionPolicy);
    const capped=remaining<executionPolicy.maxOrderLamports?remaining:executionPolicy.maxOrderLamports;
    const orderBudget=capped<dailyBudget?capped:dailyBudget;
    if(orderBudget<=0n)return json(res,409,{error:'Buyback daily budget is exhausted.'});
    const quoted=await quote({connection,vault,programId,cluster:solanaCluster,
      curveEnabled:env.FUNDED_V3_CURVE_BUYBACK_ENABLED==='true',
      budgetLamports:String(orderBudget)});
    if(BigInt(quoted.maxTotalDebit)<=0n
      ||BigInt(quoted.maxTotalDebit)>orderBudget)
      return json(res,409,{error:'The V3 market quote exceeds the remaining buyback allocation.'});
    const built=buildV3BuybackInstruction({programId,sourceMint:mint,
      authority:authority.publicKey,creator,buybackId:id,
      agencyPolicy:split?.agencyPercent!==undefined,
        ...quoted,priceSigner:priceService.signer});
    const lookup=await connection.getAddressLookupTable(new PublicKey(lookupAddress),{
      commitment:'finalized'});
    if(!lookup.value||!lookup.value.key.equals(new PublicKey(lookupAddress)))
      return json(res,503,{error:'The V3 buyback address lookup table is unavailable.'});
    const context=await connection.getLatestBlockhashAndContext('confirmed');
    let latest={...context.value,minContextSlot:context.context.slot,commitment:'confirmed',obtainedAt:new Date().toISOString()};
    const setupInstructions=v3BuybackFeeSetup({pumpBuyInstruction:quoted.pumpBuyInstruction,authority:authority.publicKey,
      curveCreatorVaultRentLamports:quoted.curveCreatorVaultRentLamports||'0'});
    const transactionInput={
      instruction:built.instruction,authority:authority.publicKey,
      blockhash:latest.blockhash,lookupTable:lookup.value,
      setupInstructions};
    let preparedTransaction=prepareV3BuybackTransaction(transactionInput);
    if(env.FUNDED_V3_BUYBACK_DYNAMIC_FEES==='true'){
      const resources=await estimateBuybackComputeBudget(connection,
        VersionedTransaction.deserialize(Buffer.from(preparedTransaction,'base64')),
        {maxPriorityLamports:Number(env.FUNDED_V3_BUYBACK_MAX_PRIORITY_LAMPORTS||10000)});
      preparedTransaction=prepareV3BuybackTransaction({...transactionInput,...resources});
    }
    const expiresAt=new Date(Date.now()+60_000).toISOString();
    const signed=VersionedTransaction.deserialize(Buffer.from(preparedTransaction,'base64'));
    let reserveCheck;
    try{reserveCheck=await verifyV3BuybackAuthorityReserve({connection,transaction:signed,authority:authority.publicKey,priceSigner:priceService.signer,setupCount:setupInstructions.length,feeCommitment:'confirmed',minContextSlot:latest.minContextSlot});}
    catch{return json(res,503,{error:'Verified buyback fees, setup rent and authority balance are unavailable.'});}
    if(!reserveCheck.ready)return json(res,409,{error:'Buyback setup and transaction fees would breach the protected 3 SOL authority reserve.'});
    if(reviewUnsigned){const reviewed=await reviewUnsigned({transaction:signed,quoted,built,mint,source:collectionSignature,orderKey:next.key,round:next.round,buybackId:id.toString('hex'),lifetime:latest});
      if(reviewed?.lifetime){if(reviewed.lifetime.blockhash!==signed.message.recentBlockhash)throw Error('Reviewed signing lifetime differs from its actual message.');latest=reviewed.lifetime;}
    }
    preparedTransaction=Buffer.from(signed.serialize()).toString('base64');
    if(signed.message.recentBlockhash!==latest.blockhash)throw Error('Actual buyback message differs from its signing lifetime.');
    await verifyBuybackLifetime(connection,latest,{minimumRemainingBlocks:40});
    let qaReservation=null;
    if(qa){const curve=isCurveBuy(quoted.pumpBuyInstruction),baseMint=quoted.pumpBuyInstruction.keys[curve?2:3].pubkey,baseAccountSize=getAccountLenForMint(await getMint(connection,baseMint,'finalized',quoted.baseTokenProgram)),maximumRentLamports=await qaAncillaryRentBound({connection,kind:'buyback',baseAccountSize,...(curve?{curveCreatorVaultRentLamports:quoted.curveCreatorVaultRentLamports||'0'}:{})}),maximumDebitLamports=await quoteQaAncillaryMaximum({connection,transaction:signed,configuration:qa.configuration,kind:'buyback',maximumRentLamports});qaReservation=await reserveQaAncillaryAttempt({store,mint,kind:'buyback',transaction:signed,maximumDebitLamports,sources:aggregate?sourceBudgets.map(s=>s.source):[collectionSignature]});if(!qaReservation)throw Error('Enrolled QA ancillary fence disappeared before buyback.');await assertQaAncillaryHeld({store,mint,attemptId:qaReservation.attemptId,transaction:signed});authority=v3AuthorityKeypair();if(!authority||String(authority.publicKey)!==qa.configuration.authority)throw Error('QA buyback authority differs from enrollment.');}
    await qaSourceBeforeSign(req);
    await cosignBuyback({connection,transaction:signed,program:programId,service:priceService,request:requestPriceSignature});
    await verifyBuybackLifetime(connection,latest,{minimumRemainingBlocks:20});
    await signTransaction(signed,[authority]);
    if(qa)await bindQaAncillarySigned({store,mint,attemptId:qaReservation.attemptId,transaction:signed});
    const signature=bs58.encode(signed.signatures[0]);
    const row={status:'verification-pending',mint,collectionSignature,
      programId,approvedHash:hash.toLowerCase(),
      settlementSignature,sourceKind:aggregate?'aggregate-collections':unindexed?'onchain-policy':'collection',
      blockhash:latest.blockhash,lastValidBlockHeight:latest.lastValidBlockHeight,
      blockhashCommitment:latest.commitment,blockhashContextSlot:latest.minContextSlot,blockhashObtainedAt:latest.obtainedAt,
      receiptAddress:built.receipt.toBase58(),
      ...(saved.expiredSignatures?{expiredSignatures:saved.expiredSignatures}:{}),
      ...(saved.failedSignatures?{failedSignatures:saved.failedSignatures}:{}),
      ...(aggregate?{sourceBudgets}:{}),
      ...(unindexed?{creator,initialAuthority}:{}),
      buybackId:id.toString('hex'),
      baseTokenProgram:quoted.baseTokenProgram.toBase58(),priceSigner:priceService.signer.toBase58(),
      spendableQuoteIn:quoted.spendableQuoteIn,
      minBaseAmountOut:quoted.minBaseAmountOut,
      maxTotalDebit:quoted.maxTotalDebit,
      pumpProgram:quoted.pumpBuyInstruction.programId.toBase58(),
      curveCreatorVaultRentLamports:quoted.curveCreatorVaultRentLamports||'0',
      pumpData:Buffer.from(quoted.pumpBuyInstruction.data).toString('base64'),
      pumpKeys:quoted.pumpBuyInstruction.keys.map(key=>({
        pubkey:key.pubkey.toBase58(),isSigner:key.isSigner,isWritable:key.isWritable})),
      preparedTransaction,expiresAt,signature,
      signedTransaction:Buffer.from(signed.serialize()).toString('base64'),
      submittedAt:new Date().toISOString(),createdAt:new Date().toISOString()};
    const prepared=await store.update(current=>{
      current.v3BuybackOrders||={};
      if(!aggregate&&activeAggregateOrder(current,mint))return null;
      if(aggregate&&Object.values(current.v3BuybackOrders).some(order=>order.mint===mint
        &&(order.signature&&!verifiedV3BuybackOrder(order)
          ||order.status==='prepared'&&Date.parse(order.expiresAt)>Date.now())))return null;
      if(remainingBuybackDailyBudget(current,programId,executionPolicy)<BigInt(row.maxTotalDebit))return null;
      if(aggregate){
        const budget=aggregateSourceBudget(current,mint,programId);
        if(sourceBudgets.some(source=>!budget.sources.some(row=>row.source===source.source&&row.amountLamports===source.amountLamports)))return null;
        for(const [key,order] of Object.entries(current.v3BuybackOrders))
          if(key!==next.key&&order.mint===mint&&!order.signature&&order.status!=='finalized'
            &&sourceBudgets.some(source=>source.source===order.collectionSignature))delete current.v3BuybackOrders[key];
      }
      const existing=current.v3BuybackOrders[next.key];
      if(existing?.signature||existing?.status==='finalized'
        ||existing?.status==='prepared'&&Date.parse(existing.expiresAt)>Date.now())
        return null;
      if(existing?.status!=='queued'||existing.cycleId!==saved.cycleId)return null;
      return current.v3BuybackOrders[next.key]={...row,cycleId:saved.cycleId,round:next.round};
    });
    if(!prepared)return json(res,409,{error:'Another V3 buyback execution is active.'});
    const submitted=await submit({connection:guardQaSourceAncillaryConnection({sourceGuard:qaSourceRequestV4(req)?.ticket?createQaSourcePhysicalGuard({request:req}):null,store,connection,mint,attemptId:qaReservation?.attemptId}),transaction:signed,authority,lifetime:latest});
    if(submitted!==signature) throw new Error('Submitted V3 buyback signature changed.');
    const proof=await proofFor(row);
    if(!proof)return json(res,503,{error:'Finalized V3 burn proof is unavailable; reconcile the recorded signature.'});
    if(qa)await reconcileQaAncillaryAttempt({store,mint,signature,connection});
    const finalized=await store.update(current=>{
      const active=current.v3BuybackOrders?.[next.key];
      if(active?.signature!==signature)return null;
      return current.v3BuybackOrders[next.key]={...active,...proof,
        status:'finalized',finalizedAt:new Date().toISOString()};
    });
    if(finalized)await finalizeQaSourceCommitted(req,signature);
    return finalized?json(res,200,finalized)
      :json(res,409,{error:'V3 buyback state changed after finality.'});
  };
}
