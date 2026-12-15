// Private primary owner only. No caller-provided amount, quote asset, account,
// transaction builder, signing callback or untrusted X-owner assertion.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {createCustodyPairedWalletPreparation} from './custody-paired-wallet-preparation.mjs';
import {createPairedClaimJournal} from './paired-claim-journal.mjs';
import {createCustodyReservationJournal,pairedSignerUninvoked} from './custody-reservation-journal.mjs';
import {readPairedClaimPreparations} from './paired-claim-preparation.mjs';
import {readPumpCreateEvent} from './launch-verification.mjs';
import {verifyCustodyNativeTerminal} from './custody-native-proof.mjs';
import {pairedData,pairedFundingSelector,pairedReservationScope,requirePairedFundingEnabled,requirePairedFundingTerms} from './custody-paired-source.mjs';

const closed=row=>['paid','failed','expired'].includes(row.status);
const hex=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const fields=['schemaVersion','preparationId','intentId','messageHash'];
export function pairedOriginalSelector(value,approval=false){
 const input=pairedData(value,approval?[...fields,'walletTransactionBase64']:fields);
 assert(input.schemaVersion===1&&hex(input.preparationId)&&hex(input.intentId)&&hex(input.messageHash),'Exact paired original IDs required.');
 if(approval)assert(typeof input.walletTransactionBase64==='string'&&input.walletTransactionBase64.length<=1644);
 return Object.freeze(input);
}
export function createCustodyPairedIntake(options){
 const {custodyResident}=pairedData(options,['custodyResident']);
 const owner=requireDevnetGenerationCustodyResident(custodyResident),{store,generation,policy,rewardStore}=owner;
 const {context}=requireDevnetGenerationAdmission(generation),{connection,env}=context,g=policy.generation;
 const wallets=createCustodyPairedWalletPreparation({custodyResident});
 const claims=createPairedClaimJournal({store,connection}),global=createCustodyReservationJournal({store,generation});
 let stopped=false;
 function check(){
  assert(!stopped&&requireDevnetGenerationCustodyResident(custodyResident)===owner);
  generation.assertStoreBindings({store,rewardStore});
 }
 const current=async()=>{check();await custodyResident.assertCurrent();check();};
 const id=intentId=>({generationId:g.generationId,intentId});
 async function prepare(value){
  const selector=pairedFundingSelector(value),{kind,mint,wallet}=selector;
  await current();requirePairedFundingEnabled(env,kind);
  const source={kind:'protected-v3-launch',mint},inspected=await generation.inspectSource({source});
  const scope=requireDevnetGenerationSourceIdentity(inspected);check();
  assert(scope.generation===generation&&same(scope.source,source)&&scope.nativeSlot>=g.baseline.slot);
  const summaries=await claims.readWalletSummary({generationId:g.generationId,wallet,xUserId:null});
  const originals=[];
  for(const s of summaries.filter(s=>s.kind===kind&&s.mint===mint&&!closed(s))){
   const row=await claims.expireUnsignedFunding({...id(s.intentId),generation});
   if(!closed(row))originals.push(row);
  }
  if(!originals.length){
   const state=await store.read(),launch=state.launches?.[mint];
   assert(launch?.mint===mint&&launch.creatorWallet===inspected.creator&&launch.signature===scope.nativeSignature,'Protected paired native launch required.');
   // The saved display flag is not source evidence. The opaque generation
   // inspection above reverified this exact native registration and policy.
   const creation=await connection.getTransaction(scope.nativeSignature,{commitment:'finalized',maxSupportedTransactionVersion:1});
   assert(creation?.slot===scope.nativeSlot&&creation.meta?.err===null&&creation.transaction.signatures[0]===scope.nativeSignature);
   const event=readPumpCreateEvent(creation.meta.logMessages);
   assert(event&&String(event.mint)===mint&&String(event.user)===inspected.creator);
   const native=await readPairedClaimPreparations({connection,generation:{generationId:g.generationId,cluster:g.cluster,
    genesisHash:g.genesisHash,...g.deployment,baselineSlot:Math.max(g.baseline.slot,scope.nativeSlot)},launch:{...launch,onchainVerified:true},state,wallet,kind,operationsRecipient:env.FUNDED_V3_OPERATIONS_RECIPIENT});
   for(const p of native.intents){
    assert(String(event.quoteMint)===p.intent.quoteMint,'Paired curve quote differs from native creation.');
    requirePairedFundingTerms({intent:p.intent,...p.preparation});
   }
   const fresh=requireDevnetGenerationSourceIdentity(await generation.inspectSource({source}));
   assert(fresh.generation===generation&&fresh.sourceHash===scope.sourceHash);
   await current();requirePairedFundingEnabled(env,kind);
   for(const p of native.intents)originals.push(await claims.reserveIntent(p));
  }
  assert(originals.length<=(kind==='creator'?1:3));
  const results=[];
  for(const summary of originals){
   const row=await claims.readIntent(id(summary.intentId)),i=row.intent,f=row.phases.funding;
   assert(i.wallet===wallet&&i.kind===kind&&i.mint===mint&&i.creator===inspected.creator&&i.preparationSlot>=scope.nativeSlot&&f);
   const quote=requirePairedFundingTerms({intent:i,phase:'funding',before:f.before});
   assert(!f.signing&&!f.original&&!closed(row)&&(!f.walletApproval||f.custody),'Legacy paired original requires its own recovery.');
   const {preparation}=await wallets.prepare({intentId:row.intentId});
   const saved=await wallets.restore({preparationId:preparation.preparationId});
   assert(saved.row.request.sources[0].sourceHash===scope.sourceHash);
   const pending=saved.archived||f.custody||preparation.originalOnly;
   results.push({schemaVersion:1,kind,mint,wallet,intentId:row.intentId,level:i.level,preparationId:preparation.preparationId,
    messageHash:f.messageHash,quoteMint:i.quoteMint,tokenProgram:i.tokenProgram,decimals:i.decimals,intendedAmountUnits:i.amountUnits,
    networkFeeLamports:quote.networkFeeLamports,maximumWalletDebitLamports:quote.maximumWalletDebitLamports,
    ...(pending?{status:'recovery-only',originalOnly:true}:{status:'awaiting-wallet-signature',unsignedTransactionBase64:preparation.unsignedTransactionBase64}),financialAdmission:false});
  }
  await current();return{schemaVersion:1,generationId:g.generationId,results,financialAdmission:false};
 }
 async function restore(input){
  const saved=await wallets.restore({preparationId:input.preparationId});
  assert(saved.row.pairedIntentId===input.intentId&&saved.row.messageHash===input.messageHash,'Paired saved original differs.');
  return saved;
 }
 async function submitWallet(value){
  const input=pairedOriginalSelector(value,true),saved=await restore(input);
  // Retain valid late replies before touching any new eligibility or RPC.
  const result=await wallets.submitWallet({capture:saved.capture,walletTransactionBase64:input.walletTransactionBase64});
  return{...result,intentId:input.intentId,messageHash:input.messageHash};
 }
 async function resolve(value,create){
  const input=pairedOriginalSelector(value),saved=await restore(input),locked=pairedReservationScope(saved.row);
  const prior=await global.readOriginal(locked);check();
  if(prior){
   assert(prior.request.intentId===input.intentId&&prior.messageHash===input.messageHash&&prior.request.family==='paired');
   if(!create||!pairedSignerUninvoked(prior))return{reservationId:locked.reservationId,execute:false};
   await current();requirePairedFundingEnabled(env,saved.row.request.adapter.input.intent.kind);
   assert(saved.archived&&prior.request.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest);
   const claim=await claims.readIntent(id(input.intentId));
   assert(same(claim.phases.funding.custody,{preparationId:input.preparationId,reservationId:locked.reservationId}));
   const refreshed=await wallets.resolveForReservation({capture:saved.capture});
   assert(same(refreshed.request,prior.request),'Reserved paired wallet contribution or original changed.');
   // Only an explicit execute may resume. The resident rechecks current
   // source, budget and role policy before the journal's locked invocation CAS.
   return{reservationId:locked.reservationId,execute:true};
  }
  if(!create)return null;
  await current();const {intent}=saved.row.request.adapter.input;requirePairedFundingEnabled(env,intent.kind);
  assert(saved.archived,'Paired wallet approval required before custody.');
  const claim=await claims.bindCustodyFunding({...id(input.intentId),preparationId:input.preparationId});
  assert.equal(claim.phases.funding.custody.reservationId,locked.reservationId);
  const resolved=await wallets.resolveForReservation({capture:saved.capture});await current();
  const reserved=await global.reserve(resolved);
  assert.equal(reserved.row.reservationId,locked.reservationId);
  return{reservationId:locked.reservationId,execute:Boolean(reserved.reservation)};
 }
 async function receipt(value){
  const input=pairedOriginalSelector(value),saved=await restore(input),locked=pairedReservationScope(saved.row);
  const result={...input,originalOnly:true,financialAdmission:false};
  const row=await global.readOriginal(locked);check();
  if(!row){
   const claim=await claims.expireUnsignedFunding({...id(input.intentId),generation,preparationId:input.preparationId});
   if(claim.status==='expired'&&claim.phases.funding.unsignedExpiry?.preparationId===input.preparationId)return{...result,status:'expired'};
   const current=await restore(input);
   return{...result,status:current.archived?'wallet-archived':'prepared'};
  }
  assert(row.request.family==='paired'&&row.request.intentId===input.intentId&&row.messageHash===input.messageHash);
  if(!['succeeded','failed'].includes(row.terminal?.outcome))return{...result,status:'verification-pending'};
  const archived=await global.recoverOriginal(locked);
  const proof=await verifyCustodyNativeTerminal({store,generation,original:archived.original});
  assert(proof,'Current paired native terminal proof required.');
  const claim=await claims.projectCustodyFunding({...id(input.intentId),proof});
  const i=claim.intent;
  if(claim.status==='failed'){
   const failure=claim.phases.funding.failure;
   return{...result,status:'failed',signature:failure.signature,networkFeeLamports:failure.feeLamports,
    transactionSlot:failure.transactionSlot,quoteMint:i.quoteMint,tokenProgram:i.tokenProgram,decimals:i.decimals};
  }
  assert(claim.status==='paid');
  return{...result,status:'paid',wallet:i.wallet,mint:i.mint,kind:i.kind,level:i.level,amountUnits:i.amountUnits,
   quoteMint:i.quoteMint,tokenProgram:i.tokenProgram,decimals:i.decimals,signature:claim.phases.funding.original.signature};
 }
 return Object.freeze({prepare,submitWallet,resolve,receipt,stop(){stopped=true;wallets.stop();claims.stop();global.stop();},
  async drain(){await Promise.all([wallets.drain(),claims.drain(),global.drain()]);}});
}
