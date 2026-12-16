// The app reads redacted history and submits fixed preparation identities.
// Only an earning wallet's verified partial can accompany a direct claim.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {communityCaptureInput} from './custody-community-runtime.mjs';
import {readCustodyCommunityArchive} from './custody-native-community-adapter.mjs';
import {recordedPumpCollectionPins} from './custody-native-pump-collection-adapter.mjs';
import {recordedSettlementPins} from './custody-native-v3-settlement-adapter.mjs';
import {requirePostgresStoreIdentity,requirePostgresStoreIsolation,requireOwnedCustodyHistoryReader} from './postgres-store.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {validateDevnetGenerationCustodyAPISelection} from './devnet-generation-policy.mjs';
import {projectedStandardFunding,isManagedFunding} from './custody-standard-funding.mjs';
import {custodyPreparationPublicData,custodyFundingPublicData} from './custody-preparation-public-data.mjs';
import {directAdapter,isDirectCategory,validateDirectWallet} from './custody-standard-disbursement.mjs';
import {isCustodyFundingKind} from './custody-funding-kinds.mjs';
import {custodyHash,decodeCustodyWire} from './custody-native-costs.mjs';
import {readCustodyResidentToken} from './custody-resident-token.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
import {pairedReceiptSource,pairedReceiptScope,pairedReceiptResponse} from './paired-claim-recovery.mjs';
import {requirePairedFundingEnabled} from './custody-paired-source.mjs';
import {authorizePairedHandoff} from './custody-paired-app.mjs';
import {pairedInspectionScope,pairedInspectionResponse,pairedPublicRequest,pairedNextAction,pairedPromptResponse,
 pairedWalletWire,pairedArchiveResponse,pairedActionResponse} from './custody-paired-public-protocol.mjs';
const clients=new WeakMap(),pairedOwners=new WeakMap();
export function requireOwnedPairedRecovery(facade,{store}){
 const client=pairedOwners.get(facade);
 assert(client,'Actual owned paired recovery facade required.');
 requireOwnedCustodyResidentClient(client,{store});
 return facade;
}
function exact(value,keys){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact custody client input required.');
 const d=Object.getOwnPropertyDescriptors(value);assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&'value' in d[k]),'Exact custody client fields required.');
 return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
export function verifyCommunityCaptureSummary(raw,record){
 const expected={mint:record.mint,migrationSignature:record.migrationSignature,drop:record.manifest.drop,
  root:record.manifest.root,snapshotHash:record.manifest.snapshotHash,migrationSlot:record.snapshot.slot,
  recipients:record.manifest.leaves.length,totalAmount:record.reservedBaseUnits,snapshotBasis:'pump-migration',
  status:'prepared',financialAdmission:false};
 assert.deepEqual(exact(raw,Object.keys(expected)),expected,'Community summary differs from the archived capture.');
 return expected;
}
const pending=record=>Object.assign(new Error('Exact resident custody status is pending recovery; no retry was requested.'),{status:503,code:'CUSTODY_RESIDENT_ORIGINAL_PENDING',originalOnly:true,...(record?{record}: {})});
export function requireOwnedCustodyResidentClient(client,{store,generation}={}){
 const saved=clients.get(client);assert(saved,'Actual owned custody resident client required.');const identity=requirePostgresStoreIdentity(saved.store);requireDevnetGenerationAdmission(saved.generation);assert.equal(requireOwnedCustodyHistoryReader(saved.store),saved.history);
 if(store)assert.equal(requirePostgresStoreIdentity(store),identity,'Custody resident client store differs.');if(generation)assert.equal(generation,saved.generation,'Custody resident client generation differs.');return client;
}
export function createCustodyResidentClient(options){
 const {store,generation}=exact(options,['store','generation']),identity=requirePostgresStoreIdentity(store),owned=requireDevnetGenerationAdmission(generation),history=requireOwnedCustodyHistoryReader(store);
 generation.assertStoreBindings({store});assert.equal(requirePostgresStoreIdentity(owned.store),identity);const g=owned.policy.generation,env=owned.context.env,active=new Set(),preparations=new Map(),aliases=new Map();let stopped=false;
 const check=()=>{assert(!stopped,'Resident client admission stopped.');assert.equal(requirePostgresStoreIdentity(store),identity);assert.equal(requireOwnedCustodyHistoryReader(store),history);generation.assertStoreBindings({store});};
 const run=work=>{const operation=trackProcessOperation('custody-resident-client',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 function scope(value){const input=exact(value,['reservationId']);assert(typeof input.reservationId==='string'&&/^[a-f0-9]{64}$/.test(input.reservationId),'Exact saved custody reservation required.');return{reservationId:input.reservationId,genesisHash:g.genesisHash,authority:g.deployment.authority,generationId:g.generationId};}
 async function read(locked){check();const result=await history.read(locked);check();assert(result?.record,'Actual redacted custody history required.');return{schemaVersion:1,...result.record,financialAdmission:false};}
 async function current(){check();await generation.assertReleaseCurrent();check();}
 function typedApp(){check();assert(!owned.context.residentBootstrap&&!owned.context.custodyBootstrap&&!owned.context.priceBootstrap&&requirePostgresStoreIsolation(store).component==='app'&&validateDevnetGenerationCustodyAPISelection(env),'Actual selected app custody reader required.');}
 async function postPrepared(operation,payload,paired){
  typedApp();await current();typedApp();const url=new URL(env.FUNDED_SIGNER_URL||'');assert(['http:','https:'].includes(url.protocol)&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash,'Pinned resident endpoint invalid.');
  const token=readCustodyResidentToken(env);await current();typedApp();
  if(operation.startsWith('paired/')){
   const {handoff,scope}=paired;
   await authorizePairedHandoff(handoff,{store,generation,scope});
   typedApp();requirePairedFundingEnabled(env,scope.kind);
   // No awaited release, source or identity checks after this final fence.
   assert(scope.expiresAt>Date.now());
  }
  return fetch(new URL('/custody/'+operation,url),{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(payload)});
 }
 async function publicResponse(response){
  if(!response.ok){await response.body?.cancel();throw pending();}assert(response.body,'Preparation response unavailable.');let size=0;const chunks=[];
  for await(const chunk of response.body){check();size+=chunk.byteLength;assert(size<=8192,'Preparation response exceeds its public limit.');chunks.push(Buffer.from(chunk));}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
 }
 function recoveryData(data){const {unsignedTransactionBase64,...facts}=data;return{...facts,status:'recovery-only',originalOnly:true};}
 const aliasKey=(fields,kind)=>fields.category?[kind,fields.mint,fields.collectionSignature,fields.category].join(':'):fields.settledLamports?'collection:'+fields.mint+':'+fields.settledLamports:fields.collectionSignature?'settlement:'+fields.mint+':'+fields.collectionSignature:fields.mint;
 function preparationInput(value){
  const input=exact(value,['kind','inputs']),collection=input.kind==='pump-curve-sol-collection',settlement=input.kind==='v3-settlement-sol';
  const funding=input.kind===directAdapter||isManagedFunding(input.kind);
  assert(funding||collection||settlement||input.kind==='reward-vault','Unsupported fixed app preparation kind.');
  const fields=exact(input.inputs,funding?['mint','collectionSignature','category']:collection?['mint','settledLamports']:settlement?['mint','collectionSignature']:['mint']);
  if(collection)assert(typeof fields.settledLamports==='string'&&/^(0|[1-9]\d{0,19})$/.test(fields.settledLamports));
  assert(typeof fields.mint==='string'&&String(new PublicKey(fields.mint))===fields.mint,'Canonical fixed preparation mint required.');
  if(funding)assert(isDirectCategory(fields.category)?(input.kind===directAdapter||input.kind==='v3-mint-automation'&&fields.category==='operations'):input.kind!==directAdapter&&isCustodyFundingKind(fields.category));
  if(funding||settlement){const s=fields.collectionSignature;assert(typeof s==='string'&&s.length<=88&&bs58.decode(s).length===64,'Canonical collection signature required.');}
  return{kind:input.kind,fields};
 }
 const inspectSuccessor=value=>run(async()=>{
  const {preparationId,successorId}=exact(value,['preparationId','successorId']);
  const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
  assert(hash(preparationId)&&hash(successorId)&&preparationId!==successorId);
  const response=await postPrepared('inspect-successor',{schemaVersion:1,preparationId,successorId});
  const proof=exact(await publicResponse(response),['schemaVersion','status','mint','generationId','generationIdentityDigest','previousPreparationId',
    'previousMessageHash','preparationId','messageHash','intentHash','financialAdmission']);
  assert(proof.schemaVersion===1&&proof.status==='unsigned-successor'&&proof.previousPreparationId===preparationId&&proof.preparationId===successorId
   &&proof.generationId===g.generationId&&proof.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest
   &&String(new PublicKey(proof.mint))===proof.mint&&hash(proof.previousMessageHash)&&hash(proof.messageHash)&&proof.previousMessageHash!==proof.messageHash
   &&hash(proof.intentHash)&&proof.financialAdmission===false);
  await current();typedApp();return proof;
 });
 async function retainPreparation(raw,fields,kind){
  const pins=fields.settledLamports?recordedPumpCollectionPins(await store.read(),g,fields.mint)
    :fields.collectionSignature?recordedSettlementPins(await store.read(),g,fields.mint,fields.collectionSignature)
    :{generationId:g.generationId,authority:g.deployment.authority,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,mint:fields.mint};
  if(fields.settledLamports)assert.equal(fields.settledLamports,pins.settledLamports);
  let data;
  if(fields.category){
   const {mint,collectionSignature,category}=fields;
   const source=requireDevnetGenerationSourceIdentity(await generation.inspectSource({source:{kind:'protected-v3-launch',mint}}));
   assert(source.generation===generation);
   const state=await store.read();
   data=custodyFundingPublicData(raw,kind,projectedStandardFunding({g,binding:source,sourceHash:source.sourceHash,env,
    launch:state.launches[mint],collection:state.collections[collectionSignature],settlement:state.v3Settlements[collectionSignature],kind:category}));
  }else data=await custodyPreparationPublicData(raw,pins);
  await current();typedApp();const key=aliasKey(fields,kind),alias=aliases.get(key),prior=preparations.get(data.preparationId);
  if(alias&&alias!==data.preparationId){
   const old=preparations.get(alias),previous=old.data;
   const proof=await inspectSuccessor({preparationId:alias,successorId:data.preparationId});
   assert(kind===previous.kind&&previous.walletSigners.length===data.walletSigners.length&&previous.walletSigners[0]===data.walletSigners[0]
    &&previous.intentId===data.intentId&&previous.intentHash===data.intentHash&&previous.messageHash!==data.messageHash
    &&proof.mint===fields.mint&&proof.previousMessageHash===previous.messageHash&&proof.messageHash===data.messageHash
    &&proof.intentHash===data.intentHash&&(!data.walletSigners.length||data.lastValidBlockHeight>previous.lastValidBlockHeight),'Retained preparation alias changed.');
   assert(!await preparedHistory(old));
   await current();typedApp();
   assert([alias,data.preparationId].includes(aliases.get(key)),'A newer owner preparation is retained.');
   old.recoveryOnly=true;old.data=recoveryData(previous);
  }
  if(prior){assert(prior.mint===fields.mint&&['kind','intentId','intentHash','phase','messageHash'].every(name=>prior.data[name]===data[name]),'Retained preparation identity changed.');if(prior.recoveryOnly)data=recoveryData(data);}
  const reservationId=custodyHash({domain:'custody-original-v1',genesisHash:g.genesisHash,authority:g.deployment.authority,messageHash:data.messageHash}),saved={mint:fields.mint,data:structuredClone(data),reservationId,recoveryOnly:data.status==='recovery-only'};
  preparations.set(data.preparationId,saved);aliases.set(aliasKey(fields,kind),data.preparationId);return structuredClone(saved.data);
 }
 const prepare=value=>run(async()=>{
  const {kind,fields}=preparationInput(value);
  try{
   const response=await postPrepared('prepare',{schemaVersion:1,kind,inputs:fields});return await retainPreparation(await publicResponse(response),fields,kind);
  }catch{throw pending();}
 });
 const inspectPreparation=value=>run(async()=>{
  const {kind,fields}=preparationInput(value);
  try{
   const response=await postPrepared('inspect-preparation',{schemaVersion:1,kind,inputs:fields}),result=exact(await publicResponse(response),['schemaVersion','preparation']);assert.equal(result.schemaVersion,1);
   if(result.preparation===null){await current();typedApp();assert(!aliases.has(aliasKey(fields,kind)),'A retained preparation alias cannot disappear.');return null;}
   return await retainPreparation(result.preparation,fields,kind);
  }catch{throw pending();}
 });
 function retained(value){typedApp();const input=exact(value,['preparationId']);assert(typeof input.preparationId==='string'&&/^[a-f0-9]{64}$/.test(input.preparationId),'Exact retained preparation ID required.');const saved=preparations.get(input.preparationId);assert(saved,'Actual retained app preparation required.');return saved;}
 function preparedStatus(saved){return{schemaVersion:1,preparationId:saved.data.preparationId,reservationId:saved.reservationId,messageHash:saved.data.messageHash,status:'prepared',originalOnly:true,financialAdmission:false};}
 async function preparedHistory(saved){
  check();const result=await history.read(scope({reservationId:saved.reservationId}));check();if(!result?.record)return null;const record=result.record;
  assert(record.family==='reward'&&['intentId','intentHash','phase','messageHash'].every(name=>record[name]===saved.data[name]),'Actual history differs from retained preparation.');return{schemaVersion:1,...record,financialAdmission:false};
 }
 const preparedRequest=(value,operation)=>run(async()=>{
  const saved=retained(value);let record=preparedStatus(saved);
  try{
   await current();typedApp();record=await preparedHistory(saved)||record;
   // A successful journal entry can precede its public launch, collection or settlement.
   // Reconcile the immutable original even when the caller requested execution.
   const projectSuccess=[directAdapter,'reward-vault','v3-settlement-sol','pump-curve-sol-collection','v3-reward-funding-sol'].includes(saved.data.kind)&&record.terminalOutcome==='succeeded';
   if(record.originalArchived===true&&['succeeded','failed','expired'].includes(record.terminalOutcome)&&!projectSuccess)return record;
   if(projectSuccess)operation='recover';
   if(operation==='execute'&&saved.recoveryOnly)throw pending(record);
   const response=await postPrepared(operation,{schemaVersion:1,preparationId:saved.data.preparationId});await response.body?.cancel();const actual=await preparedHistory(saved);record=actual||record;if(!response.ok||operation==='execute'&&!actual)throw pending(record);return record;
  }catch{throw pending(record);}
 });
 async function request(locked,operation){
  let record=await read(locked);
  try{
   await current();const url=new URL(env.FUNDED_SIGNER_URL||'');assert(['http:','https:'].includes(url.protocol)&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash,'Pinned resident endpoint invalid.');
   const token=readCustodyResidentToken(env);await current();
   const response=await fetch(new URL('/custody/'+operation,url),{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({schemaVersion:1,reservationId:locked.reservationId})});
   // The SQL projection is authoritative. Never parse or return remote wires.
   await response.body?.cancel();record=await read(locked);if(!response.ok)throw pending(record);return record;
  }catch{throw pending(record);}
 }
 const submitDirectWallet=value=>run(async()=>{
  const {preparationId,walletTransactionBase64}=exact(value,['preparationId','walletTransactionBase64']);
  const saved=retained({preparationId}),d=saved.data;
  assert(d.kind===directAdapter&&!saved.recoveryOnly&&d.walletSigners.length===1);
  validateDirectWallet(decodeCustodyWire(d.unsignedTransactionBase64),decodeCustodyWire(walletTransactionBase64),d.walletSigners[0]);
  const response=await postPrepared('submit-wallet',{schemaVersion:1,preparationId,walletTransactionBase64});
  const result=exact(await publicResponse(response),['schemaVersion','preparationId','status','messageHash','financialAdmission']);
  assert(result.schemaVersion===1&&result.preparationId===preparationId&&result.messageHash===d.messageHash
   &&result.status==='wallet-signature-retained'&&result.financialAdmission===false);
  return true;
 });
 const receipt=(value,recover)=>run(async()=>{
  const keys=['wallet','xUserId','expiresAt',...(recover?['generationId','intentId','mint','kind']:['cursor'])];
  typedApp();
  const descriptor=generation.publicDescriptor(),input=exact(value,keys);
  const source=recover?{sourceHash:pairedReceiptSource(await store.read(),descriptor,g.deployment,input)}:{};
  const scope=pairedReceiptScope({schemaVersion:1,generationId:descriptor.generationId,generationIdentityDigest:descriptor.generationIdentityDigest,
   ...input,...source},descriptor,recover);
  const response=await postPrepared(recover?'recover-paired-receipt':'list-paired-receipts',scope);
  const result=pairedReceiptResponse(await publicResponse(response),scope,recover);
  if(recover)assert.equal(pairedReceiptSource(await store.read(),descriptor,g.deployment,input),scope.sourceHash);
  await current();typedApp();assert(scope.expiresAt>Date.now());
  return result;
 });
 const pairedRecovery=Object.freeze({listPairedReceipts:input=>receipt(input,false),recoverPairedReceipt:input=>receipt(input,true)});
 // Only this reader can consume the inspection. The app rechecks the
 // original wallet session between these two operations.
 const inspections=new WeakMap();
 const inspectPairedFunding=value=>run(async()=>{
  typedApp();const {scope:source,handoff}=exact(value,['scope','handoff']),scope=pairedInspectionScope(source,generation.publicDescriptor());
  requirePairedFundingEnabled(env,scope.kind);
  const result=pairedInspectionResponse(await publicResponse(await postPrepared('paired/inspect',scope,{handoff,scope})),scope);
  await current();typedApp();assert(scope.expiresAt>Date.now());
  const inspection=Object.freeze({});inspections.set(inspection,{scope,handoff,results:result.results});return inspection;
 });
 const performPairedFunding=value=>run(async()=>{
  const {inspection,request}=exact(value,['inspection','request']),saved=inspections.get(inspection);
  assert(saved,'Actual paired reader inspection required.');inspections.delete(inspection);
  const {scope,results}=saved,{kind,wallet,mint,original}=scope,input=pairedPublicRequest(request);
  const action=pairedNextAction(input,scope,results),descriptor=generation.publicDescriptor();
  typedApp();pairedInspectionScope(scope,descriptor);requirePairedFundingEnabled(env,kind);
  if(action==='inspect')return results;
  // A late wallet reply is archived before checking any new eligibility.
  // Recovery never depends on the availability of a new preparation.
  const source=async()=>pairedReceiptSource(await store.read(),descriptor,g.deployment,scope);
  const pin=['execute','prepare'].includes(action)?await source():null;
  const send=async(operation,body)=>{
   assert(scope.expiresAt>Date.now());
   return publicResponse(await postPrepared(operation,body,saved));
  };
  const ref={schemaVersion:1,...original};let response;
  if(action==='prepare'){
   const raw=await send('paired/prepare',{schemaVersion:1,kind,mint,wallet});
   response=pairedPromptResponse(raw,scope,g.deployment.authority).results;
  }else if(action==='submit-wallet'){
   const walletTransactionBase64=pairedWalletWire(input.walletTransactionBase64,results[0],g.deployment.authority);
   response=[pairedArchiveResponse(await send('paired/submit-wallet',{...ref,walletTransactionBase64}),scope)];
  }else{
   assert(action==='execute'||action==='recover');
   const raw=await send(action==='execute'?'paired/execute':'paired/recover',ref);
   response=[pairedActionResponse(raw,scope,results[0])];
  }
  if(pin)assert.equal(await source(),pin);
  await current();typedApp();requirePairedFundingEnabled(env,kind);assert(scope.expiresAt>Date.now());
  return response;
 });
 const captureCommunity=value=>run(async()=>{
  const input=communityCaptureInput(value);
  typedApp();await current();
  const source=await generation.inspectSource({source:{kind:'protected-v3-launch',mint:input.mint}});
  const scope=requireDevnetGenerationSourceIdentity(source);
  assert(scope.generation===generation&&scope.source.mint===input.mint);
  const raw=await publicResponse(await postPrepared('community-capture',input));
  const ledger=await owned.rewardStore.read(),record=ledger.communityDrops?.[input.mint];
  assert(ledger.devnetGeneration?.generationIdentityDigest===scope.generationIdentityDigest&&record?.mint===input.mint
    &&record.migrationSignature===input.migrationSignature&&record.creator===source.creator
    &&record.fundingSignature===source.native.signature&&record.authority===g.deployment.authority
    &&record.programId===g.deployment.programId&&record.snapshot.slot>=scope.nativeSlot);
  await readCustodyCommunityArchive({directory:env.FUNDED_COMMUNITY_SNAPSHOT_ARCHIVE_DIR,record,programDataSha256:g.deployment.programDataSha256});
  await current();typedApp();
  return verifyCommunityCaptureSummary(raw,record);
 });
 const client=Object.freeze({
  pairedRecovery,inspectPairedFunding,performPairedFunding,
  captureCommunity,
  prepare,inspectPreparation,inspectSuccessor,submitDirectWallet,executePrepared:input=>preparedRequest(input,'execute'),recoverPrepared:input=>preparedRequest(input,'recover'),
  readHistory:input=>run(()=>read(scope(input))),
  execute:input=>run(()=>{const locked=scope(input);return request(locked,'execute');}),
  recover:input=>run(()=>{const locked=scope(input);return request(locked,'recover');}),
  stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);},
 });pairedOwners.set(pairedRecovery,client);clients.set(client,Object.freeze({store,generation,history}));return client;
}
