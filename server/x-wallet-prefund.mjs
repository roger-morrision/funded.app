import assert from'node:assert/strict';
import{PublicKey}from'@solana/web3.js';import{allocationAuditHash}from'./allocation-audit-hash.mjs';import{expiryObjectHash}from'./reward-expiry-attempt.mjs';
import{createXWalletPhaseTransport}from'./x-wallet-reward-transport.mjs';import{withoutAppSignature}from'./x-wallet-presign.mjs';
import{xPrefundingContext,assertXPrefundingContext,xPrefundingStageTransaction,inspectXPrefundingStage,requireXPrefundingOriginal,verifyXPrefundingReceipt,verifyXPrefundingAccount,xPrefundingTarget,X_PREFUND_PHASES}from'./x-wallet-prefund-proof.mjs';
import{renewExactDevnetXApproval}from'./x-wallet-prefund-renewal.mjs';
import {createGenerationRewardBoundary,generationScopedRewardStore,capturedGenerationRewardStore,requireGenerationRewardOriginal} from './devnet-generation-reward-boundary.mjs';
const BUCKET='v3CreatorRewardFunding';
const pending=(signature=null)=>Object.assign(Error('Retain and reconcile the exact X original; no app-funded fallback or replacement is authorized.'),{code:'X_WALLET_ORIGINAL_PENDING',data:{status:'verification-pending',code:'X_WALLET_ORIGINAL_PENDING',signature,retryable:true,originalOnly:true}});

export function xPrefundingFeeProofs(record){
 const context=assertXPrefundingContext(record.context),proofs=[];
 for(const phase of X_PREFUND_PHASES){const attempt=record.attempts?.[phase];if(!attempt?.transactionBase64)continue;
  const proof=attempt.proof;assert(attempt.state==='verified'&&attempt.proofHash===expiryObjectHash(proof)&&proof?.contextHash===context.hash&&proof.phase===phase
   &&proof.signature===attempt.signature&&proof.finalized===true&&proof.balanceDeltaVerified===true&&proof.failed===false&&proof.feePayer===context.wallet);
  requireXPrefundingOriginal(attempt,{context});proofs.push({phase,signature:proof.signature,feePayer:proof.feePayer,feeLamports:String(proof.feeLamports),authorityAccountRentLamports:String(proof.authorityAccountRentLamports)});
 }
 assert(proofs.some(p=>p.phase==='funding'),'A verified funding original is required.');return proofs;
}

// Only trusted internal X funding routes construct these inputs after sessions,
// source proofs and allocation checks. No funding signature is invented here.
export async function executeXWalletPrefunding({store,connection,authority,programId,approvedHash,mint,launch,sources,wallet,input={},expiresAt,
 operationsRecipient,verifyReadiness,loadFunding,readOuterUserFees=null,authorize=()=>true,now=Date.now,renewExpiredApproval=renewExactDevnetXApproval,generation,generationPermit,generationOriginal}){
 let context,record;
 const archiveStore=capturedGenerationRewardStore(store),boundary=createGenerationRewardBoundary({generation,applicationStore:archiveStore});let sourceScope;
 try{
  sourceScope=await boundary.acquire({mint,sources,wallet,launch,programId,approvedHash},'fund',{generationPermit});
  if(boundary.selected())requireGenerationRewardOriginal(generationOriginal);
  store=generationScopedRewardStore(store,boundary,sourceScope);
  assert(typeof store?.update==='function'&&typeof store?.read==='function'&&typeof verifyReadiness==='function'&&typeof loadFunding==='function');
  assert(typeof wallet==='string'&&Number.isFinite(expiresAt)&&expiresAt>now()&&authorize());
  const first=await store.read(),members=sources.map(item=>{const s=first.v3Settlements?.[item.source];assert(s?.status==='finalized'&&s.mint===mint&&String(s.allocationPlan?.creatorDirected?.xLamports)===String(item.amount));return{source:item.source,amount:String(item.amount),settlementSignature:s.settlementSignature,allocationHash:allocationAuditHash(s.allocationPlan)};});
  const initial=first.v3Settlements[members[0].source];context=xPrefundingContext({programId,programDataSha256:approvedHash,authority:String(authority.publicKey),wallet,mint,creator:launch.creatorWallet,
   initialAuthority:launch.pumpFeeRoute.initialAuthority,split:launch.pumpFeeRoute.protocolSplit,recipients:[operationsRecipient,...[0,1,2].map(i=>initial.referralUpline?.[i]||PublicKey.default)],sources:members});
  const i=context.intent,xUserId=String(launch.xUserId||''),batch=members.length>1?{withdrawalId:i.fundingId,totalAmount:i.amountLamports,sources:i.sources.map(({source,amount})=>({source,amount}))}:null;assert(/^\d{1,24}$/.test(xUserId));
  const assertSources=state=>{const current=state.launches?.[mint];assert(current?.cluster==='devnet'&&current.onchainVerified===true&&current.creatorWallet===i.creator&&current.pumpFeeRoute?.scope==='per-mint-v3'&&current.pumpFeeRoute.programId===programId
    &&String(current.xUserId)===xUserId&&allocationAuditHash(current.pumpFeeRoute.protocolSplit||{})===allocationAuditHash(i.split)&&String(current.pumpFeeRoute.initialAuthority)===i.initialAuthority,'X launch/source identities changed.');
   for(const member of i.sources){const s=state.v3Settlements?.[member.source],c=state.collections?.[member.source];assert(c?.mint===mint&&c.status==='collected'&&c.onchainVerified===true&&c.cluster==='devnet'&&c.scope==='per-mint-v3'&&c.attribution==='mint-verified'&&c.programId===programId&&c.signature===member.source&&s?.mint===mint&&s.status==='finalized'&&s.settlementSignature===member.settlementSignature&&allocationAuditHash(s.allocationPlan)===member.allocationHash&&String(s.allocationPlan.creatorDirected?.xLamports)===member.amount&&String(s.allocationPlan.creatorDirected.xUserId)===xUserId,'X immutable source allocation changed.');}}
  const getRecord=(state,archive=false)=>{if(!archive)assertSources(state);const rows=i.sources.map(s=>state[BUCKET]?.[s.source]);assert(rows.every(Boolean));const r=rows[0].xWalletPreFunding;assert(r&&allocationAuditHash(r.context)===allocationAuditHash(context));assertXPrefundingContext(r.context);
   for(let n=0;n<rows.length;n++){const row=rows[n];assert(row.mint===mint&&row.recipient===i.recipient&&row.amount===i.sources[n].amount&&allocationAuditHash(row.xWalletPreFunding)===allocationAuditHash(r),'X funding members or originals differ.');}return r;};
  await store.update(state=>{assertSources(state);assert(expiresAt>now()&&authorize());const existing=i.sources.map(s=>state[BUCKET]?.[s.source]);
   if(existing.some(Boolean)){assert(existing.every(row=>row?.xWalletPreFunding),'An existing legacy funding original must be reconciled through its original path.');getRecord(state);return;}
   readOuterUserFees?.assertFreshEligibility?.(state);
   state[BUCKET]||={};const envelope={version:1,context:structuredClone(context),attempts:{}};
   for(const member of i.sources)state[BUCKET][member.source]={status:'awaiting-wallet-signature',mode:'x-recipient-wallet-v1',mint,collectionSignature:member.source,amount:member.amount,recipient:i.recipient,category:0,cluster:'devnet',programId,
    ...(batch?{batch:structuredClone(batch)}:{}),xWalletPreFunding:structuredClone(envelope)};
  });
  const storage={assertContext:async()=>{getRecord(await store.read());},readStage:async phase=>structuredClone(getRecord(await store.read()).attempts[phase]),
   changeStage:(phase,mutate,{freshEligibility=false,archive=false,presigned=false}={})=>(archive?archiveStore:store).update(state=>{
    // A matching signing reservation owns its archive even if live eligibility changes.
    if(freshEligibility&&readOuterUserFees?.assertFreshEligibility)readOuterUserFees.assertFreshEligibility(state);
    else if(!archive)readOuterUserFees?.assertState?.(state);
    const saved=getRecord(state,archive),out=mutate(saved.attempts,saved.attempts[phase]),active=saved.attempts[phase];
    // A co-signed original is archived without a signing step, so its archive write checks the shared setup target too.
    if((!archive||presigned)&&['automation','vault'].includes(phase)&&active?.signingToken){const target=String(xPrefundingTarget(context,phase));
     for(const row of Object.values(state[BUCKET]||{})){const other=row.xWalletPreFunding,a=other?.attempts?.[phase];if(!a?.signingToken||other.context?.hash===context.hash)continue;
      assertXPrefundingContext(other.context);if(String(xPrefundingTarget(other.context,phase))===target)throw pending(a.signature||null);}}
    for(const member of i.sources){const row=state[BUCKET][member.source];row.xWalletPreFunding=structuredClone(saved);
     const funding=saved.attempts.funding;if(funding?.transactionBase64){assert(!row.signature||row.signature===funding.signature);Object.assign(row,{status:'verification-pending',signature:funding.signature,signedTransaction:funding.transactionBase64,blockhash:funding.blockhash,lastValidBlockHeight:funding.lastValidBlockHeight,receiptAddress:i.withdrawal});}}
    return structuredClone(out);
   })};
  const assertCurrent=async()=>{await boundary.current(sourceScope);assert(expiresAt>now()&&authorize(),'The receiving-wallet session expired.');assertSources(await store.read());
   const ready=await verifyReadiness({connection,programId,cluster:'devnet',expectedProgramDataSha256:approvedHash,mint,creatorWallet:i.creator,initialAuthority:i.initialAuthority,split:i.split});assert(ready?.ready&&ready.protectedPolicy,'Current X funding deployment or policy is not verified.');};
  const assertFreshAuthorization=readOuterUserFees?.assertFreshAuthorization;
  if(!boundary.selected())await renewExpiredApproval({store,connection,context,getRecord,assertCurrent:async()=>{await assertCurrent();await assertFreshAuthorization?.();},
   input,readOuterUserFees,now,authority,authorize:()=>expiresAt>now()&&authorize()});
  let consumed=false;record=getRecord(await store.read());
  if(input.walletSignedTransaction){assert(/^[a-f0-9]{64}$/.test(input.walletApprovalId));const prior=Object.values(record.attempts).find(a=>a.walletApprovalId===input.walletApprovalId);
   // A co-signed approval the wallet changed is retained without the app signature it was given.
   if(prior?.walletSignedTransaction){assert([input.walletSignedTransaction,prior.presign&&withoutAppSignature(input.walletSignedTransaction,context.authority)].includes(prior.walletSignedTransaction),'A retained wallet-signed original cannot be replaced.');consumed=true;}}
  const requestApproval=async request=>{if(consumed||!input.walletSignedTransaction)return undefined;assert(input.walletApprovalId===request.walletApprovalId,'The wallet approval belongs to another X setup/funding phase.');consumed=true;return{walletApprovalId:input.walletApprovalId,walletSignedTransaction:input.walletSignedTransaction};};
  // App signs first, wallet last (presign). Each phase creates a never-closed program account at a fixed address
  // (automation PDA, reward vault PDA, funding withdrawal PDA keyed by fundingId) with `init`, so a renewed approval
  // can never run twice: a second landing fails on-chain. QA actors and generation originals keep the old order.
  const transport=createXWalletPhaseTransport({connection,storage,context,authority,assertCurrent,requestApproval,now,generation,applicationStore:archiveStore,generationPermit:sourceScope,generationOriginal,policy:{phases:X_PREFUND_PHASES,presign:true,readOuterUserFees,assertFreshAuthorization,
   validateContext:()=>assertXPrefundingContext(context),inspectStage:tx=>inspectXPrefundingStage(tx,{context}),requireOriginal:a=>requireXPrefundingOriginal(a,{context}),verifyReceipt:a=>verifyXPrefundingReceipt({connection,context,attempt:a,loadFunding}),
   approvalDetails:{mint,amountLamports:i.amountLamports,plannedRewardLamports:i.amountLamports,fundingVerified:false,fundingRecipient:i.recipient,principalPayer:'category-vault'}}});
  // An approved co-signed phase is sent first, before the setup accounts are re-read below.
  if(!consumed)await transport.sendApprovedPresigned(input.walletSignedTransaction?input.walletApprovalId:null);
  // Every existing full original reconciles BEFORE an account-presence shortcut.
  await transport.reconcileAll();
  for(const phase of X_PREFUND_PHASES){
   const attempt=await storage.readStage(phase);
   if(attempt?.transactionBase64){await transport.reconcile(phase);continue;}
   if(phase!=='funding'){
    const account=await connection.getAccountInfo(xPrefundingTarget(context,phase),'finalized');
    if(account){assert(verifyXPrefundingAccount(account,{context,phase}),'Existing X setup account differs.');continue;}
    const legacy=phase==='automation'?(await store.read()).v3MintAutomationInitializations?.[mint]:null;if(legacy?.signature)throw pending(legacy.signature);
   }
   await transport.send(xPrefundingStageTransaction({context,phase}));
  }
  record=getRecord(await store.read());const funding=record.attempts.funding;assert(funding?.state==='verified'&&funding.proof?.fundingVerified===true);
  const feeProofs=xPrefundingFeeProofs(record),feesHash=allocationAuditHash(feeProofs),funded=funding.proof.funded;
  const result=await store.update(state=>{const current=getRecord(state);assert(allocationAuditHash(current)===allocationAuditHash(record));let out;
   for(const member of i.sources){const old=state[BUCKET][member.source];assert(old.signature===funding.signature);state[BUCKET][member.source]={...old,...funded,amount:member.amount,collectionSignature:member.source,
     ...(batch?{batchTotalAmount:i.amountLamports,batch:structuredClone(batch)}:{}),status:'finalized',finalizedAt:old.finalizedAt||new Date(now()).toISOString(),xWalletFeeProofs:structuredClone(feeProofs),xWalletFeeProofsHash:feesHash,xWalletPreFunding:structuredClone(record)};out=state[BUCKET][member.source];}return structuredClone(out);});
  return{status:200,data:members.length===1?result:{status:'finalized',mint,kind:'creator-reward',wallet,collections:i.sources.map(s=>s.source),amountLamports:i.amountLamports,signature:funding.signature,xWalletFeeProofs:feeProofs,xWalletFeeProofsHash:feesHash}};
 }catch(error){
  if(error?.code==='X_WALLET_APPROVAL_REQUIRED')return{status:202,data:error.data};
  if(error?.code==='X_WALLET_ORIGINAL_PENDING')return{status:503,data:error.data};
  if(context)try{const saved=await store.read(),row=saved[BUCKET]?.[context.intent.sources[0].source],attempts=row?.xWalletPreFunding?.attempts||{},original=Object.values(attempts).find(a=>a.transactionBase64||a.signingToken);
   if(original)return{status:503,data:pending(original.signature||null).data};}catch{}
  return{status:Number.isInteger(error?.status)?error.status:409,data:{status:'verification-pending',code:'X_WALLET_PREFUNDING_REFUSED',error:'This exact X setup/funding approval could not be verified. Retain its original and check the same claim.',originalOnly:true,retryable:true}};
 }
}
