// Dedicated server-side X orchestration. Fresh source/financial admission is
// owned by generation + transport, never by this session or a plan JSON label.
import assert from 'node:assert/strict';
import {requirePostgresStoreIdentity} from './postgres-store.mjs';
import {createPairedClaimJournal} from './paired-claim-journal.mjs';
import {createPairedClaimTransport} from './paired-claim-transport.mjs';
import {requirePairedClaimSession} from './paired-claim-service.mjs';
import {requirePairedLiveCosts} from './paired-claim-costs.mjs';
import {buildPairedClaimTransaction,pairedClaimDigest} from './paired-claim-intent.mjs';
import {requireDevnetGenerationAdmission,assertDevnetGenerationSourcePermit} from './devnet-generation-admission.mjs';
import {pairedXPhase} from './paired-x-phases.mjs';
import {requirePairedXSavedPlan} from './paired-x-plan-store.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

export function requirePairedXSession({session,intent,now=Date.now()}){
 assert(intent?.kind==='x','Dedicated X intent required.');const wallet=requirePairedClaimSession({session,wallet:intent.wallet,now});
 assert(typeof session.xUserId==='string'&&session.xUserId===intent.xUserId,'Authenticated X identity differs from the original beneficiary.');return wallet;
}
const pending=row=>({status:'verification-pending',intentId:row.intentId,intendedAmountUnits:row.intent.amountUnits,quoteMint:row.intent.quoteMint,decimals:row.intent.decimals,financialAdmission:false,replacementAllowed:false});
const owners=new WeakMap();
export function requireOwnedPairedXClaimService(service,{store}={}){
 const owned=owners.get(service);assert(owned,'An actual owned paired X claim service is required.');const identity=requirePostgresStoreIdentity(owned.store);
 if(store)assert.equal(identity,requirePostgresStoreIdentity(store),'Paired X service store differs.');return service;
}
export function createPairedXClaimService({store,connection,generation=null,rewardStore,authority}){
 requirePostgresStoreIdentity(store);const journal=createPairedClaimJournal({store,connection}),transport=createPairedClaimTransport({store,connection,generation,rewardStore,authority});let stopped=false;const active=new Set();
 const check=()=>{requirePostgresStoreIdentity(store);assert(!stopped,'Paired X service admission stopped.');};
 async function scoped(p){check();const row=await journal.readIntent({generationId:p.generationId,intentId:p.intentId});assert(row,'Saved paired X intent required.');requirePairedXSession({session:p.session,intent:row.intent});if(p.mint!==undefined)assert.equal(row.intent.mint,p.mint,'The paired X original belongs to another coin.');check();return row;}
 const description=row=>({cluster:'devnet',generationId:row.generationId,intentId:row.intentId,mint:row.intent.mint,wallet:row.intent.wallet,kind:'x',xUserId:row.intent.xUserId,quoteMint:row.intent.quoteMint,decimals:row.intent.decimals,financialAdmission:false});
 async function describe(p){return description(await scoped(p));}
 async function prepare(p){
  const row=await scoped(p),funding=row.phases.funding;if(!funding)return{...pending(row),status:'execution-unavailable',code:'PAIRED_X_NATIVE_PREPARATION_UNAVAILABLE'};
  if(row.phases.payout?.original||row.phases.payout?.proof)return transport.reconcile({generationId:row.generationId,intentId:row.intentId,phase:'payout'});
  if(funding.signing||funding.original||funding.proof)return transport.reconcile({generationId:row.generationId,intentId:row.intentId,phase:'funding'});
  // Even a fresh wallet approval is unavailable without the actual source permit.
  requireDevnetGenerationAdmission(generation);generation.assertStoreBindings({store,...(rewardStore?{rewardStore}:{})});await generation.assertReleaseCurrent();check();
  const request={source:{kind:'protected-v3-launch',mint:row.intent.mint},operation:'paired-claim-sign',intentId:row.intentId,intentHash:row.intentHash,phase:'funding',messageHash:funding.messageHash};
  const permit=await generation.requireSource(request);await assertDevnetGenerationSourcePermit({generation,permit,...request,store,...(rewardStore?{rewardStore}:{})});check();
  requirePairedLiveCosts({intent:row.intent,phase:'funding',before:funding.before});
  const transaction=buildPairedClaimTransaction({intent:row.intent,phase:'funding',before:funding.before});assert.equal(pairedClaimDigest(transaction.serializeMessage()),funding.messageHash);
  return{...pending(row),...description(row),status:'awaiting-wallet-signature',pairedClaimOriginal:true,claimIntentIds:[row.intentId],transactions:[{intentId:row.intentId,phase:'funding',pairedClaimOriginal:true,blockhash:funding.before.blockhash,lastValidBlockHeight:funding.before.lastValidBlockHeight,transactionBase64:transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')}]};
 }
 async function submit(p){const row=await scoped(p);assert(typeof p.transactionBase64==='string');return transport.execute({generationId:row.generationId,intentId:row.intentId,phase:'funding',walletApproval:p.transactionBase64});}
 async function preparePhase(p){
  const row=await scoped(p);assert(pairedXPhase(p.phase));requirePairedXSavedPlan(row);
  // Internal native preparer supplies these bytes; the journal independently
  // pins them to its archived funding/proof/plan before accepting a phase.
  requirePairedLiveCosts({intent:row.intent,phase:p.phase,before:p.before});
  return journal.reserveIntent({intent:row.intent,intentHash:row.intentHash,expectedRevision:row.revision,preparation:{phase:p.phase,before:structuredClone(p.before)}});
 }
 async function executePhase(p){const row=await scoped(p);assert(pairedXPhase(p.phase));requirePairedXSavedPlan(row);return transport.execute({generationId:row.generationId,intentId:row.intentId,phase:p.phase});}
 async function reconcile(p){const row=await scoped(p);assert(['automation','vault','funding'].includes(p.phase)||pairedXPhase(p.phase));return transport.reconcile({generationId:row.generationId,intentId:row.intentId,phase:p.phase});}
 const tracked=(label,work)=>p=>{const pending=trackProcessOperation('paired-x-'+label,()=>work(structuredClone(p)));active.add(pending);void pending.then(()=>active.delete(pending),()=>active.delete(pending));return pending;};
 const service=Object.freeze({describe:tracked('describe',describe),prepare:tracked('prepare',prepare),submit:tracked('submit',submit),preparePhase:tracked('phase-preparation',preparePhase),executePhase:tracked('phase-execution',executePhase),reconcile:tracked('reconciliation',reconcile),
  stop(){stopped=true;journal.stop();transport.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await transport.drain();await journal.drain();}});
 owners.set(service,{store});return service;
}
