// Receipt-only app/resident protocol. No operation accepts bytes, approvals,
// a requested phase, a destination, an amount, or a signing authority.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {requireOwnedPairedClaimRepository} from './postgres-store.mjs';
import {requirePairedXSavedPlan} from './paired-x-plan-store.mjs';
import {requirePairedClaimIntent,pairedClaimUnits,pairedClaimDigest,requirePairedClaimOriginal} from './paired-claim-intent.mjs';
import {requirePairedClaimSession} from './paired-claim-service.mjs';
import {createPairedClaimTransport} from './paired-claim-transport.mjs';

const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const address=v=>typeof v==='string'&&String(new PublicKey(v))===v;
const kinds=['creator','referral','x'];
const pageSize=10;
function exact(value,keys){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype);
 const fields=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(fields).length===keys.length&&keys.every(k=>fields[k]?.enumerable&&Object.hasOwn(fields[k],'value')),'Exact paired receipt fields required.');
 return Object.fromEntries(keys.map(k=>[k,fields[k].value]));
}
export function pairedReceiptRequest(value){
 const v=exact(value,['generationId','intentId','recoveryOnly']);
 assert(typeof v.generationId==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(v.generationId)&&hash(v.intentId)&&v.recoveryOnly===true);
 return v;
}
export function pairedReceiptPhase(row){
 if(['paid','failed','expired'].includes(row.status))return null;
 for(const phase of row.intent.kind==='x'?['payout','cycle','reserve','funding']:['funding']){
  const saved=row.phases[phase];
  if(!saved)continue;
  if(saved.proof)return null;
  if(saved.original||phase==='funding'&&saved.signing&&saved.walletApproval)return phase;
 }
 return null;
}

export function pairedReceiptState(row){
 if(pairedReceiptPhase(row))return 'recoverable';
 if(row.intent.kind!=='x')return null;
 if(!row.phases.funding?.proof)return null;
 const plan=requirePairedXSavedPlan(row);
 if(row.status!=='paid')return 'funded';
 // Crediting a vault or opening a cycle is not a wallet payment. Check the
 // journal's immutable terminal proof against the exact saved payout wire.
 const {original,proof,before}=row.phases.payout;
 const {intent}=row;
 const checked=requirePairedClaimOriginal({intent,phase:'payout',before,original});
 assert(checked.cryptographicallyComplete&&proof&&proof.phase==='payout'&&proof.intentHash===row.intentId);
 assert(proof.generationId===row.generationId&&proof.pairedXContextHash===plan.contextHash&&proof.fundingProofHash===plan.fundingProofHash);
 assert(proof.recipientOwner===intent.wallet&&proof.recipientTokenAccount===plan.context.addresses.destination
  &&proof.quoteMint===intent.quoteMint&&proof.tokenProgram===intent.tokenProgram&&proof.amountUnits===intent.amountUnits);
 for(const key of ['signature','wireHash','messageHash'])assert.equal(proof[key],checked[key]);
 const {proofHash,accountContextSlot,programDataContextSlot,...immutable}=proof;
 assert.equal(pairedClaimDigest(immutable),proofHash);
 return 'paid';
}

// The app view deliberately omits the private creator authorization and plan.
// Pin its sealed source digest here. The primary reconstructs the full source.
export function pairedReceiptSource(state,descriptor,deployment,request){
 const {mint,kind,wallet,xUserId}=request;
 const source=state.devnetGenerationSources?.['protected-v3-launch:'+mint],launch=state.launches?.[mint];
 assert(source?.key?.kind==='protected-v3-launch'&&source.key.mint===mint&&hash(source.sourceHash));
 assert(source.binding?.generationId===descriptor.generationId&&source.binding.generationIdentityDigest===descriptor.generationIdentityDigest);
 assert(Number.isSafeInteger(source.native?.slot)&&source.native.slot>descriptor.baselineSlot
  &&typeof source.native.signature==='string'&&source.native.signature&&source.native.signature===launch?.signature);
 assert(launch.mint===mint&&launch.cluster==='devnet'&&launch.pumpFeeRoute?.scope==='per-mint-v3'
  &&launch.pumpFeeRoute.programId===deployment.programId&&launch.pumpFeeRoute.initialAuthority===deployment.authority);
 if(kind==='creator')assert.equal(launch.creatorWallet,wallet);
 if(kind==='x')assert.equal(String(launch.xUserId),xUserId);
 return source.sourceHash;
}

export function pairedReceiptScope(value,descriptor,recover){
 const v=exact(value,['schemaVersion','generationId','generationIdentityDigest','wallet','xUserId','expiresAt',
  ...(recover?['mint','kind','intentId','sourceHash']:['cursor'])]);
 assert(v.schemaVersion===1&&v.generationId===descriptor.generationId&&v.generationIdentityDigest===descriptor.generationIdentityDigest);
 requirePairedClaimSession({session:v});
 assert(v.xUserId===null||typeof v.xUserId==='string'&&/^[1-9]\d{0,23}$/.test(v.xUserId));
 if(recover){
  assert(kinds.includes(v.kind)&&address(v.mint)&&hash(v.intentId)&&hash(v.sourceHash));
  assert.equal(v.kind==='x',v.xUserId!==null);
 }else assert(v.cursor===null||hash(v.cursor));
 return v;
}
const fields=['mint','kind','level','intentId','quoteMint','decimals','intendedAmountUnits'];
function validateReceipt(receipt,scope){
 assert(kinds.includes(receipt.kind)&&address(receipt.mint)&&address(receipt.quoteMint)&&hash(receipt.intentId));
 assert(receipt.kind==='referral'?[1,2,3].includes(receipt.level):receipt.level===null);
 assert(receipt.kind!=='x'||scope.xUserId!==null);
 assert(Number.isInteger(receipt.decimals)&&receipt.decimals>=0&&receipt.decimals<=255);
 pairedClaimUnits(receipt.intendedAmountUnits,true);
}
export function pairedReceiptResponse(value,scope,recover){
 const paid=recover&&value?.status==='paid';
 const common=['schemaVersion','generationId','generationIdentityDigest','wallet','xUserId','originalOnly','financialAdmission'];
 const result=exact(value,[...common,...(recover?[...fields,'status',...(paid?['amountUnits']:[])]:['receipts','nextCursor'])]);
 for(const key of common.slice(0,5))assert.equal(result[key],scope[key]);
 assert(result.originalOnly===true&&result.financialAdmission===false);
 if(recover){
  validateReceipt(result,scope);
  for(const key of ['mint','kind','intentId'])assert.equal(result[key],scope[key]);
  assert(paid||result.status==='verification-pending');
  if(paid)assert.equal(result.amountUnits,result.intendedAmountUnits);
 }else{
  assert(Array.isArray(result.receipts)&&result.receipts.length<=pageSize);
  let previous=scope.cursor||'';
  for(const row of result.receipts){
   validateReceipt(exact(row,[...fields,'state']),scope);
   assert(row.state==='recoverable'||row.kind==='x'&&['paid','funded'].includes(row.state));
   assert(row.intentId>previous);previous=row.intentId;
  }
  assert(result.nextCursor===null||result.receipts.length===pageSize&&result.nextCursor===previous);
 }
 return result;
}

export function createPrivatePairedRecovery(custodyResident){
 const actual=requireDevnetGenerationCustodyResident(custodyResident),{store,generation,policy,rewardStore}=actual;
 const {context}=requireDevnetGenerationAdmission(generation),g=policy.generation,descriptor=generation.publicDescriptor();
 assert(context.custodyBootstrap&&!context.priceBootstrap);
 const repository=requireOwnedPairedClaimRepository(store);
 // This instance is never given a generation signing permit or an authority.
 const transport=createPairedClaimTransport({store,connection:context.connection});
 const current=async scope=>{
  await custodyResident.assertCurrent();
  assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);
  generation.assertStoreBindings({store,rewardStore});
  assert.equal(requireOwnedPairedClaimRepository(store),repository);
  requirePairedClaimSession({session:scope});
 };
 function describe(row,scope){
  const i=row.intent,valid=requirePairedClaimIntent(i);
  assert.equal(row.intentId,valid.intentHash);assert.equal(row.intentHash,valid.intentHash);
  assert.equal(row.generationId,g.generationId);assert.equal(i.wallet,scope.wallet);
  if(i.kind==='x')assert.equal(i.xUserId,scope.xUserId);
  for(const key of ['generationId','genesisHash','cluster'])assert.equal(i[key],g[key]);
  for(const key of ['programId','programDataSha256','authority'])assert.equal(i[key],g.deployment[key]);
  return{mint:i.mint,kind:i.kind,level:i.level,intentId:row.intentId,quoteMint:i.quoteMint,decimals:i.decimals,intendedAmountUnits:i.amountUnits};
 }
 async function request(value,recover){
  const scope=pairedReceiptScope(value,descriptor,recover);
  await current(scope);
  const {wallet,xUserId,generationId,generationIdentityDigest}=scope;
  const header={schemaVersion:1,generationId,generationIdentityDigest,wallet,xUserId,originalOnly:true,financialAdmission:false};
  if(!recover){
   const matches=await repository.receiptPage({generationId,wallet,xUserId,cursor:scope.cursor});
   const receipts=matches.slice(0,pageSize).map(row=>({...describe(row,scope),state:pairedReceiptState(row)}));
   await current(scope);
   return pairedReceiptResponse({...header,receipts,nextCursor:matches.length>pageSize?receipts.at(-1).intentId:null},scope,false);
  }
  const {intentId,mint,kind}=scope,row=await repository.read({generationId,intentId});
  assert(row,'Retained paired original required.');
  const receipt=describe(row,scope);
  assert(receipt.mint===mint&&receipt.kind===kind&&receipt.intentId===intentId);
  const phase=row.status==='paid'?(kind==='x'?'payout':'funding'):pairedReceiptPhase(row);
  assert(phase&&row.phases[phase],'No retained paired original to verify.');
  const inspected=await generation.inspectSource({source:{kind:'protected-v3-launch',mint}});
  const source=requireDevnetGenerationSourceIdentity(inspected);
  assert(source.generation===generation&&source.sourceHash===scope.sourceHash&&source.nativeSlot<=row.intent.preparationSlot&&inspected.creator===row.intent.creator);
  if(kind==='x')assert.equal(String((await store.read()).launches?.[mint]?.xUserId),xUserId);
  await current(scope);
  const result=await transport.reconcile({generationId,intentId,phase});
  await current(scope);
  const paid=result.status==='paid';
  assert(!paid||phase===(kind==='x'?'payout':'funding'));
  return pairedReceiptResponse({...header,...receipt,status:paid?'paid':'verification-pending',...(paid?{amountUnits:result.amountUnits}:{})},scope,true);
 }
 return Object.freeze({list:input=>request(input,false),recover:input=>request(input,true),stop:()=>transport.stop(),drain:()=>transport.drain()});
}
