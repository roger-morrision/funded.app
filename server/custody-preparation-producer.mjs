// Fixed typed producers alone create private preparation transitions. Stored
// JSON is immutable evidence; each financial reservation needs a fresh quote.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {resolveCustodyRewardPreparationSource} from './custody-reward-preparation-source.mjs';
import * as factory from './postgres-store.mjs';
import {requireCustodyPreparationCommit} from './postgres/custody-preparations.mjs';
import {custodyHash,decodeCustodyWire,verifyCustodyNativeQuote,requireCustodyNativeQuote} from './custody-native-costs.mjs';
import {deriveCustodyRewardIntent,buildCustodyRewardTransaction} from './custody-native-reward-builders.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
const mutations=new WeakMap(),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function requireCustodyPreparationMutation(work){const kind=mutations.get(work);assert(kind,'Actual private custody preparation transition required.');return kind;}
function transition(kind,work){mutations.set(work,kind);return work;}
function exact(value,keys){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact custody preparation input required.');const d=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&'value' in d[k]),'Exact custody preparation fields required.');return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
const unavailable=id=>Object.assign(new Error('The retained private preparation requires original-only recovery.'),{status:503,code:'CUSTODY_PREPARATION_UNAVAILABLE',originalOnly:true,...(id?{preparationId:id}:{})});
export function createCustodyPreparationProducer(options){
 const {custodyResident}=exact(options,['custodyResident']),actual=requireDevnetGenerationCustodyResident(custodyResident),{store,generation,policy,rewardStore}=actual;
 const repository=factory.requireOwnedCustodyPreparationRepository(store),{connection}=requireDevnetGenerationAdmission(generation).context,g=policy.generation,descriptor=generation.publicDescriptor(),active=new Set();let stopped=false;
 const binding=Object.freeze({generationId:g.generationId,generationIdentityDigest:descriptor.generationIdentityDigest,genesisHash:g.genesisHash,authority:g.deployment.authority});
 const check=()=>{assert(!stopped,'Custody preparation admission stopped.');assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);assert.equal(factory.requireOwnedCustodyPreparationRepository(store),repository);generation.assertStoreBindings({store,rewardStore});};
 const run=work=>{const operation=trackProcessOperation('custody-preparation-producer',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 const current=async()=>{check();await custodyResident.assertCurrent();check();};
 function inputOf(value){const input=exact(value,['kind','inputs']);assert(input.kind==='reward-vault','Unsupported fixed custody preparation kind.');input.inputs=exact(input.inputs,['mint']);assert(typeof input.inputs.mint==='string'&&String(new PublicKey(input.inputs.mint))===input.inputs.mint,'Canonical managed mint required.');return input;}
 function checkedRow(row){
  assert(row?.version===1&&hex(row.preparationId)&&row.kind==='reward-vault'&&same(row.binding,binding),'Actual current-epoch private preparation required.');
  const input=inputOf({kind:row.kind,inputs:row.inputs}),r=row.request;assert(r?.adapter.kind==='reward-vault-v1'&&r.adapter.input.mint===input.inputs.mint&&r.authority===binding.authority&&r.generationId===binding.generationId&&r.generationIdentityDigest===binding.generationIdentityDigest&&r.genesisHash===binding.genesisHash,'Stored fixed preparation scope differs.');
  assert(row.requestHash===custodyHash(r),'Stored preparation request differs.');const wire=decodeCustodyWire(r.transactionBase64);
  assert(wire.signatures.length===0&&wire.messageHash===row.messageHash&&wire.message.toString('base64')===row.messageBase64&&same(wire.requiredSigners,[binding.authority])&&same(row.walletSigners,[]),'Stored preparation must remain custody-signature-free.');return row;
 }
 function response(row){checkedRow(row);return{schemaVersion:1,preparationId:row.preparationId,kind:row.kind,intentId:row.request.intentId,intentHash:row.request.intentHash,phase:row.request.phase,messageHash:row.messageHash,unsignedTransactionBase64:row.request.transactionBase64,walletSigners:[],financialAdmission:false};}
 const inputAlias=input=>custodyHash({version:1,...binding,kind:input.kind,inputs:input.inputs});
 async function retainedResponse(row){
  checkedRow(row);
  try{await current();const quote=await verifyCustodyNativeQuote({store,generation,request:structuredClone(row.request)});if(quote){requireCustodyNativeQuote(quote,{store,requestHash:row.requestHash,messageHash:row.messageHash});await current();return response(row);}}catch{}
  return{schemaVersion:1,preparationId:row.preparationId,kind:row.kind,intentId:row.request.intentId,intentHash:row.request.intentHash,phase:row.request.phase,messageHash:row.messageHash,walletSigners:[],status:'recovery-only',originalOnly:true,financialAdmission:false};
 }
 const inspectPreparation=value=>run(async()=>{
  const input=inputOf(value),prior=await repository.read({preparationId:'0'.repeat(64),aliasKeys:[inputAlias(input)]});check();
  if(!prior.row)return null;checkedRow(prior.row);assert(same(prior.row.inputs,input.inputs),'Retained preparation alias differs from the requested input.');return retainedResponse(prior.row);
 });
 const prepare=value=>run(async()=>{
  const input=inputOf(value),prior=await repository.read({preparationId:'0'.repeat(64),aliasKeys:[inputAlias(input)]});
  if(prior.row)return retainedResponse(prior.row);
  await current();
  const scope=await resolveCustodyRewardPreparationSource({store,generation,mint:input.inputs.mint});
  assert(scope.generation===generation&&scope.generationIdentityDigest===binding.generationIdentityDigest,'Actual private managed preparation source required.');
  const latest=await connection.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:scope.nativeSlot});assert(Number.isSafeInteger(latest?.context?.slot)&&latest.context.slot>=scope.nativeSlot&&Number.isSafeInteger(latest.value?.lastValidBlockHeight)&&latest.value.lastValidBlockHeight>0,'Actual native preparation lifetime required.');
  const adapterInput={cluster:'devnet',programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,mint:input.inputs.mint,blockhash:latest.value.blockhash,lastValidBlockHeight:latest.value.lastValidBlockHeight},request={version:1,...binding,sources:[{kind:scope.kind,mint:input.inputs.mint,sourceHash:scope.sourceHash}],receivingWallets:[],adapter:{kind:'reward-vault-v1',input:adapterInput}};
  Object.assign(request,deriveCustodyRewardIntent({request}));request.transactionBase64=buildCustodyRewardTransaction({kind:request.adapter.kind,input:adapterInput,authority:binding.authority}).serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
  const quote=await verifyCustodyNativeQuote({store,generation,request});assert(quote,'Actual fixed native preparation quote required.');const facts=requireCustodyNativeQuote(quote,{store,requestHash:custodyHash(request)});assert(facts.activeGeneration&&same(facts.requiredSigners,[binding.authority])&&facts.walletContributions.length===0);
  const preparationId=custodyHash({version:1,requestHash:facts.requestHash}),aliasKeys=[inputAlias(input),...(facts.economicAliases||[]).map(alias=>custodyHash({version:1,genesisHash:binding.genesisHash,authority:binding.authority,alias}))].sort();await current();
  let saved,retainedId=preparationId;
  try{saved=await repository.transact({preparationId,aliasKeys},transition('prepare',({row,databaseNow})=>{
   if(row){checkedRow(row);retainedId=row.preparationId;assert(same(row.inputs,input.inputs),'Preparation alias belongs to another fixed input.');return{row};}
   return{row:{version:1,preparationId,kind:input.kind,inputs:input.inputs,binding,request,requestHash:facts.requestHash,messageHash:facts.messageHash,messageBase64:facts.messageBase64,walletSigners:[],quoteHash:custodyHash(facts),createdAt:new Date(databaseNow).toISOString()}};
  }));}catch{throw unavailable(retainedId);}
  const stored=requireCustodyPreparationCommit(saved.receipt,repository);return retainedResponse(stored.row);
 });
 async function saved(value){const input=exact(value,['preparationId']);assert(hex(input.preparationId),'Exact private preparation ID required.');const stored=await repository.read(input);checkedRow(stored.row);return stored;}
 const reservationReference=value=>run(async()=>{
  const {row}=await saved(value);
  return{preparationId:row.preparationId,...binding,messageHash:row.messageHash,reservationId:custodyHash({domain:'custody-original-v1',genesisHash:binding.genesisHash,authority:binding.authority,messageHash:row.messageHash}),financialAdmission:false};
 });
 const resolveForReservation=value=>run(async()=>{
  const input=exact(value,['preparationId']);assert(hex(input.preparationId));await current();const stored=await saved(input);assert(stored.partials.length===0,'Unsupported partials cannot become a fixed preparation grant.');
  const request=structuredClone(stored.row.request),quote=await verifyCustodyNativeQuote({store,generation,request});if(!quote)throw unavailable(input.preparationId);requireCustodyNativeQuote(quote,{store,requestHash:stored.row.requestHash,messageHash:stored.row.messageHash});await current();return{request,quote};
 });
 const submitWallet=value=>run(async()=>{
  const input=exact(value,['preparationId','walletTransactionBase64']);assert(hex(input.preparationId));const wire=decodeCustodyWire(input.walletTransactionBase64),stored=await saved({preparationId:input.preparationId});
  assert(wire.message.toString('base64')===stored.row.messageBase64&&wire.signatures.length===0,'This fixed preparation accepts no wallet or custody signature.');
  return{schemaVersion:1,preparationId:input.preparationId,status:'wallet-signature-not-required',financialAdmission:false};
 });
 return Object.freeze({prepare,inspectPreparation,reservationReference,resolveForReservation,submitWallet,stop(){stopped=true;repository.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await repository.drain();}});
}
