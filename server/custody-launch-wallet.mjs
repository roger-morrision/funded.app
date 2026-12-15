// Primary-only collection of an exact creator + mint approval. This archive
// cannot issue an authority signature. Standard creator transport consumes
// a separate durable marker before the one allowed submission.
import {finalizedMessageFee} from './finalized-message-fee.mjs';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {isDeepStrictEqual as same} from 'node:util';
import {assertSymbolAvailable,symbolKey,reserveLaunchSymbol} from './launch-protections.mjs';
import {launchPolicyStatement} from '../launch-policy-auth.js';
import {requireStandardLaunchTransport} from './custody-launch-intake.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {createCustodyLaunchCreatorPolicy,requireCustodyLaunchCreatorPolicy} from './custody-launch-creator-policy.mjs';
import {createCustodyPromotionLaunchCreatorPolicy,requireCustodyPromotionLaunchCreatorPolicy} from './custody-launch-promotion-creator.mjs';
import {launchServiceExact as exact} from './custody-launch-service-quote.mjs';
import {decodeCustodyWire,custodyHash} from './custody-native-costs.mjs';
import {requireOwnedCustodyPreparationRepository} from './postgres-store.mjs';
import {requireCustodyPreparationCommit} from './postgres/custody-preparations.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
import {promotionLaunchConsentScope,promotionLaunchSendMarker,promotionLaunchConsentMaterial,verifyPromotionLaunchConsentRecord,verifyPromotionNativeEconomics} from './custody-launch-promotion-consent.mjs';

const kind='protected-v3-launch-wallet',mutations=new WeakMap();
const transition=(name,work)=>{mutations.set(work,name);return work;};
export function requireLaunchWalletMutation(work){
 const name=mutations.get(work);assert(name,'Actual private launch wallet transition required.');return name;
}
export function verifyLaunchWalletContributions(pins,walletTransactionBase64){
 return checkContributions(pins,walletTransactionBase64,false);
}
export function verifyPromotionLaunchWalletContributions(pins,walletTransactionBase64){
 return checkContributions(pins,walletTransactionBase64,true);
}
function checkContributions(pins,walletTransactionBase64,agency){
 const {creator,mint,authority,transactionBase64}=exact(pins,['creator','mint','authority','transactionBase64']);
 const original=decodeCustodyWire(transactionBase64),signed=decodeCustodyWire(walletTransactionBase64);
 assert(!original.signatures.length&&new Set([creator,mint,authority]).size===3&&original.requiredSigners[0]===creator
  &&same([...original.requiredSigners].sort(),[creator,mint,...(agency?[]:[authority])].sort()),'Exact unsigned launch signer inventory required.');
 assert(original.message.equals(signed.message)&&same(original.requiredSigners,signed.requiredSigners),'Launch wallet message differs from the retained original.');
 const signatures=new Map(signed.signatures.map(s=>[s.publicKey,s.signature]));
 assert(signatures.size===2&&signatures.has(creator)&&signatures.has(mint),'Only creator and mint signatures are accepted.');
 return {creatorSignature:signatures.get(creator),mintSignature:signatures.get(mint),messageHash:signed.messageHash,wireHash:signed.wireHash,financialAdmission:false};
}

// The sealed alias is created only by the successful unsigned review. RPC proof
// alone cannot stand in for either archived signature or the reviewed message.
export async function requireStandardLaunchArchive({store,binding,setup,transaction}){
 return requireLaunchArchive({store,binding,setup,transaction},false);
}
export async function requirePromotionLaunchArchive({store,binding,setup,transaction}){
 const saved=await requireLaunchArchive({store,binding,setup,transaction},true);
 consentBeforeSend(await retainedPromotionConsent(store,saved.row,saved.partial),setup);return saved;
}
export async function requirePromotionLaunchConsent({store,binding,setup,transaction}){
 const saved=await requireLaunchArchive({store,binding,setup,transaction},true);
 return consentBeforeSend(await retainedPromotionConsent(store,saved.row,saved.partial),setup);
}
async function requireLaunchArchive({store,binding,setup,transaction},promotion){
 const repository=requireOwnedCustodyPreparationRepository(store),mint=setup.mint;
 const alias=custodyHash({kind,binding,mint});
 const result=await repository.read({preparationId:alias,aliasKeys:[alias]});
 assert.equal(requireOwnedCustodyPreparationRepository(store),repository);
 const {row,aliases,partials}=requireCustodyPreparationCommit(result.receipt,repository);
 assert(row?.kind===kind&&(promotion?row.launchMode==='paid-promotion':!Object.hasOwn(row,'launchMode'))&&same(row.binding,binding)&&same(aliases,[{key:alias,preparationId:row.preparationId}])&&partials.length===1,'Retained matching launch mode wallet archive required.');
 const {createdAt,preparationId,...material}=row,request=row.request,registration=structuredClone(request.registration);
 assert(custodyHash(material)===preparationId&&request.mint===mint&&request.preparationId===setup.preparationId
  &&row.metadataStatementHash===setup.metadataStatementHash&&same(row.walletSigners,[setup.creator,mint])
  &&registration.marketingAgency&&request.serviceQuoteId===setup.canonicalPolicy.launchServiceFee?.quoteId,'Retained launch wallet preparation differs.');
 if(promotion)assert(request.promotionQuoteId===setup.canonicalPolicy.promotion?.quoteId&&typeof request.promotionQuoteId==='string'
  &&registration.creatorLaunchBurn?.quoteId===request.promotionQuoteId,'Retained promotion launch quote differs.');
 else assert(!Object.hasOwn(request,'promotionQuoteId')&&!registration.creatorLaunchBurn,'Promotion archive requires its dedicated verifier.');
 const [partial]=partials,creator=setup.creator;
 const facts=checkContributions({creator,mint,authority:binding.authority,transactionBase64:request.transactionBase64},partial.walletTransactionBase64,true);
 assert(same(partial,{version:1,preparationId,publicKey:creator,mint,walletTransactionBase64:partial.walletTransactionBase64,...facts})
  &&facts.messageHash===row.messageHash&&facts.creatorSignature===setup.native.signature,'Retained launch wallet contributions differ.');
 registration.signature=registration.pumpFeeRoute.transaction=facts.creatorSignature;
 registration.policyStatement=launchPolicyStatement(registration);
 registration.policySignature=setup.registration.policySignature;
 assert(same(registration,setup.registration),'Retained launch wallet registration differs.');
 if(transaction){
  const wire=decodeCustodyWire(partial.walletTransactionBase64),{meta}=transaction,actual=transaction.transaction;
  assert(wire.message.equals(Buffer.from(actual.message.serialize()))
   &&same(actual.signatures,[facts.creatorSignature,facts.mintSignature]),'Native Standard launch differs from wallet archive.');
  assert(same(row.resolved,{writable:meta.loadedAddresses?.writable?.map(String),readonly:meta.loadedAddresses?.readonly?.map(String)}),'Standard native lookup resolution differs.');
  const keys=[...wire.transaction.message.staticAccountKeys.map(String),...row.resolved.writable,...row.resolved.readonly],authority=keys.indexOf(binding.authority);
  assert(meta.preBalances?.length===keys.length&&meta.postBalances?.length===keys.length&&authority>0
   &&Number.isSafeInteger(meta.preBalances[0])&&Number.isSafeInteger(meta.postBalances[0])&&meta.postBalances[0]>=0
   &&meta.preBalances[authority]===meta.postBalances[authority]&&String(meta.fee)===row.economics.networkFeeLamports
   &&meta.preBalances[0]-meta.postBalances[0]>=meta.fee+Number(row.economics.treasuryCreditLamports)
   &&BigInt(meta.preBalances[0])-BigInt(meta.postBalances[0])<=BigInt(row.economics.creatorDebitLamports),'Finalized Standard creator debit differs from the private approval.');
  if(promotion)verifyPromotionNativeEconomics(row,transaction,keys,binding);
 }
 if(promotion)return structuredClone({row,partial});
}

async function retainedPromotionConsent(store,row,partial){
 const repository=requireOwnedCustodyPreparationRepository(store),marker=promotionLaunchSendMarker(row,partial);
 const read=async scope=>{const result=await repository.read(scope);assert.equal(requireOwnedCustodyPreparationRepository(store),repository);const saved=requireCustodyPreparationCommit(result.receipt,repository);assert(!saved.aliases.length&&!saved.partials.length);return saved.row;};
 const consent=await read(promotionLaunchConsentScope(row.preparationId)),send=await read({preparationId:marker.preparationId});
 if(send){const {maximumAuthorityDebitLamports,consentId,...base}=send;assert(same(base,marker)&&/^[1-9]\d*$/.test(maximumAuthorityDebitLamports)&&(consentId===undefined||/^[a-f0-9]{64}$/.test(consentId)),'Retained promotion send marker differs.');}
 return{consent,marker:send,facts:consent?verifyPromotionLaunchConsentRecord({row,partial,consent}):null};
}
function consentBeforeSend(saved,setup){
 assert(saved.consent&&saved.marker?.consentId===saved.facts.consentId,'Durable promotion consent must precede the exact send marker; legacy transport cannot be upgraded.');
 if(setup)assert(setup.registration.policySignature===saved.consent.policySignature&&same(setup.canonicalPolicy,saved.facts.canonicalPolicy),'Setup must consume the exact retained promotion consent.');return saved.facts;
}

// The selected writer rechecks the sealed retirement alias while it holds
// the same ledger lock used to release a ticker. A retirement committed
// after the check waits for this lease and releases only its own mint.
export async function standardMetadataLease({generation,mint,preparationId,reserve=false}){
 const {context,policy}=requireDevnetGenerationAdmission(generation),{store,connection}=context,g=policy.generation;
 assert(context.custodyBootstrap);
 const repository=requireOwnedCustodyPreparationRepository(store);
 const prepared=await generation.inspectLaunchPreparation({mint,preparationId});
 assert(prepared.kind==='protected-v3-launch'&&prepared.creatorAuthorization.kind==='wallet-metadata-v1');
 const record=prepared.creatorAuthorization.record;
 assert(record.mint===mint&&record.creatorWallet===prepared.creator);
 const binding={generationId:g.generationId,generationIdentityDigest:generation.publicDescriptor().generationIdentityDigest,
  genesisHash:g.genesisHash,authority:g.deployment.authority,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256};
 const alias=custodyHash({kind,binding,mint});
 const read=async scope=>requireCustodyPreparationCommit((await repository.read(scope)).receipt,repository).row;
 const retired=async()=>{
  const row=await read({preparationId:alias,aliasKeys:[alias]});
  if(!row)return false;
  assert(same(row.binding,binding));
  if(row.kind==='standard-v3-cancelled-unprepared'){
   assert(row.mint===mint&&row.metadataPreparationId===preparationId&&row.creator===prepared.creator);return true;
  }
  assert(row.kind===kind&&row.request.mint===mint&&row.request.preparationId===preparationId);
  const expiry=await read({preparationId:custodyHash({kind:'standard-v3-expired-unsigned',walletPreparationId:row.preparationId})});
  if(!expiry)return false;
  assert(expiry.walletPreparationId===row.preparationId&&expiry.mint===mint&&same(expiry.binding,binding));return true;
 };
 const summary={mint,preparationId};
 const inactive=await retired();
 if(!reserve||inactive)return {...summary,retired:inactive};
 const guarded={
  read:()=>store.read(),
  update:mutate=>store.update(async state=>{
   if(await retired())return {...summary,retired:true};
   const previous=state.launchSymbolReservations?.[symbolKey(record.symbol)],lease=mutate(state);
   assert(lease.mint===mint&&lease.creatorWallet===prepared.creator&&!lease.registered);
   // Existing leases may already be sealed into an exact wallet preparation.
   if(lease!==previous)lease.metadataPreparationId=preparationId;
   else assert(lease.metadataPreparationId===undefined||lease.metadataPreparationId===preparationId);
   return {...summary,retired:false,expiresAt:lease.expiresAt};
  })
 };
 return reserveLaunchSymbol({store:guarded,record,mintExists:async address=>Boolean(await connection.getAccountInfo(new PublicKey(address),'confirmed'))});
}

export function createCustodyLaunchWallet(options){
 return createLaunchWallet(options,false);
}
export function createCustodyPromotionLaunchWallet(options){
 return createLaunchWallet(options,true);
}
// Both named factories close over this selection. Caller JSON, callbacks and
// retained rows cannot choose a verifier, transport or another launch mode.
function createLaunchWallet(options,promotion){
 const {custodyResident}=exact(options,['custodyResident']),owner=requireDevnetGenerationCustodyResident(custodyResident);
 const {store,generation,policy,rewardStore}=owner,repository=requireOwnedCustodyPreparationRepository(store);
 const verifier=promotion?createCustodyPromotionLaunchCreatorPolicy({custodyResident}):createCustodyLaunchCreatorPolicy({custodyResident}),g=policy.generation;
 const binding={generationId:g.generationId,generationIdentityDigest:generation.publicDescriptor().generationIdentityDigest,
  genesisHash:g.genesisHash,authority:g.deployment.authority,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256};
 const captures=new WeakMap(),active=new Set();let stopped=false;
 function check(){
  assert(!stopped,'Launch wallet capture stopped.');
  assert.equal(requireDevnetGenerationCustodyResident(custodyResident),owner);
  assert.equal(requireOwnedCustodyPreparationRepository(store),repository);
  generation.assertStoreBindings({store,rewardStore});
 }
 function run(name,work){
  const operation=trackProcessOperation('custody-launch-wallet-'+name,work);
  active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;
 }
 async function economics(request,signed){
  if(!request.registration.marketingAgency)return undefined;
  const {connection}=requireDevnetGenerationAdmission(generation).context;
  const wire=decodeCustodyWire(signed||request.transactionBase64),claim=request.registration.launchServiceFee;
  const addresses=[request.registration.creatorWallet,claim.recipient,binding.authority];
  assert(new Set(addresses).size===3,'Standard fee payer, treasury and authority must be distinct.');
  const fee=await finalizedMessageFee(connection,wire.transaction.message,g.baseline.slot);check();
  assert(Number.isSafeInteger(fee?.context?.slot)&&fee.context.slot>=g.baseline.slot&&Number.isSafeInteger(fee.value)&&fee.value>0&&fee.value<=50000,'Standard creator network fee outside bounds.');
  const before=await connection.getMultipleAccountsInfoAndContext(addresses.map(a=>new PublicKey(a)),{commitment:'finalized',minContextSlot:fee.context.slot});check();
  assert(Number.isSafeInteger(before?.context?.slot)&&before.context.slot>=fee.context.slot&&before.value?.length===3);
  const after=await connection.simulateTransaction(wire.transaction,{commitment:'finalized',sigVerify:Boolean(signed),replaceRecentBlockhash:false,minContextSlot:before.context.slot,accounts:{encoding:'base64',addresses}});check();
  assert(Number.isSafeInteger(after?.context?.slot)&&after.context.slot>=before.context.slot&&after.value?.err===null&&after.value.accounts?.length===3,'Exact Standard creator simulation required.');
  const lamports=account=>{assert(Number.isSafeInteger(account?.lamports)&&account.lamports>=0,'Exact Standard balance required.');return BigInt(account.lamports);};
  const [payer,treasury,authority]=after.value.accounts.map((a,i)=>lamports(a)-(i===1&&before.value[i]===null?0n:lamports(before.value[i])));
  assert(-payer>=BigInt(fee.value)+BigInt(claim.amountLamports)&&treasury===BigInt(claim.amountLamports)&&authority===0n,'Standard creator debit, service credit or authority balance differs.');
  return {creatorDebitLamports:String(-payer),networkFeeLamports:String(fee.value),treasuryCreditLamports:String(treasury)};
 }
 function original(request,metadataStatementHash,costs,resolved,tickerLease){
  const wire=decodeCustodyWire(request.transactionBase64),walletSigners=[request.registration.creatorWallet,request.mint];
  const material={version:1,kind,...(promotion?{launchMode:'paid-promotion'}:{}),binding,request,metadataStatementHash,messageHash:wire.messageHash,walletSigners,...(costs?{economics:costs,resolved}:{}),...(tickerLease?{tickerLease}:{})};
  return {...material,preparationId:custodyHash(material)};
 }
 function contribution(row,walletTransactionBase64){
  const [creator,mint]=row.walletSigners;
  const signatures=checkContributions({creator,mint,authority:binding.authority,transactionBase64:row.request.transactionBase64},walletTransactionBase64,Boolean(row.request.registration.marketingAgency));
  // One immutable row stores the whole wire so the two signatures commit atomically.
  return {version:1,preparationId:row.preparationId,publicKey:creator,mint,walletTransactionBase64,...signatures};
 }
 function retained({row,partials}){
  assert(row?.kind===kind&&(promotion?row.launchMode==='paid-promotion':!Object.hasOwn(row,'launchMode'))&&same(row.binding,binding),'Actual retained matching launch mode wallet original required.');
  const {createdAt,...material}=row;
  assert(same(material,original(row.request,row.metadataStatementHash,row.economics,row.resolved,row.tickerLease))&&partials.length<=1,'Retained launch wallet original differs.');
  if(partials.length)assert(same(partials[0],contribution(row,partials[0].walletTransactionBase64)),'Retained launch wallet contributions differ.');
  return {row,partial:partials[0]};
 }
 function status(row,name){
  return {schemaVersion:1,kind,preparationId:row.preparationId,messageHash:row.messageHash,walletSigners:[...row.walletSigners],
   status:name,originalOnly:true,platformEconomicsApproved:false,financialAdmission:false};
 }
 async function requireTickerLease(request){
  const record=await store.readMetadata(request.mint),state=await store.read();check();
  const symbol=assertSymbolAvailable(state,record),lease=state.launchSymbolReservations?.[symbol],now=Date.now();
  assert(lease&&lease.mint===request.mint&&lease.creatorWallet===request.registration.creatorWallet&&!lease.registered&&!state.launches?.[request.mint]
   &&Number.isSafeInteger(lease.expiresAt)&&lease.expiresAt>now&&Number.isSafeInteger(lease.holdUntil)&&lease.holdUntil>now,'Exact current Standard ticker lease required.');
  return {symbol,lease};
 }
 const prepare=value=>run('prepare',async()=>{
  check();
  const {request,metadataStatementHash,resolved}=await verifier.reviewUnsigned(value);check();
  const tickerLease=request.registration.marketingAgency?await requireTickerLease(request):undefined;
  const proposed=original(request,metadataStatementHash,await economics(request),resolved,tickerLease);
  const alias=custodyHash({kind,binding,mint:request.mint});
  const committed=await repository.transact({preparationId:proposed.preparationId,aliasKeys:[alias]},transition('prepare',({row,databaseNow})=>{
   if(row){assert(row.preparationId===proposed.preparationId,'A different launch wallet original is already retained.');return {row};}
   return {row:{...proposed,createdAt:new Date(databaseNow).toISOString()}};
  }));
  const {row,partial}=retained(requireCustodyPreparationCommit(committed.receipt,repository));check();
  assert(same(row.request,request),'Saved launch wallet request differs.');
  if(partial)return {preparation:status(row,'wallet-archived')};
  const capture=Object.freeze({});captures.set(capture,row);
  await verifier.reviewUnsigned(row.request);check();
  return {capture,preparation:{...status(row,'prepared'),...(row.economics?{economics:row.economics}:{}),unsignedTransactionBase64:row.request.transactionBase64}};
 });
 const submitWallet=value=>run('archive',async()=>{
  const byId=Object.hasOwn(value,'preparationId');
  const input=exact(value,[byId?'preparationId':'capture','walletTransactionBase64',...(byId&&Object.hasOwn(value,'mint')?['mint']:[])]);
  const captured=byId?null:captures.get(input.capture);
  assert(byId||captured,'Actual private launch wallet capture required.');
  const preparationId=byId?input.preparationId:captured.preparationId;
  assert(typeof preparationId==='string'&&/^[a-f0-9]{64}$/.test(preparationId),'Exact launch wallet preparation ID required.');
  // Never reread eligibility before durably archiving a valid late wallet response.
  const result=await repository.transact({preparationId},transition('wallet-archive',snapshot=>{
   // After restart, reconstitute only the archive from the locked original.
   // No new prompt, quote, reservation, or admission is issued.
   const {row}=retained(snapshot);
   assert(row.preparationId===preparationId&&(!Object.hasOwn(input,'mint')||input.mint===row.request.mint)&&(!captured||same(captured,row)),'Captured launch wallet original changed.');
   return {row,partial:contribution(row,input.walletTransactionBase64)};
  }));
  const {row,partial}=retained(requireCustodyPreparationCommit(result.receipt,repository));
  assert(row.preparationId===preparationId&&partial?.walletTransactionBase64===input.walletTransactionBase64,'Exact launch wallet archive readback required.');
  try{check();await verifier.reviewUnsigned(row.request);check();return status(row,'wallet-archived');}
  catch{return status(row,'recovery-only');}
 });
 async function read(preparationId){
  check();assert(typeof preparationId==='string'&&/^[a-f0-9]{64}$/.test(preparationId),'Exact retained launch wallet ID required.');
  const result=await repository.read({preparationId});check();
  const saved=retained(requireCustodyPreparationCommit(result.receipt,repository));
  assert.equal(saved.row.preparationId,preparationId);return saved;
 }
 const recover=value=>run('recover',async()=>{
  const {row,partial}=await read(exact(value,['preparationId']).preparationId);
  return status(row,partial?'wallet-archived':'prepared');
 });
 // Inspection is scoped to the sealed metadata owner at the public boundary.
 // A cancelled mint permanently occupies the same alias as unsigned prepare.
 async function inspectStandard(value,cancel=false){
  check();
  const {mint}=exact(value,['mint']);assert.equal(String(new PublicKey(mint)),mint);
  const state=await store.read(),saved=state.devnetGenerationLaunchPreparations?.[mint];check();
  const prepared=await generation.inspectLaunchPreparation({mint,preparationId:saved?.id});check();
  assert(prepared.kind==='protected-v3-launch'&&prepared.creatorAuthorization.kind==='wallet-metadata-v1');
  const creator=prepared.creator,metadataPreparationId=prepared.id,alias=custodyHash({kind,binding,mint});
  const summary={mint,creator,metadataPreparationId,originalOnly:true,financialAdmission:false};
  const scope={preparationId:alias,aliasKeys:[alias]};
  const readAlias=async()=>{
   const result=await repository.read(scope);check();
   const snapshot=requireCustodyPreparationCommit(result.receipt,repository);
   assert(same(snapshot.aliases,snapshot.row?[{key:alias,preparationId:snapshot.row.preparationId}]:[]));
   return snapshot;
  };
  let snapshot=await readAlias();
  if(!snapshot.row&&cancel){
   const {connection}=requireDevnetGenerationAdmission(generation).context,prior=prepared.absence;
   assert(!state.launches?.[mint]&&prior.addresses.includes(mint)&&Number.isSafeInteger(prior.slot));
   const bank=await connection.getMultipleAccountsInfoAndContext(prior.addresses.map(k=>new PublicKey(k)),{commitment:'finalized',minContextSlot:prior.slot});check();
   assert(Number.isSafeInteger(bank.context?.slot)&&bank.context.slot>=prior.slot&&bank.value?.length===prior.addresses.length&&bank.value.every(info=>info===null),'Finalized unprepared mint absence required.');
   const symbol=symbolKey(prepared.creatorAuthorization.record.symbol),current=state.launchSymbolReservations?.[symbol];
   const lease=current?.mint===mint&&current.creatorWallet===creator&&!current.registered?current:null;
   const marker={version:1,kind:'standard-v3-cancelled-unprepared',binding,mint,creator,metadataPreparationId,symbol,lease,slot:bank.context.slot};
   const preparationId=custodyHash(marker);
   await generation.assertReleaseCurrent();check();
   const committed=await repository.transact({...scope,preparationId},transition('prepare',({row,partials})=>{
    assert(!partials.length&&(!row||row.kind===marker.kind),'A retained Standard launch cannot be cancelled.');
    return {row:row||{...marker,preparationId}};
   }));check();
   snapshot=requireCustodyPreparationCommit(committed.receipt,repository);
  }
  if(!snapshot.row){assert(!cancel&&!snapshot.partials.length);return {...summary,status:'unprepared'};}
  if(snapshot.row.kind==='standard-v3-cancelled-unprepared'){
   const {preparationId,...marker}=snapshot.row;
   assert(!snapshot.partials.length&&same(marker.binding,binding)&&marker.mint===mint&&marker.creator===creator
    &&marker.metadataPreparationId===metadataPreparationId&&custodyHash(marker)===preparationId);
   // Recover a crash between committing the tombstone and releasing the lease.
   await store.update(latest=>{
    const current=latest.launchSymbolReservations?.[marker.symbol];
    if(current&&(same(current,marker.lease)||current.metadataPreparationId===metadataPreparationId)&&current.mint===mint&&current.creatorWallet===creator&&!current.registered
     &&!latest.launches?.[mint])delete latest.launchSymbolReservations[marker.symbol];
   });
   check();return {...summary,status:'cancelled-unprepared'};
  }
  assert(!cancel,'Use original-only recovery for a retained Standard launch.');
  const {row}=retained(snapshot),{registration,lastValidBlockHeight,transactionBase64,serviceQuoteId}=row.request;
  assert(row.request.preparationId===metadataPreparationId&&registration.creatorWallet===creator&&registration.mint===mint&&registration.marketingAgency
   &&row.metadataStatementHash===prepared.metadataStatementHash&&decodeCustodyWire(transactionBase64).signatures.length===0);
  const current=await standard({mint,preparationId:row.preparationId});
  return {...summary,...current,registration,lastValidBlockHeight,transactionBase64,serviceQuoteId};
 }
 const expiryScope=walletPreparationId=>({preparationId:custodyHash({kind:'standard-v3-expired-unsigned',walletPreparationId})});
 async function expireUnsigned(row){
  const {connection}=requireDevnetGenerationAdmission(generation).context;
  const {mint,transactionBase64,lastValidBlockHeight}=row.request;
  const {recentBlockhash}=decodeCustodyWire(transactionBase64).transaction.message;
  const valid=await connection.isBlockhashValid(recentBlockhash,{commitment:'finalized',minContextSlot:g.baseline.slot});check();
  if(valid?.value!==false||!Number.isSafeInteger(valid.context?.slot)||valid.context.slot<=g.baseline.slot)return false;
  const finalized={commitment:'finalized',minContextSlot:valid.context.slot};
  const height=await connection.getBlockHeight(finalized);check();
  if(!Number.isSafeInteger(height)||height<=lastValidBlockHeight)return false;
  const account=await connection.getAccountInfoAndContext(new PublicKey(mint),finalized);check();
  if(account?.value!==null||!Number.isSafeInteger(account.context?.slot)||account.context.slot<valid.context.slot)return false;
  const scope=expiryScope(row.preparationId);
  // Serialize against wallet archival. Late signatures always remain
  // archivable, but an expired preparation cannot become a new send.
  const result=await repository.transact(scope,transition('standard-expiry',({row:prior})=>{
   if(prior){assert(prior.walletPreparationId===row.preparationId&&prior.messageHash===row.messageHash);return {row:prior};}
   return {row:{...scope,kind:'standard-v3-expired-unsigned',binding,mint,walletPreparationId:row.preparationId,
    messageHash:row.messageHash,recentBlockhash,height,slot:account.context.slot}};
  }));
  const marker=requireCustodyPreparationCommit(result.receipt,repository).row;check();
  assert(marker.walletPreparationId===row.preparationId&&marker.messageHash===row.messageHash&&same(marker.binding,binding));
  if(row.tickerLease){
   const {symbol,lease}=row.tickerLease;
   await store.update(state=>{
    const current=state.launchSymbolReservations?.[symbol];
    if(current&&(same(current,lease)||current.metadataPreparationId===row.request.preparationId)&&!current.registered&&current.mint===mint&&current.creatorWallet===row.walletSigners[0]
     &&!state.launches?.[mint])delete state.launchSymbolReservations[symbol];
   });check();
  }
  return true;
 }
 // Consume one immutable send record before the creator-paid transport. No
 // resident key, signature or authority debit is involved in this transaction.
 async function standard(value,send=false){
  const {mint,preparationId}=exact(value,['mint','preparationId']),{row,partial}=await read(preparationId);
  assert(row.request.registration.marketingAgency&&row.request.mint===mint,'Exact Standard wallet scope required.');
  const respond=status=>({mint,preparationId,messageHash:row.messageHash,signature:partial?.creatorSignature||null,status,originalOnly:true,financialAdmission:false});
  if(!partial){assert(!send,'Retained creator and mint signatures required.');return respond(await expireUnsigned(row)?'expired-unsigned':'prepared');}
  const marker={version:1,kind:promotion?'promotion-v3-launch-send':'standard-v3-launch-send',walletPreparationId:preparationId,binding,mint,messageHash:row.messageHash,wireHash:partial.wireHash,signature:partial.creatorSignature};
  marker.preparationId=custodyHash(marker);
  const matchesMarker=saved=>{
   const {maximumAuthorityDebitLamports,...original}=saved;
   if(promotion){const {consentId,...base}=original;return same(base,marker)&&(consentId===undefined||consentId===promotionLaunchConsentScope(preparationId).preparationId)&&/^[1-9]\d*$/.test(maximumAuthorityDebitLamports);}
   return same(original,marker)&&/^[1-9]\d*$/.test(maximumAuthorityDebitLamports);
  };
  const scope={preparationId:marker.preparationId};
  const saved=requireCustodyPreparationCommit((await repository.read(scope)).receipt,repository);check();
  const {connection}=requireDevnetGenerationAdmission(generation).context;
  const observed=async()=>{
   const [status]= (await connection.getSignatureStatuses([partial.creatorSignature],{searchTransactionHistory:true})).value;
   if(status?.confirmationStatus!=='finalized')return respond('uncertain');
   const tx=await connection.getTransaction(partial.creatorSignature,{commitment:'finalized',maxSupportedTransactionVersion:1});
   const wire=decodeCustodyWire(partial.walletTransactionBase64);
   assert(tx&&Number.isSafeInteger(tx.slot)&&tx.slot>g.baseline.slot&&status.slot===tx.slot&&tx.meta&&same(status.err,tx.meta.err)
    &&wire.message.equals(Buffer.from(tx.transaction.message.serialize()))&&same(tx.transaction.signatures,[partial.creatorSignature,partial.mintSignature]),'Finalized creator wire differs from the retained original.');
   check();
   if(promotion&&status.err===null){
    assert(same(row.resolved,{writable:tx.meta.loadedAddresses?.writable?.map(String),readonly:tx.meta.loadedAddresses?.readonly?.map(String)}),'Promotion native lookup resolution differs.');
    const keys=[...wire.transaction.message.staticAccountKeys.map(String),...row.resolved.writable,...row.resolved.readonly];
    verifyPromotionNativeEconomics(row,tx,keys,binding);
   }
   if(status.err!==null){
    // The creator paid the network fee. Never release a claim on expiry,
    // missing history, or a failure without the matching finalized wire.
    const {fee,preBalances,postBalances,preTokenBalances,postTokenBalances}=tx.meta;
    const keyCount=wire.transaction.message.staticAccountKeys.length+row.resolved.writable.length+row.resolved.readonly.length;
    assert(status.err&&String(fee)===row.economics.networkFeeLamports&&Number.isSafeInteger(fee)&&fee>0
     &&Array.isArray(preBalances)&&preBalances.length===keyCount&&preBalances.length===postBalances?.length
     &&preBalances.every((v,i)=>Number.isSafeInteger(v)&&Number.isSafeInteger(postBalances[i])&&v-postBalances[i]===(i===0?fee:0))
     &&Array.isArray(preTokenBalances)&&same(preTokenBalances,postTokenBalances),'Finalized Standard failure must be fee-only.');
    const failure={kind:promotion?'promotion-v3-launch-failed':'standard-v3-launch-failed',sendId:marker.preparationId,signature:marker.signature,wireHash:marker.wireHash,binding,slot:tx.slot};
    failure.preparationId=custodyHash({kind:failure.kind,sendId:failure.sendId});
    const committed=await repository.transact({preparationId:failure.preparationId},transition('prepare',()=>({row:failure})));
    assert(same(requireCustodyPreparationCommit(committed.receipt,repository).row,failure));check();
   }
   return respond(status.err===null?'finalized':'failed');
  };
  if(saved.row){assert(matchesMarker(saved.row),'Retained creator transport differs.');if(promotion&&send)consentBeforeSend(await retainedPromotionConsent(store,row,partial));return observed();}
  if(!send)return respond('wallet-archived');
  const approved=promotion?await retainedPromotionConsent(store,row,partial):null;
  if(promotion)assert(approved.consent&&!approved.marker,'Retained durable promotion consent required before first transport.');
  const deadline=promotion?approved.facts.reviewExpiresAt:0;
  const expired=requireCustodyPreparationCommit((await repository.read(expiryScope(preparationId))).receipt,repository);check();
  assert(!expired.row,'Expired unsigned Standard launch cannot be submitted.');
  const revalidate=async(heldId=null)=>{
   const capacity=promotion?await (await import('./custody-launch-promotion-intake.mjs')).requirePromotionLaunchTransport(value,custodyResident,heldId)
    :await requireStandardLaunchTransport(value,custodyResident,heldId);check();
   const reviewed=await verifier.reviewUnsigned(row.request);check();
   assert(same(reviewed.resolved,row.resolved),'Retained Standard lookup resolution changed.');
   const costs=await economics(row.request,partial.walletTransactionBase64);
   assert(same(costs,row.economics),'Standard creator debit or fee differs from approved economics.');
   assert(same(await requireTickerLease(row.request),row.tickerLease),'Retained Standard ticker lease changed.');
   return capacity;
  };
  const capacity=await revalidate();
  let consumed=false;
  const committed=await repository.transact(scope,transition('standard-send',({row:prior,databaseNow})=>{
   if(prior){assert(matchesMarker(prior)&&(!promotion||prior.consentId===approved.facts.consentId));return {row:prior};}
   assert(!promotion||databaseNow<deadline,'Expired promotion consent.');
   consumed=true;return {row:{...marker,maximumAuthorityDebitLamports:capacity.maximumAuthorityDebitLamports,...(promotion?{consentId:approved.facts.consentId}:{})},capacity};
  }));
  assert(matchesMarker(requireCustodyPreparationCommit(committed.receipt,repository).row));check();
  if(!consumed)return observed();
  await revalidate(marker.preparationId);
  let clock,start;
  if(promotion){
   start=performance.now();
   const c=await repository.transact({preparationId:approved.consent.preparationId},transition('prepare',s=>{
    assert(same(s.row,approved.consent)&&Number.isSafeInteger(s.databaseNow)&&s.databaseNow<deadline,'Expired promotion consent.');clock=s.databaseNow;return{row:s.row};
   }));
   assert(same(requireCustodyPreparationCommit(c.receipt,repository).row,approved.consent));check();
  }
  const wire=decodeCustodyWire(partial.walletTransactionBase64);
  if(promotion)assert(clock+Math.ceil(performance.now()-start)<deadline,'Expired promotion consent.');
  try{
   const signature=await connection.sendRawTransaction(wire.raw,{skipPreflight:false,maxRetries:0,preflightCommitment:'finalized'});
   return respond(signature===partial.creatorSignature?'submitted':'uncertain');
  }catch{return respond('uncertain');}
 }
 const finalizedRegistration=value=>run('registration',async()=>{
  const input=exact(value,promotion?['mint','preparationId']:['mint','preparationId','policySignature']),{mint,preparationId}=input;let policySignature=input.policySignature;
  assert((await standard({mint,preparationId})).status==='finalized','Finalized retained Standard wallet original required.');
  const {row,partial}=await read(preparationId),registration=structuredClone(row.request.registration);
  if(promotion){const saved=await retainedPromotionConsent(store,row,partial);consentBeforeSend(saved);policySignature=saved.consent.policySignature;}
  registration.signature=registration.pumpFeeRoute.transaction=partial.creatorSignature;
  registration.policyStatement=launchPolicyStatement(registration);registration.policySignature=policySignature;
  return {mint,preparationId:row.request.preparationId,signature:partial.creatorSignature,registration};
 });
 const verifyConsent=value=>run('consent',async()=>{
  const {mint,preparationId,policySignature}=exact(value,promotion?['mint','preparationId','policySignature']:['preparationId','policySignature']);
  assert(typeof policySignature==='string'&&policySignature.length<=88,'Bounded creator policy signature required.');
  const {row,partial}=await read(preparationId);
  if(promotion)assert(row.request.mint===mint,'Paid consent mint scope differs from the retained original.');
  assert(partial,'Retained creator and mint signatures required.');
  if(promotion){const saved=await retainedPromotionConsent(store,row,partial);check();if(saved.marker)consentBeforeSend(saved);if(saved.consent){assert(saved.consent.policySignature===policySignature,'Retained promotion consent signature differs.');return saved.facts;}}
  const request=structuredClone(row.request),registration=request.registration;
  request.transactionBase64=partial.walletTransactionBase64;
  registration.signature=registration.pumpFeeRoute.transaction=partial.creatorSignature;
  registration.policyStatement=launchPolicyStatement(registration);registration.policySignature=policySignature;
  const proof=await verifier.verify(request);check();
  const pins={custodyResident,mint:request.mint,preparationId:request.preparationId,messageHash:row.messageHash};
  const facts=promotion?requireCustodyPromotionLaunchCreatorPolicy(proof,pins):requireCustodyLaunchCreatorPolicy(proof,pins);if(!promotion)return facts;
  const proposed=promotionLaunchConsentMaterial({row,partial,facts,policySignature});
  const committed=await repository.transact({preparationId:proposed.preparationId},transition('prepare',({row:prior,databaseNow})=>{
   if(prior){verifyPromotionLaunchConsentRecord({row,partial,consent:prior});assert(prior.policySignature===policySignature);return{row:prior};}
   assert(Number.isSafeInteger(databaseNow)&&databaseNow<proposed.reviewExpiresAt,'Private promotion consent review expired before durable insert.');return{row:{...proposed,createdAt:new Date(databaseNow).toISOString()}};
  }));check();
  const receipt=verifyPromotionLaunchConsentRecord({row,partial,consent:requireCustodyPreparationCommit(committed.receipt,repository).row}),saved=await retainedPromotionConsent(store,row,partial);check();
  assert(saved.facts?.consentId===receipt.consentId,'Durable promotion consent readback differs.');if(saved.marker)consentBeforeSend(saved);return saved.facts;
 });
 return Object.freeze({prepare,submitWallet,recover,verifyConsent,finalizedRegistration,
  ...(promotion?{inspectPromotion:value=>run('inspect-promotion',()=>inspectStandard(value)),submitPromotion:value=>run('submit-promotion',()=>standard(value,true)),recoverPromotion:value=>run('recover-promotion',()=>standard(value))}:{}),
  inspectStandard:value=>run('inspect-standard',()=>inspectStandard(value)),cancelUnprepared:value=>run('cancel-unprepared',()=>inspectStandard(value,true)),
  submitStandard:value=>run('submit-standard',()=>standard(value,true)),recoverStandard:value=>run('recover-standard',()=>standard(value)),stop(){stopped=true;verifier.stop();},
  async drain(){while(active.size)await Promise.allSettled([...active]);await verifier.drain();}});
}
