// Fixed optional primary intake. Public data never chooses a signer, policy
// loader, price reader or transport. Standard uses its separate entry.
import assert from 'node:assert/strict';
import {finalizedMessageFee} from './finalized-message-fee.mjs';
import {lstatSync,realpathSync} from 'node:fs';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,AddressLookupTableAccount,AddressLookupTableProgram} from '@solana/web3.js';
import {GLOBAL_PDA,PUMP_SDK,PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {MARKETING_AGENCY_POLICY} from '../config/marketing-agency.js';
import {agencyProtocolSplit,deriveAgencyConfigV3,decodeAgencyConfigV3} from '../agency-mint-router-v3.js';
import {devnetLaunchMetadataUri} from '../devnet-metadata.js';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission,verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
import {readCustodyPolicyFile,readCustodyLaunchServicePolicy,createLaunchServiceQuoteProducer,launchServiceExact as exact} from './custody-launch-service-quote.mjs';
import {promotionLaunchPolicyReferences,validateCustodyLaunchPromotionPolicy} from './custody-launch-promotion-policy.mjs';
import {createCustodyLaunchPromotionQuoteProducer} from './custody-launch-promotion-quote.mjs';
import {buildCustodyPromotionLaunchTransaction} from './custody-launch-promotion-build.mjs';
import {createCustodyPromotionLaunchWallet,standardMetadataLease} from './custody-launch-wallet.mjs';
import {createLaunchSetupProducer} from './devnet-generation-launch-setup.mjs';
import {bindCustodyResidentRole,requireCustodyResidentRole} from './custody-resident-role.mjs';
import {buildCustodyRewardTransaction} from './custody-native-reward-builders.mjs';
import {observeCustodyAuthorityBalance} from './custody-native-costs.mjs';
import * as journal from './custody-reservation-journal.mjs';
import {loadBuybackAssets} from './buyback-assets.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const transports=new WeakMap(),budgets=new WeakMap();
function selection(env){
 const d=Object.getOwnPropertyDescriptors(env),data={};
 for(const name of ['SOLANA_CLUSTER','VITE_SOLANA_CLUSTER','FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED','FUNDED_LAUNCH_PROMOTION_POLICY_FILE','FUNDED_LAUNCH_PROMOTION_POLICY_SHA256'])if(d[name]){
  assert(d[name].enumerable&&Object.hasOwn(d[name],'value'),'Exact private promotion environment required.');data[name]=d[name].value;
 }return promotionLaunchPolicyReferences(data);
}
function dataCopy(value){
 let nodes=0;const ancestors=new Set();const copy=(v,depth=0)=>{
  assert(++nodes<=2048&&depth<12,'Bounded promotion intake data required.');
  if(v===null||typeof v==='boolean')return v;if(typeof v==='number'){assert(Number.isFinite(v));return v;}if(typeof v==='string'){assert(v.length<32768);return v;}
  const array=Array.isArray(v);assert(v&&typeof v==='object'&&Object.getPrototypeOf(v)===(array?Array.prototype:Object.prototype)&&!ancestors.has(v),'Plain promotion intake data required.');
  ancestors.add(v);const d=Object.getOwnPropertyDescriptors(v),keys=Reflect.ownKeys(d);assert(keys.length<=200);
  const item=k=>{assert(d[k]?.enumerable&&Object.hasOwn(d[k],'value'),'Promotion intake accessors refused.');return copy(d[k].value,depth+1);};
  const out=array?(assert(keys.length===d.length.value+1),Array.from({length:d.length.value},(_,n)=>item(n))):Object.fromEntries(keys.map(k=>{assert(typeof k==='string');return[k,item(k)];}));
  ancestors.delete(v);return out;
 };return copy(value);
}
export async function requirePromotionLaunchTransport(value,resident,heldId=null){
 const saved=transports.get(value);assert(saved&&saved.resident===resident,'Actual private promotion intake required before creator transport.');
 const config=await saved.config(heldId),capacity=budgets.get(config);assert(capacity,'Actual private promotion capacity required.');return capacity;
}
export function createCustodyPromotionLaunchIntake(options){
 const {custodyResident}=exact(options,['custodyResident']),actual=requireDevnetGenerationCustodyResident(custodyResident);
 const {generation,policy,store,rewardStore}=actual,{context}=requireDevnetGenerationAdmission(generation),{env,connection}=context,selected=selection(env);
 assert(selected.enabled,'Optional private paid promotion intake is disabled.');
 const base=readCustodyLaunchServicePolicy(context),promotion=readCustodyPolicyFile(selected.policyFile,selected.policySha256),g=policy.generation;
 const wallet=createCustodyPromotionLaunchWallet({custodyResident}),service=createLaunchServiceQuoteProducer({custodyResident}),quotes=createCustodyLaunchPromotionQuoteProducer({custodyResident}),setup=createLaunchSetupProducer({custodyResident});
 const active=new Set();let stopped=false;
 const check=()=>{
  assert(!stopped,'Promotion intake stopped.');assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);generation.assertStoreBindings({store,rewardStore});
  assert(same(selection(env),selected)&&same(readCustodyLaunchServicePolicy(context),base)&&same(readCustodyPolicyFile(selected.policyFile,selected.policySha256),promotion),'Private promotion selection or policy changed.');
 };
 const after=async promise=>{const result=await promise;check();return result;};
 const current=async()=>{check();await after(custodyResident.assertCurrent());};
 async function configuration(heldId=null){
  await current();for(const flag of ['FUNDED_V3_LAUNCH_ENABLED','FUNDED_V3_COLLECTION_ENABLED','FUNDED_V3_SETTLEMENT_ENABLED','FUNDED_V3_AGENCY_ENABLED'])assert.equal(env[flag],'true');
  assert(env.FUNDED_V3_X_CLAIMS_ENABLED!=='true'&&env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID===g.deployment.programId&&env.FUNDED_V3_PROGRAM_DATA_SHA256===g.deployment.programDataSha256,'Exact optional promotion deployment required.');
  const {programId,authority,programDataSha256}=g.deployment,role=await after(bindCustodyResidentRole({resident:custodyResident,signerPublicKey:authority}));
  const reference=requireCustodyResidentRole(role,{resident:custodyResident,role:'authority',publicKey:authority}),file=lstatSync(reference.keyFile);
  assert(file.isFile()&&file.uid===0&&(file.mode&0o077)===0&&file.size>=64&&file.size<=4096&&realpathSync(reference.keyFile)===reference.keyFile,'Private setup authority reference unavailable.');
  const assets=await after(loadBuybackAssets(connection,'devnet',programId));assert.equal(String(assets.tokenProgram),String(TOKEN_PROGRAM_ID));
  const native=await after(verifyDevnetGenerationNativeContext({policy,connection})),table=new PublicKey(env.FUNDED_LAUNCH_RESERVE_LOOKUP_TABLE);
  const read=await after(connection.getMultipleAccountsInfoAndContext([deriveAgencyConfigV3(programId).address,table,GLOBAL_PDA],{commitment:'finalized',minContextSlot:native.slot}));
  assert(Number.isSafeInteger(read?.context?.slot)&&read.context.slot>=native.slot&&read.value?.length===3,'Contextual promotion configuration required.');
  const agency=decodeAgencyConfigV3(read.value[0],programId),pins={genesisHash:g.genesisHash,generationId:g.generationId,generationIdentityDigest:generation.publicDescriptor().generationIdentityDigest,
   programId,programDataSha256,authority,baseLaunchServicePolicySha256:base.servicePolicySha256,fundedMint:String(assets.mint),configuredPool:String(assets.pool),richAssetsRevision:assets.revision,
   promotionPolicySha256:selected.policySha256,serviceFees:base.serviceFees,agency:{revision:agency.revision,promotionRecipient:agency.promotionRecipient,protocolUnits:agency.protocolUnits,
    rules:{marketCapUsd:agency.rules.marketCapUsd,communityWindowSeconds:agency.rules.communityWindowSeconds,promotionIntervalSeconds:agency.rules.promotionIntervalSeconds}}};
  validateCustodyLaunchPromotionPolicy(promotion,pins);
  const lookup=read.value[1];assert(lookup?.owner?.equals(AddressLookupTableProgram.programId)&&lookup.executable===false);
  const lut=new AddressLookupTableAccount({key:table,state:AddressLookupTableAccount.deserialize(lookup.data)});assert(lut.isActive()&&lut.state.lastExtendedSlot<read.context.slot&&lut.state.addresses.length>0,'Actual mature promotion lookup required.');
  const global=read.value[2];assert(global?.owner?.equals(PUMP_PROGRAM_ID)&&global.executable===false);const pump=PUMP_SDK.decodeGlobal(global);assert(pump.createV2Enabled&&String(pump.tokenTotalSupply)==='1000000000000000');
  const lifetime=await after(connection.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:read.context.slot}));assert(lifetime?.context?.slot>=read.context.slot);
  const sample=buildCustodyRewardTransaction({kind:'reward-vault-v1',authority,input:{cluster:'devnet',programId,programDataSha256,mint:String(table),...lifetime.value}});
  const fee=await after(finalizedMessageFee(connection,sample.compileMessage(),lifetime.context.slot)),rent=await after(connection.getMinimumBalanceForRentExemption(73,'finalized'));
  assert(Number.isSafeInteger(fee?.context?.slot)&&fee.context.slot>=lifetime.context.slot&&Number.isSafeInteger(fee.value)&&fee.value>0&&Number.isSafeInteger(rent)&&rent>0);
  const balance=await after(observeCustodyAuthorityBalance({store,generation,authority,minContextSlot:fee.context.slot}));
  assert(typeof journal.inspectPromotionVaultBudget==='function','Actual promotion capacity accounting is unavailable.');
  const capacity=await after(journal.inspectPromotionVaultBudget({store,generation,balance,maximumDebitLamports:fee.value+rent,heldId}));await current();
  const result={ready:true,cluster:'devnet',paidPromotionLaunch:true,programId,initialAuthority:authority,programDataSha256,generationAdmission:generation.publicDescriptor(),
   beneficiaryRoutingOnChainEnforced:true,atomicLaunchV1:{enabled:false},protocolSplit:agencyProtocolSplit(promotion.promotionAgency.protocolUnits),
   agency:{version:MARKETING_AGENCY_POLICY.version,configRevision:promotion.promotionAgency.revision,selectedAgents:[...promotion.promotionAgency.selectedAgents]},
   reserve:{authority,programId,lookupTable:String(table)},serviceFees:{...structuredClone(base.serviceFees),hash:base.policyHash,recipient:base.recipient},
   promotionPolicy:structuredClone(promotion),promotionPins:structuredClone(pins),financialAdmission:false,reasons:[]};
  budgets.set(result,capacity);return result;
 }
 async function metadataOwner(mint){
  const state=await after(store.read()),saved=state.devnetGenerationLaunchPreparations?.[mint];assert(saved?.kind==='protected-v3-launch'&&saved.creatorAuthorization.kind==='wallet-metadata-v1','Actual signed promotion metadata required.');
  const prepared=await after(generation.inspectLaunchPreparation({mint,preparationId:saved.id}));assert(prepared.creator===saved.creator&&prepared.id===saved.id);return prepared;
 }
 async function unprepared(mint){const original=await after(wallet.inspectPromotion({mint}));if(original.status!=='unprepared')throw Object.assign(Error('A promotion or Standard original is already retained; recover that original.'),{status:409,code:'PROMOTION_ORIGINAL_RETAINED'});}
 async function dispatch(action,raw){
  check();
  if(action==='config'){exact(raw,[]);return configuration();}
  if(action==='archive')return wallet.submitWallet(exact(raw,['mint','preparationId','walletTransactionBase64']));
  if(action==='recover')return wallet.recoverPromotion(raw);
  if(action==='inspect')return wallet.inspectPromotion(raw);
  if(action==='cancel-unprepared')return wallet.cancelUnprepared(raw);
  if(action==='setup'){const registered=await after(wallet.finalizedRegistration(raw)),saved=await after(setup.recordNativeCreation(registered));return{mint:saved.mint,stage:saved.stage,setupId:saved.setupId};}
  if(action==='metadata-lease')return standardMetadataLease({generation,...exact(raw,['mint','preparationId']),reserve:true});
  const input=dataCopy(raw);
  if(action==='consent'){
   const {mint,preparationId,policySignature}=exact(input,['mint','preparationId','policySignature']);
   const saved=await after(wallet.verifyConsent({mint,preparationId,policySignature}));assert(saved.mint===mint,'Saved promotion consent mint differs.');
   return{mint,preparationId,messageHash:saved.messageHash,consentId:saved.consentId,originalOnly:true,financialAdmission:false};
  }
  if(action==='metadata'){
   await configuration();const request=exact(input,['mint','creator','kind','metadataStatementHash','mintIntentSignature','creatorAuthorization']);assert(request.kind==='protected-v3-launch'&&!request.creatorAuthorization.authorization);
   const prepared=await after(generation.prepareLaunch(request)),lease=await after(standardMetadataLease({generation,mint:prepared.mint,preparationId:prepared.preparationId}));return{...prepared,retired:lease.retired};
  }
  if(action==='quote'){
   const {mint,tier}=exact(input,['mint','tier']);assert(promotion.allowedTiers.includes(tier));await configuration();const prepared=await metadataOwner(mint);await unprepared(mint);
   const promotionRow=await after(quotes.issue({mint,payer:prepared.creator,tier})),serviceRow=await after(service.issue({mint,payer:prepared.creator}));
   return {serviceQuote:Object.fromEntries(['id','mint','payer','cluster','genesisHash','amountLamports','recipient','policyHash','createdAt','expiresAt'].map(k=>[k,serviceRow[k]])),
    promotionQuote:structuredClone(promotionRow.quote),nativeQuote:structuredClone(promotionRow.nativeQuote),financialAdmission:false};
  }
  if(action==='construct'){
   const request=exact(input,['mint','serviceQuoteId','promotionQuoteId','input','reviewedCost']),config=await configuration(),prepared=await metadataOwner(request.mint);await unprepared(request.mint);
   const metadata=await after(store.readMetadata(request.mint));assert(metadata&&request.input.name===metadata.name&&request.input.symbol===metadata.symbol,'Signed promotion name/symbol differs.');
   const promotionRow=await after(quotes.inspect({mint:request.mint,payer:prepared.creator,tier:request.input.promotionTier,quoteId:request.promotionQuoteId})),serviceQuote=await after(service.inspect({quoteId:request.serviceQuoteId}));
   const built=await after(buildCustodyPromotionLaunchTransaction({connection,session:{address:prepared.creator},mint:{publicKey:new PublicKey(request.mint)},input:request.input,config,
    metadata:{uri:devnetLaunchMetadataUri(request.mint,'https://funded.vip')},quote:serviceQuote,promotionQuote:promotionRow.quote,policy:promotion,pins:config.promotionPins,nativeQuote:promotionRow.nativeQuote,reviewedCost:request.reviewedCost}));
   const walletRequest={mint:request.mint,preparationId:prepared.id,serviceQuoteId:request.serviceQuoteId,promotionQuoteId:request.promotionQuoteId,
    transactionBase64:Buffer.from(built.transaction.serialize()).toString('base64'),registration:built.registration,lastValidBlockHeight:built.lastValidBlockHeight};
   const archived=await after(wallet.prepare(walletRequest));return{...archived.preparation,registration:built.registration,lastValidBlockHeight:built.lastValidBlockHeight,serviceQuoteId:request.serviceQuoteId,promotionQuoteId:request.promotionQuoteId};
  }
  if(action==='prepare'){await configuration();return(await after(wallet.prepare(input))).preparation;}
  if(action==='submit'){transports.set(input,{resident:custodyResident,config:configuration});try{return await wallet.submitPromotion(input);}finally{transports.delete(input);}}
  throw Error('Unsupported private promotion launch operation.');
 }
 return Object.freeze({request(action,input){const operation=trackProcessOperation('promotion-launch-intake',()=>dispatch(action,input));active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;},
  // These private producer references cannot receive new work after stopped.
  // Their repositories belong to the store; stopping this optional lane must
  // not disable a Standard setup or quote producer sharing that store.
  stop(){stopped=true;wallet.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await Promise.all([wallet.drain(),service.drain(),quotes.drain(),setup.drain()]);}});
}
