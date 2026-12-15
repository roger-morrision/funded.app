import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('../server/custody-launch-promotion-source.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
test('paid source eligibility refuses copied app resident and bootstrap labels before optional dependency getters',async()=>{
 assert.equal(typeof api.verifyPromotionSourceEligibility,'function');let reads=0;
 for(const label of [null,'priceBootstrap','custodyBootstrap','residentBootstrap']){
  const context={};if(label)Object.defineProperty(context,label,{enumerable:true,get(){reads++;throw Error('COPIED BOOTSTRAP GETTER');}});
  await assert.rejects(api.verifyPromotionSourceEligibility({context,generation:{},mint:'caller',sourceHash:'a'.repeat(64)}),/actual|private|verified|context/i);
 }
 assert.equal(reads,0);
});
test('paid source eligibility refuses caller verifiers policy prices and source JSON before accessors',async()=>{
 assert.equal(typeof api.verifyPromotionSourceEligibility,'function');let reads=0;
 for(const name of ['verify','quote','price','policy','connection','source']){
  const input={context:{},generation:{},mint:'caller',sourceHash:'a'.repeat(64)};Object.defineProperty(input,name,{enumerable:true,get(){reads++;throw Error('INJECTED SOURCE');}});
  await assert.rejects(api.verifyPromotionSourceEligibility(input),/exact|fields|input/i);
 }assert.equal(reads,0);
});
test('serialized paid source labels cannot become the private owner-bound eligibility capability',()=>{
 assert.equal(typeof api.requirePromotionSourceEligibility,'function');let reads=0;
 const pins={};Object.defineProperty(pins,'context',{enumerable:true,get(){reads++;throw Error('CALLER CONTEXT');}});
 for(const value of [null,{},Object.freeze({promotionAgency:true,descriptor:{promotion:{verified:true}},financialAdmission:true})])assert.throws(()=>api.requirePromotionSourceEligibility(value,pins),/actual|private|eligibility/i);
 assert.equal(reads,0);
});

import {registerHooks} from 'node:module';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,MintLayout} from '@solana/spl-token';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {buildCustodyPromotionLaunchTransaction} from '../server/custody-launch-promotion-build.mjs';
import {canonicalLaunchPolicy,launchPolicyStatement} from '../launch-policy-auth.js';
import {devnetGenerationDigest as hash,devnetGenerationDigests} from '../server/devnet-generation-policy.mjs';
import {verifyPromotionBurnReceipt} from '../server/custody-launch-promotion-setup.mjs';
import {formatPromotionPolicyConsent} from '../server/custody-launch-promotion-consent-public.mjs';
import {promotionLaunchConsentScope,promotionLaunchSendMarker} from '../server/custody-launch-promotion-consent.mjs';
import {deriveMintRouterV3,directedGrossUnits} from '../mint-router-v3.js';
import {FEE_ROUTER_POLICY_HASH_HEX} from '../fee-router.js';
import {deriveAgencyPolicyV3,deriveAgencyConfigV3,agencyDiscriminator} from '../agency-mint-router-v3.js';
import {encodeAgencyRules} from '../agency-rules-v3.js';
import {richAssetsAddress} from '../rich-assets.js';

async function logicalSource(t,{price=false}={}){
 const f=custodyPromotionBuildFixture(t),g={generationId:f.pins.generationId,genesisHash:f.pins.genesisHash,deployment:{programId:f.pins.programId,programDataSha256:f.pins.programDataSha256,authority:f.pins.authority},baseline:{slot:900}},policy={version:3,generation:g,runtimeRelease:{fixture:'logical-source-only'}},d=devnetGenerationDigests(policy);
 f.pins.generationIdentityDigest=f.policy.generationIdentityDigest=d.generationIdentityDigest;
 const built=await buildCustodyPromotionLaunchTransaction(f.options),wire=built.transaction;wire.sign([f.payer,f.mint]);
 const signature=bs58.encode(wire.signatures[0]),record={...built.registration,signature,slot:1001,blockTime:Math.floor(Date.parse(f.options.promotionQuote.createdAt)/1000)+1,tokenProgram:String(TOKEN_2022_PROGRAM_ID),onchainVerified:true,pumpFeeRoute:{...built.registration.pumpFeeRoute,transaction:signature}};
 record.policyStatement=launchPolicyStatement(record);record.policySignature=bs58.encode(nacl.sign.detached(new TextEncoder().encode(record.policyStatement),f.payer.secretKey));
 const terms=canonicalLaunchPolicy(record),resolved=wire.message.resolveAddressTableLookups([f.state.table]),keys=[...wire.message.staticAccountKeys,...resolved.writable,...resolved.readonly].map(String),ataIndex=keys.indexOf(String(f.richAta)),amount=BigInt(f.options.nativeQuote.burnBaseUnits);
 const balance=n=>({accountIndex:ataIndex,mint:String(f.fundedMint),owner:String(f.payer.publicKey),programId:String(TOKEN_PROGRAM_ID),uiTokenAmount:{amount:String(n),decimals:6}});
 const tx={slot:record.slot,blockTime:record.blockTime,transaction:{message:wire.message,signatures:wire.signatures.map(s=>bs58.encode(s))},meta:{err:null,loadedAddresses:resolved,preTokenBalances:[balance(amount+1n)],postTokenBalances:[balance(1n)],innerInstructions:[]}};
 const binding={generationId:g.generationId,generationIdentityDigest:d.generationIdentityDigest,genesisHash:g.genesisHash,...g.deployment};
 const walletPreparationId='e'.repeat(64),consent={version:1,kind:'promotion-v3-launch-consent',binding,walletPreparationId,mint:record.mint,creator:record.creatorWallet,messageHash:hash(Buffer.from(wire.message.serialize())),wireHash:hash(Buffer.from(wire.serialize())),reviewHash:'f'.repeat(64),launchPolicyHash:hash(terms),policyStatement:record.policyStatement,policySignature:record.policySignature,signature,reviewExpiresAt:Date.parse(f.options.promotionQuote.expiresAt)-30000,reviewFacts:{},preparationId:promotionLaunchConsentScope(walletPreparationId).preparationId,createdAt:f.options.promotionQuote.createdAt};
 const policyConsent=formatPromotionPolicyConsent({consent,record,transaction:tx,binding});
 const receipt={...verifyPromotionBurnReceipt({transaction:tx,terms}),binding:{...binding,runtimeReleaseDigest:d.runtimeReleaseDigest},quote:f.options.promotionQuote,nativeQuote:f.options.nativeQuote,promotionPolicy:f.policy,serviceFees:f.pins.serviceFees,baseLaunchServicePolicySha256:f.pins.baseLaunchServicePolicySha256,policyConsent};
 record.creatorLaunchBurn={...record.creatorLaunchBurn,status:'verified',receipt};
 const native={signature,slot:record.slot,blockTime:record.blockTime,tokenProgram:record.tokenProgram},preparationId='12345678-1234-4123-8123-123456789abc';
 const source={version:1,key:{kind:'protected-v3-launch',mint:record.mint},binding:{version:1,generationId:g.generationId,generationIdentityDigest:d.generationIdentityDigest},native,creator:record.creatorWallet,preparationId,metadataStatementHash:'a'.repeat(64),launchPolicyHash:hash(terms),createdUnderRuntimeReleaseDigest:d.runtimeReleaseDigest,promotionReceiptHash:hash(receipt)};source.sourceHash=hash(source);
 const setup={version:1,setupId:'b'.repeat(64),preparationId,launchPolicyHash:source.launchPolicyHash,canonicalPolicy:terms,binding,native,createdUnderRuntimeReleaseDigest:d.runtimeReleaseDigest};
 const archive={row:{preparationId:walletPreparationId,binding,request:{mint:record.mint},messageHash:consent.messageHash},partial:{wireHash:consent.wireHash,creatorSignature:signature}},marker=promotionLaunchSendMarker(archive.row,archive.partial),send={...marker,maximumAuthorityDebitLamports:'2000000',consentId:consent.preparationId};
 const accounts=new Map(),account=(data,owner=new PublicKey(binding.programId))=>({owner,data,executable:false,lamports:2000000}),mintData=Buffer.alloc(MintLayout.span);
 MintLayout.encode({mintAuthorityOption:0,mintAuthority:PublicKey.default,supply:1000000000000000n,decimals:6,isInitialized:true,freezeAuthorityOption:0,freezeAuthority:PublicKey.default},mintData);
 accounts.set(record.mint,account(mintData,TOKEN_2022_PROGRAM_ID));accounts.set(String(f.fundedMint),f.accounts[0]);
 const router=deriveMintRouterV3(binding.programId,record.mint),routerBytes=Buffer.alloc(106);Buffer.from('FUNDMNT3').copy(routerBytes);routerBytes[8]=3;Buffer.from(FEE_ROUTER_POLICY_HASH_HEX,'hex').copy(routerBytes,9);new PublicKey(binding.authority).toBuffer().copy(routerBytes,41);new PublicKey(record.mint).toBuffer().copy(routerBytes,73);routerBytes[105]=router.bump;accounts.set(String(router.address),account(routerBytes));
 const pin=f.policy.promotionAgency,agency=deriveAgencyPolicyV3(binding.programId,record.mint),agencyBytes=Buffer.alloc(663);agencyDiscriminator('MintAgencyPolicyV3').copy(agencyBytes);new PublicKey(record.mint).toBuffer().copy(agencyBytes,8);f.payer.publicKey.toBuffer().copy(agencyBytes,40);new PublicKey(binding.authority).toBuffer().copy(agencyBytes,72);pin.protocolUnits.forEach((v,n)=>agencyBytes.writeUInt32LE(v,104+n*4));directedGrossUnits(terms).forEach((v,n)=>agencyBytes.writeUInt32LE(v,268+n*4));agencyBytes[304]=7;new PublicKey(pin.promotionRecipient).toBuffer().copy(agencyBytes,342);agencyBytes.writeBigUInt64LE(BigInt(pin.revision),374);agencyBytes[382]=agency.bump;encodeAgencyRules(pin.rules).copy(agencyBytes,623);accounts.set(String(agency.address),account(agencyBytes));
 const config=deriveAgencyConfigV3(binding.programId),configBytes=Buffer.alloc(117);agencyDiscriminator('AgencyConfigV3').copy(configBytes);pin.protocolUnits.forEach((v,n)=>configBytes.writeUInt32LE(v,8+n*4));new PublicKey(pin.promotionRecipient).toBuffer().copy(configBytes,36);configBytes.writeBigUInt64LE(BigInt(pin.revision),68);configBytes[76]=config.bump;encodeAgencyRules(pin.rules).copy(configBytes,77);accounts.set(String(config.address),account(configBytes));
 const assets=Buffer.alloc(177);Buffer.from('aac69639f52c60c5','hex').copy(assets);f.fundedMint.toBuffer().copy(assets,8);new PublicKey(f.pins.configuredPool).toBuffer().copy(assets,40);TOKEN_PROGRAM_ID.toBuffer().copy(assets,72);assets.writeBigUInt64LE(BigInt(f.pins.richAssetsRevision),104);new PublicKey(binding.authority).toBuffer().copy(assets,113);accounts.set(String(richAssetsAddress(binding.programId)),account(Buffer.from(assets)));accounts.set(String(richAssetsAddress(binding.programId,f.pins.richAssetsRevision)),account(Buffer.from(assets)));
 const state={price,baseHelperCalls:0,privateGetters:0,privateReads:0,policyReads:0,nativeReads:0,inspectCalls:0,valid:true,accounts,record,source,setup,consent,send,archive,captured:structuredClone(f.policy),base:{serviceFees:f.pins.serviceFees,servicePolicySha256:f.pins.baseLaunchServicePolicySha256},d};
 state.baseFile={version:1,kind:'standard-v3-launch-setup',generationId:g.generationId,generationIdentityDigest:d.generationIdentityDigest,...g.deployment,recipient:f.options.quote.recipient,serviceFees:structuredClone(f.pins.serviceFees)};
 state.projection={launches:{[record.mint]:record},devnetGenerationSources:{['protected-v3-launch:'+record.mint]:source}};
 const store={read:async()=>structuredClone(state.projection)},rewardStore={},bootstrap={},identity={},setupRepository={},preparationRepository={},connection={getTransaction:async()=>tx,getSignatureStatuses:async()=>({context:{slot:1003},value:[{confirmationStatus:'finalized',err:null,slot:tx.slot}]}),getMultipleAccountsInfoAndContext:async names=>{state.nativeReads++;return{context:{slot:1003},value:names.map(n=>accounts.get(String(n))||null)};}};
 const env={SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED:'true',FUNDED_LAUNCH_PROMOTION_POLICY_FILE:'/run/public/promotion.json',FUNDED_LAUNCH_PROMOTION_POLICY_SHA256:f.pins.promotionPolicySha256,FUNDED_LAUNCH_SERVICE_POLICY_FILE:'/run/public/service.json',FUNDED_LAUNCH_SERVICE_POLICY_SHA256:f.pins.baseLaunchServicePolicySha256};
 const context={store,rewardStore,policy,connection,env,...(price?{priceBootstrap:bootstrap}:{custodyBootstrap:bootstrap})},generation={assertStoreBindings(){},assertReleaseCurrent:async()=>true,inspectSource:async()=>{state.inspectCalls++;return state.source;},publicDescriptor:()=>d};
 Object.assign(state,{context,generation,store,rewardStore,bootstrap,identity,setupRepository,preparationRepository,tx,bootstrapComponent:'custody'});
 const stateURL='data:text/javascript,'+encodeURIComponent('export const state={};');
 // Privileged scoped-loader logical owners/receipts and current-program check
 // only. Actual SDK crypto, SPL/agency/router codecs run unmodified. This is not
 // actual registry/SQL provenance or real finalized native acceptance.
 const controlURL=stateURL+'#'+crypto.randomUUID();const control2=await import(controlURL);Object.assign(control2.state,state);const s=control2.state;
 const shim=code=>'data:text/javascript,'+encodeURIComponent(`import assert from 'node:assert/strict';import {state as s} from ${JSON.stringify(controlURL)};${code}`),moduleURL=new URL('../server/custody-launch-promotion-source.mjs?logical='+crypto.randomUUID(),import.meta.url).href;
 const exactURL=new URL('../server/custody-launch-service-quote.mjs',import.meta.url).href;
 const refs="return{policy:s.context.policy,env:s.context.env,connection:s.context.connection,rewardStore:s.context.rewardStore,component:s.bootstrapComponent};";
 const replacements=new Map([
  ['./devnet-generation-registry.mjs',shim("export function requireDevnetGenerationRegistryContext(value){assert(s.valid&&value===s.context,'Actual private logical context required');return value;}")],
  ['./devnet-generation-admission.mjs',shim("export function requireDevnetGenerationAdmission(value){assert(value===s.generation);return{context:s.context,store:s.store,policy:s.context.policy,rewardStore:s.rewardStore};}export function requireDevnetGenerationSourceIdentity(value){assert(value===s.source);return{generation:s.generation,source:value.key,sourceHash:value.sourceHash,generationIdentityDigest:s.d.generationIdentityDigest,nativeSignature:value.native.signature,nativeSlot:value.native.slot};}export async function verifyDevnetGenerationNativeContext(){return{slot:1002};}")],
  ['./devnet-generation-custody.mjs',shim("export function requireDevnetGenerationCustodyBootstrap(value){assert(!s.price&&value===s.bootstrap);"+refs+"}export function assertDevnetGenerationCustodyBootstrapCurrent(value){assert(!s.price&&value===s.bootstrap);}")],
  ['./devnet-generation-price.mjs',shim("export function requireDevnetGenerationPriceBootstrap(value){assert(s.price&&value===s.bootstrap);"+refs+"}export function assertDevnetGenerationPriceBootstrapCurrent(value){assert(s.price&&value===s.bootstrap);}")],
  ['./postgres-store.mjs',shim("export function requirePostgresStoreIdentity(value){assert(value===s.store);return s.identity;}export function requirePostgresStoreIsolation(){return{component:'custody',policy:s.context.policy};}export function requireOwnedLaunchSetupRepository(){s.privateGetters++;assert(!s.price,'PRICE private getter forbidden');return s.setupRepository;}export function requireOwnedCustodyPreparationRepository(){s.privateGetters++;assert(!s.price,'PRICE private getter forbidden');return s.preparationRepository;}")],
  ['./postgres/launch-setup.mjs',shim("export function requireLaunchSetupCommit(receipt,repo){assert(repo===s.setupRepository&&receipt===s.setup);return structuredClone(s.setup);}")],
  ['./postgres/custody-preparations.mjs',shim("export function requireCustodyPreparationCommit(receipt,repo){assert(repo===s.preparationRepository&&(receipt===s.consent||receipt===s.send));return{row:structuredClone(receipt),aliases:[],partials:[]};}")],
  ['./custody-launch-wallet.mjs',shim("export async function requirePromotionLaunchArchive(){assert(!s.price);return structuredClone(s.archive);}")],
  ['./custody-launch-service-quote.mjs',shim(`export {launchServiceExact} from ${JSON.stringify(exactURL)};export function readCustodyPolicyFile(path){s.policyReads++;return structuredClone(path.endsWith('/promotion.json')?s.captured:s.baseFile);}export function readCustodyLaunchServicePolicy(){assert(!s.price,'PRIMARY base helper forbidden for PRICE');s.baseHelperCalls++;return structuredClone(s.base);}`)],
 ]);
 setupRepository.read=async()=>{s.privateReads++;assert(!s.price);return{receipt:s.setup};};preparationRepository.read=async scope=>{s.privateReads++;assert(!s.price);return{receipt:scope.preparationId===s.consent.preparationId?s.consent:s.send};};
 // Keep mutable fake state references coherent for fault injection.
 store.read=async()=>structuredClone(s.projection);generation.inspectSource=async()=>{s.inspectCalls++;return s.source;};connection.getMultipleAccountsInfoAndContext=async names=>{s.nativeReads++;return{context:{slot:1003},value:names.map(n=>accounts.get(String(n))||null)};};
 const hook=registerHooks({resolve(specifier,parent,next){const url=parent.parentURL===moduleURL&&replacements.get(specifier);return url?{url,shortCircuit:true}:next(specifier,parent);}});let isolated;try{isolated=await import(moduleURL);}finally{hook.deregister();}
 return{...f,module:isolated,state:s,context,generation,record,source,tx,accounts,policy,pins:{context,generation,mint:record.mint,sourceHash:source.sourceHash},rebind(){const {sourceHash:old,...material}=s.source;s.source.sourceHash=hash(material);s.projection.devnetGenerationSources['protected-v3-launch:'+record.mint]=s.source;this.pins.sourceHash=s.source.sourceHash;}};
}

test('logical paid source verifies actual packet burn consent and native codecs with a distinct primary capability',async t=>{
 const f=await logicalSource(t),cap=await f.module.verifyPromotionSourceEligibility(f.pins),facts=f.module.requirePromotionSourceEligibility(cap,f.pins);
 assert(facts.descriptor.promotion);assert(facts.terms.promotionAgency);assert.equal(facts.descriptor.standard,undefined);assert.equal(facts.terms.standardAgency,undefined);assert.equal(facts.financialAdmission,false);assert(f.state.privateReads>=3);
 facts.descriptor.promotion.agencyRevision='changed';assert.notEqual(f.module.requirePromotionSourceEligibility(cap,f.pins).descriptor.promotion.agencyRevision,'changed');
 assert.throws(()=>f.module.requirePromotionSourceEligibility({},f.pins));assert.throws(()=>f.module.requirePromotionSourceEligibility(cap,{...f.pins,sourceHash:'1'.repeat(64)}));
});
test('logical PRICE paid source uses only sealed public consent and native proof with zero private repository calls',async t=>{
 const f=await logicalSource(t,{price:true}),cap=await f.module.verifyPromotionSourceEligibility(f.pins);assert(f.module.requirePromotionSourceEligibility(cap,f.pins).descriptor.promotion);assert.equal(f.state.privateGetters,0);assert.equal(f.state.privateReads,0);assert.equal(f.state.baseHelperCalls,0);
});
test('logical paid source default-off refuses before optional policy getters native or source work',async t=>{
 for(const price of [false,true])for(const absent of [false,true]){const f=await logicalSource(t,{price});if(absent)delete f.context.env.FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED;else f.context.env.FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED='false';let reads=0;Object.defineProperty(f.context.env,'FUNDED_LAUNCH_PROMOTION_POLICY_FILE',{enumerable:true,get(){reads++;throw Error('OPTIONAL GETTER');}});
 await assert.rejects(f.module.verifyPromotionSourceEligibility(f.pins),/disabled/);assert.equal(reads,0);assert.equal(f.state.policyReads,0);assert.equal(f.state.nativeReads,0);assert.equal(f.state.inspectCalls,0);assert.equal(f.state.privateGetters,0);assert.equal(f.state.privateReads,0);}
});
test('logical paid source refuses missing unwired consent altered sealed receipt and immutable native agency changes',async t=>{
 for(const fault of ['missing-consent','receipt','mask','router','revision']){const f=await logicalSource(t,{price:true});
 if(fault==='missing-consent'){delete f.record.creatorLaunchBurn.receipt.policyConsent;f.source.promotionReceiptHash=hash(f.record.creatorLaunchBurn.receipt);f.rebind();}
 if(fault==='receipt')f.record.creatorLaunchBurn.receipt.quote.amountTokens++;
 if(fault==='mask')f.accounts.get(String(deriveAgencyPolicyV3(f.policy.generation.deployment.programId,f.record.mint).address)).data[304]=6;
 if(fault==='router')f.accounts.get(String(deriveMintRouterV3(f.policy.generation.deployment.programId,f.record.mint).address)).data[8]=2;
 if(fault==='revision')f.accounts.get(String(richAssetsAddress(f.policy.generation.deployment.programId))).data.writeBigUInt64LE(10n,104);
 await assert.rejects(f.module.verifyPromotionSourceEligibility(f.pins));assert.equal(f.state.privateGetters,0);}
});
test('logical paid source refuses mixed/app PRICE bootstrap and current policy incompatibility without replacing old obligations',async t=>{
 for(const fault of ['app','mixed','policy']){const f=await logicalSource(t,{price:true}),saved=structuredClone(f.record);
 if(fault==='app')f.state.bootstrapComponent='app';if(fault==='mixed')f.context.custodyBootstrap=f.context.priceBootstrap;if(fault==='policy')f.state.captured.allowedTiers=['premier'];
 await assert.rejects(f.module.verifyPromotionSourceEligibility(f.pins));assert.deepEqual(f.record,saved);assert.equal(f.state.privateReads,0);}
});
test('logical paid source preserves historical captured economics after quote expiry and revokes copied owner use',async t=>{
 const f=await logicalSource(t,{price:true}),price=f.record.creatorLaunchBurn.receipt.quote.tokenPriceUsd;
 t.mock.method(Date,'now',()=>Date.parse(f.record.creatorLaunchBurn.receipt.quote.expiresAt)+86400000);
 const cap=await f.module.verifyPromotionSourceEligibility(f.pins);assert(f.module.requirePromotionSourceEligibility(cap,f.pins).descriptor.promotion);
 assert.equal(f.record.creatorLaunchBurn.receipt.quote.tokenPriceUsd,price);assert.equal(f.state.privateReads,0);assert.equal(f.state.baseHelperCalls,0);
 f.state.valid=false;assert.throws(()=>f.module.requirePromotionSourceEligibility(cap,f.pins),/actual|private|context/i);
});
test('logical paid source independently refuses substituted public consent native publication and legacy private send',async t=>{
 for(const fault of ['consent','native-publication','legacy-send']){
  const f=await logicalSource(t,{price:fault!=='legacy-send'});
  if(fault==='consent'){f.record.creatorLaunchBurn.receipt.policyConsent={...f.record.creatorLaunchBurn.receipt.policyConsent,policySignature:f.record.signature};f.source.promotionReceiptHash=hash(f.record.creatorLaunchBurn.receipt);f.rebind();}
  if(fault==='native-publication')f.record.slot++;
  if(fault==='legacy-send')delete f.state.send.consentId;
  await assert.rejects(f.module.verifyPromotionSourceEligibility(f.pins));
 }
});
test('logical PRICE source rejects changed base byte pin or fee offer without repricing retained publication',async t=>{
 for(const fault of ['sha','fees']){
  const f=await logicalSource(t,{price:true}),original=structuredClone(f.record);
  if(fault==='sha')f.context.env.FUNDED_LAUNCH_SERVICE_POLICY_SHA256='1'.repeat(64);else f.state.baseFile.serviceFees.policy.launchLamports='1';
  await assert.rejects(f.module.verifyPromotionSourceEligibility(f.pins));assert.deepEqual(f.record,original);assert.equal(f.state.privateReads,0);assert.equal(f.state.privateGetters,0);assert.equal(f.state.baseHelperCalls,0);
 }
});
