// Fixed typed producers alone create private preparation transitions. Stored
// JSON is immutable evidence; each financial reservation needs a fresh quote.
import assert from 'node:assert/strict';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {parseCommunityPreparation,communityPreparationSigner,isCustodyCommunityKind,prepareCustodyCommunityRequest} from './custody-community-preparation.mjs';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {developerReleaseKind,prepareCustodyDeveloperRequest} from './custody-native-developer-adapter.mjs';
import {prepareCustodyMintAutomationRequest} from './custody-native-mint-automation.mjs';
import {prepareCustodyV3FundingRequest} from './custody-native-v3-funding-adapter.mjs';
import {directAdapter,isDirectCategory,validateDirectWallet} from './custody-standard-disbursement.mjs';
import {isCustodyFundingKind} from './custody-funding-kinds.mjs';
import {prepareCustodyDirectRequest,reviewDirectWalletPreparation} from './custody-native-v3-direct-adapter.mjs';
import {isManagedFunding} from './custody-standard-funding.mjs';
import {prepareCustodyPumpCollectionRequest} from './custody-native-pump-collection-adapter.mjs';
import {prepareCustodyV3SettlementRequest} from './custody-native-v3-settlement-adapter.mjs';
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
 function inputOf(value){
  const input=exact(value,['kind','inputs']),collection=input.kind==='pump-curve-sol-collection',settlement=input.kind==='v3-settlement-sol';
  if(isCustodyCommunityKind(input.kind))return parseCommunityPreparation(input);
  const funding=input.kind===directAdapter||isManagedFunding(input.kind);
  assert(funding||collection||settlement||input.kind===developerReleaseKind||input.kind==='reward-vault','Unsupported fixed custody preparation kind.');
  input.inputs=exact(input.inputs,funding?['mint','collectionSignature','category']:collection?['mint','settledLamports']:settlement?['mint','collectionSignature']:['mint']);
  if(collection)assert(typeof input.inputs.settledLamports==='string'&&/^(0|[1-9]\d{0,19})$/.test(input.inputs.settledLamports));
  assert(typeof input.inputs.mint==='string'&&String(new PublicKey(input.inputs.mint))===input.inputs.mint,'Canonical managed mint required.');
  if(funding)assert(isDirectCategory(input.inputs.category)?(input.kind===directAdapter||input.kind==='v3-mint-automation'&&input.inputs.category==='operations'):input.kind!==directAdapter&&isCustodyFundingKind(input.inputs.category));
  if(funding||settlement){const s=input.inputs.collectionSignature;assert(typeof s==='string'&&s.length<=88&&bs58.decode(s).length===64,'Canonical collection required.');}
  return input;
 }
 function checkedRow(row){
  assert(row?.version===1&&hex(row.preparationId)&&same(row.binding,binding),'Actual current-epoch private preparation required.');
  const input=inputOf({kind:row.kind,inputs:row.inputs}),r=row.request;
  const developer=row.kind===developerReleaseKind,community=isCustodyCommunityKind(row.kind);
  let signer=row.kind==='pump-curve-sol-collection'?g.deployment.keeper:binding.authority;
  if(community)signer=communityPreparationSigner({...input,request:r,appOwner:configuredDevnetProgram('devnet',g.deployment.programId)?.upgradeAuthority});
  else if(developer)assert(r?.adapter.kind===developerReleaseKind&&r.phase==='release'&&same(r.receivingWallets,[r.adapter.input.intent.creator])&&r.adapter.input.intent.payer===binding.authority);
  else if(row.kind===directAdapter||isManagedFunding(row.kind))assert(r?.adapter.kind===row.kind&&r.phase===(row.kind===directAdapter?'disbursement':row.kind==='v3-mint-automation'?'automation':'funding')
    &&r.adapter.input.collectionSignature===input.inputs.collectionSignature&&r.adapter.input.kind===input.inputs.category);
  else if(row.kind==='pump-curve-sol-collection')assert(r?.adapter.kind===row.kind&&r.phase==='collection'&&r.adapter.input.settledLamports===input.inputs.settledLamports);
  else if(row.kind==='v3-settlement-sol')assert(r?.adapter.kind===row.kind&&r.phase==='settlement'&&r.adapter.input.collectionSignature===input.inputs.collectionSignature);
  else assert(r?.adapter.kind==='reward-vault-v1'&&r.phase==='vault');
  assert(r.family===(community?'community':developer?'developer':'reward')&&(developer?r.adapter.input.intent.mint:r.adapter.input.mint)===input.inputs.mint&&r.authority===binding.authority&&r.generationId===binding.generationId&&r.generationIdentityDigest===binding.generationIdentityDigest&&r.genesisHash===binding.genesisHash,'Stored fixed preparation scope differs.');
  assert(row.requestHash===custodyHash(r),'Stored preparation request differs.');const wire=decodeCustodyWire(r.transactionBase64);
  const wallets=row.kind===directAdapter&&input.inputs.category!=='operations'?[r.receivingWallets[0]]:[];
  assert(wire.signatures.length===0&&wire.messageHash===row.messageHash&&wire.message.toString('base64')===row.messageBase64&&same(wire.requiredSigners,[...wallets,signer])&&same(row.walletSigners,wallets),'Stored preparation must remain custody-signature-free.');return row;
 }
 function response(row){checkedRow(row);return{schemaVersion:1,preparationId:row.preparationId,kind:row.kind,intentId:row.request.intentId,intentHash:row.request.intentHash,phase:row.request.phase,messageHash:row.messageHash,unsignedTransactionBase64:row.request.transactionBase64,walletSigners:[...row.walletSigners],...(row.walletSigners.length?{lastValidBlockHeight:row.request.adapter.input.lastValidBlockHeight}:{}),financialAdmission:false};}
 async function factsFor(request){
  if(request.adapter.kind===directAdapter&&request.adapter.input.kind!=='operations'){
   const wire=decodeCustodyWire(request.transactionBase64);
   const preview=await reviewDirectWalletPreparation({context:{store,generation,connection},request,wire});
   return{requestHash:custodyHash(request),messageHash:wire.messageHash,messageBase64:wire.message.toString('base64'),
     walletSigners:[preview.source.v3Direct.descriptor.allocation.recipient],economicAliases:preview.economicAliases,preview:preview.quote};
  }
  const quote=await verifyCustodyNativeQuote({store,generation,request});assert(quote,'Actual fixed native preparation quote required.');
  const facts=requireCustodyNativeQuote(quote,{store,requestHash:custodyHash(request)});
  if(request.adapter.kind==='v3-reward-funding-sol'||request.adapter.kind==='v3-mint-automation')
   assert((facts.nativeSource.v3Funding||facts.nativeSource.mintAutomation)?.descriptor.standard);
  const signer=request.adapter.kind==='community-approval-v1'?configuredDevnetProgram('devnet',g.deployment.programId)?.upgradeAuthority
   :request.adapter.kind==='pump-curve-sol-collection'?g.deployment.keeper:binding.authority;
  assert(facts.activeGeneration&&same(facts.requiredSigners,[signer])&&!facts.walletContributions.length);
  return facts;
 }
 const inputAlias=input=>custodyHash({version:1,...binding,kind:input.kind,inputs:input.inputs});
 async function retainedResponse(row){
  checkedRow(row);
  try{await current();const facts=await factsFor(row.request);assert(facts.requestHash===row.requestHash&&facts.messageHash===row.messageHash);await current();return response(row);}catch{}
  return{schemaVersion:1,preparationId:row.preparationId,kind:row.kind,intentId:row.request.intentId,intentHash:row.request.intentHash,phase:row.request.phase,messageHash:row.messageHash,walletSigners:[...row.walletSigners],...(row.walletSigners.length?{lastValidBlockHeight:row.request.adapter.input.lastValidBlockHeight}:{}),status:'recovery-only',originalOnly:true,financialAdmission:false};
 }
 async function expiredUnsignedPreview({row,partials,reserved,superseded}){
  if(reserved!==false||superseded!==false||partials.length)return false;
  const {blockhash,lastValidBlockHeight}=row.request.adapter.input;
  const commitment={commitment:'finalized',minContextSlot:g.baseline.slot};
  try{
   await current();
   const height=await connection.getBlockHeight(commitment);
   if(!Number.isSafeInteger(height)||!Number.isSafeInteger(lastValidBlockHeight)||height<=lastValidBlockHeight)return false;
   const valid=await connection.isBlockhashValid(blockhash,commitment);
   return valid.value===false&&Number.isSafeInteger(valid.context?.slot)&&valid.context.slot>=g.baseline.slot;
  }catch{return false;}
 }
 // Private worker lookup only. Do not re-quote an already accepted message:
 // the escrow, lifetime and destination may all have changed on restart.
 const inspectIdentity=selection=>run(async()=>{
  const input=inputOf(selection);
  const prior=await repository.read({preparationId:'0'.repeat(64),aliasKeys:[inputAlias(input)]});check();
  if(!prior.row)return null;
  const row=checkedRow(prior.row);
  assert(row.kind===input.kind&&same(row.inputs,input.inputs)&&prior.superseded===false&&!prior.partials.length);
  return {kind:row.kind,preparationId:row.preparationId,intentId:row.request.intentId,intentHash:row.request.intentHash,
   phase:row.request.phase,messageHash:row.messageHash,walletSigners:[],financialAdmission:false};
 });
 const inspectDeveloperIdentity=value=>inspectIdentity({kind:developerReleaseKind,inputs:value});
 const inspectCommunityIdentity=value=>inspectIdentity(parseCommunityPreparation(value));
 const inspectPreparation=value=>run(async()=>{
  const input=inputOf(value),prior=await repository.read({preparationId:'0'.repeat(64),aliasKeys:[inputAlias(input)]});check();
  if(!prior.row)return null;checkedRow(prior.row);assert(same(prior.row.inputs,input.inputs),'Retained preparation alias differs from the requested input.');return retainedResponse(prior.row);
 });
 const prepare=value=>run(async()=>{
  const input=inputOf(value),prior=await repository.read({preparationId:'0'.repeat(64),aliasKeys:[inputAlias(input)]});
  if(prior.row){
   checkedRow(prior.row);assert(prior.row.kind===input.kind&&same(prior.row.inputs,input.inputs));
   if(!await expiredUnsignedPreview(prior))return retainedResponse(prior.row);
  }
  await current();
  let request;
  if(isCustodyCommunityKind(input.kind)){
   const latest=await connection.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:g.baseline.slot});
   assert(Number.isSafeInteger(latest?.context?.slot)&&latest.context.slot>=g.baseline.slot);
   request=await prepareCustodyCommunityRequest({store,generation,...input,blockhash:latest.value.blockhash,lastValidBlockHeight:latest.value.lastValidBlockHeight});
  }else if(input.kind===developerReleaseKind){
   request=await prepareCustodyDeveloperRequest({store,generation,mint:input.inputs.mint});
  }else if(input.kind===directAdapter||isManagedFunding(input.kind)){
   const {mint,collectionSignature,category}=input.inputs;
   const latest=await connection.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:g.baseline.slot});
   assert(Number.isSafeInteger(latest?.context?.slot)&&latest.context.slot>=g.baseline.slot);
   const build=input.kind===directAdapter?prepareCustodyDirectRequest:input.kind==='v3-mint-automation'?prepareCustodyMintAutomationRequest:prepareCustodyV3FundingRequest;
   request=await build({store,generation,collectionSignature,kind:category,blockhash:latest.value.blockhash,lastValidBlockHeight:latest.value.lastValidBlockHeight});
   assert.equal(request.adapter.input.mint,mint);
  }else if(input.kind==='pump-curve-sol-collection'){
   const latest=await connection.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:g.baseline.slot});
   assert(Number.isSafeInteger(latest?.context?.slot)&&latest.context.slot>=g.baseline.slot);
   request=await prepareCustodyPumpCollectionRequest({store,generation,...input.inputs,blockhash:latest.value.blockhash,lastValidBlockHeight:latest.value.lastValidBlockHeight});
  }else if(input.kind==='v3-settlement-sol'){
   const {mint,collectionSignature}=input.inputs;
   const latest=await connection.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:g.baseline.slot});
   assert(Number.isSafeInteger(latest?.context?.slot)&&latest.context.slot>=g.baseline.slot,'Actual native settlement lifetime required.');
   request=await prepareCustodyV3SettlementRequest({store,generation,collectionSignature,blockhash:latest.value.blockhash,lastValidBlockHeight:latest.value.lastValidBlockHeight});
   assert.equal(request.adapter.input.mint,mint,'Settlement preparation belongs to another mint.');
  }else{
  const scope=await resolveCustodyRewardPreparationSource({store,generation,mint:input.inputs.mint});
  assert(scope.generation===generation&&scope.generationIdentityDigest===binding.generationIdentityDigest,'Actual private managed preparation source required.');
  const latest=await connection.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:scope.nativeSlot});assert(Number.isSafeInteger(latest?.context?.slot)&&latest.context.slot>=scope.nativeSlot&&Number.isSafeInteger(latest.value?.lastValidBlockHeight)&&latest.value.lastValidBlockHeight>0,'Actual native preparation lifetime required.');
  const adapterInput={cluster:'devnet',programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,mint:input.inputs.mint,blockhash:latest.value.blockhash,lastValidBlockHeight:latest.value.lastValidBlockHeight};
  request={version:1,...binding,sources:[{kind:scope.kind,mint:input.inputs.mint,sourceHash:scope.sourceHash}],receivingWallets:[],adapter:{kind:'reward-vault-v1',input:adapterInput}};
  Object.assign(request,deriveCustodyRewardIntent({request}));request.transactionBase64=buildCustodyRewardTransaction({kind:request.adapter.kind,input:adapterInput,authority:binding.authority}).serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
  }
  const facts=await factsFor(request);
  assert(facts.activeGeneration||input.kind===directAdapter&&facts.walletSigners?.length===1);
  const preparationId=custodyHash({version:1,requestHash:facts.requestHash}),aliasKeys=[inputAlias(input),...(facts.economicAliases||[]).map(alias=>custodyHash({version:1,genesisHash:binding.genesisHash,authority:binding.authority,alias}))].sort();await current();
  let saved,retainedId=preparationId;
  try{saved=await repository.transact({preparationId,aliasKeys},transition(prior.row?'preview-refresh':'prepare',({row,databaseNow,partials,reserved})=>{
   if(row){
    checkedRow(row);retainedId=row.preparationId;assert(same(row.inputs,input.inputs),'Preparation alias belongs to another fixed input.');
    if(!prior.row||!same(row,prior.row)||partials.length||reserved)return{row};
    assert(request.intentId===row.request.intentId&&request.intentHash===row.request.intentHash&&request.resourceKey===row.request.resourceKey
      &&same(request.receivingWallets,row.request.receivingWallets)&&same(request.sources,row.request.sources)
      &&request.adapter.input.blockhash!==row.request.adapter.input.blockhash);
   }else assert(!prior.row);
   return{row:{version:1,preparationId,...(prior.row?{previewRoot:prior.row.previewRoot||prior.row.preparationId}:{}),kind:input.kind,inputs:input.inputs,binding,request,requestHash:facts.requestHash,messageHash:facts.messageHash,messageBase64:facts.messageBase64,walletSigners:facts.walletSigners||[],quoteHash:custodyHash(facts),createdAt:new Date(databaseNow).toISOString()}};
  }));}catch{throw unavailable(retainedId);}
  const stored=requireCustodyPreparationCommit(saved.receipt,repository);return retainedResponse(stored.row);
 });
 async function saved(value){const input=exact(value,['preparationId']);assert(hex(input.preparationId),'Exact private preparation ID required.');const stored=await repository.read(input);checkedRow(stored.row);return stored;}
 const inspectSuccessor=value=>run(async()=>{
  const {preparationId,successorId}=exact(value,['preparationId','successorId']);assert(hex(successorId)&&preparationId!==successorId);await current();
  const before=await saved({preparationId}),old=before.row;
  assert(before.superseded===true&&!before.partials.length);
  const selected=await repository.read({preparationId:'0'.repeat(64),aliasKeys:[inputAlias({kind:old.kind,inputs:old.inputs})]});
  const next=checkedRow(selected.row);
  assert(selected.superseded===false&&next.preparationId===successorId&&next.previewRoot===(old.previewRoot||old.preparationId)
    &&next.kind===old.kind&&same(next.inputs,old.inputs)&&same(next.walletSigners,old.walletSigners)
    &&next.request.intentHash===old.request.intentHash&&next.request.intentId===old.request.intentId&&same(next.request.sources,old.request.sources)
    &&next.request.adapter.input.lastValidBlockHeight>old.request.adapter.input.lastValidBlockHeight&&next.messageHash!==old.messageHash);
  await current();
  return{schemaVersion:1,status:'unsigned-successor',mint:old.inputs.mint,generationId:binding.generationId,generationIdentityDigest:binding.generationIdentityDigest,
   previousPreparationId:preparationId,previousMessageHash:old.messageHash,preparationId:successorId,messageHash:next.messageHash,intentHash:next.request.intentHash,financialAdmission:false};
 });
 const reservationReference=value=>run(async()=>{
  const {row}=await saved(value);
  return{preparationId:row.preparationId,...binding,messageHash:row.messageHash,reservationId:custodyHash({domain:'custody-original-v1',genesisHash:binding.genesisHash,authority:binding.authority,messageHash:row.messageHash}),financialAdmission:false};
 });
 const resolveForReservation=value=>run(async()=>{
  const input=exact(value,['preparationId']);assert(hex(input.preparationId));await current();const stored=await saved(input);
  assert(stored.superseded===false,'A superseded unsigned preview cannot enter custody.');
  const request=structuredClone(stored.row.request);
  if(stored.row.walletSigners.length){
   const [partial]=stored.partials,wallet=stored.row.walletSigners[0];
   assert(request.adapter.kind===directAdapter&&stored.partials.length===1&&partial.publicKey===wallet&&partial.preparationId===input.preparationId);
   validateDirectWallet(decodeCustodyWire(request.transactionBase64),decodeCustodyWire(partial.transactionBase64),wallet);
   request.transactionBase64=partial.transactionBase64;
  }else assert(stored.partials.length===0,'Unsupported partials cannot become a fixed preparation grant.');
  const quote=await verifyCustodyNativeQuote({store,generation,request});if(!quote)throw unavailable(input.preparationId);
  requireCustodyNativeQuote(quote,{store,requestHash:custodyHash(request),messageHash:stored.row.messageHash});await current();return{request,quote};
 });
 const submitWallet=value=>run(async()=>{
  const input=exact(value,['preparationId','walletTransactionBase64']);assert(hex(input.preparationId));const wire=decodeCustodyWire(input.walletTransactionBase64),stored=await saved({preparationId:input.preparationId});
  if(stored.row.walletSigners.length){
   const wallet=stored.row.walletSigners[0],preparationId=input.preparationId;
   assert(stored.row.kind===directAdapter);
   validateDirectWallet(decodeCustodyWire(stored.row.request.transactionBase64),wire,wallet);
   const partial={preparationId,publicKey:wallet,transactionBase64:input.walletTransactionBase64};
   const aliasKeys=[inputAlias({kind:stored.row.kind,inputs:stored.row.inputs})];
   const committed=await repository.transact({preparationId,aliasKeys},transition('wallet-archive',({row})=>{
    assert(same(row,stored.row));return{row,partial};
   }));
   const snapshot=requireCustodyPreparationCommit(committed.receipt,repository);
   assert(same(snapshot.partials,[partial]));await current();
   return{schemaVersion:1,preparationId,status:'wallet-signature-retained',messageHash:wire.messageHash,financialAdmission:false};
  }
  assert(wire.message.toString('base64')===stored.row.messageBase64&&wire.signatures.length===0,'This fixed preparation accepts no wallet or custody signature.');
  return{schemaVersion:1,preparationId:input.preparationId,status:'wallet-signature-not-required',financialAdmission:false};
 });
 return Object.freeze({prepare,inspectCommunityIdentity,inspectDeveloperIdentity,inspectPreparation,inspectSuccessor,reservationReference,resolveForReservation,submitWallet,stop(){stopped=true;repository.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await repository.drain();}});
}
