import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {buildCustodyPromotionLaunchTransaction} from '../server/custody-launch-promotion-build.mjs';
const api=await import('../server/custody-launch-promotion-creator.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});

test('private promotion creator refuses copied owners and caller loaders before inspecting injected dependencies',()=>{
 assert.equal(typeof api.createCustodyPromotionLaunchCreatorPolicy,'function');
 for(const custodyResident of [null,{},Object.freeze({financialAdmission:true})])assert.throws(()=>api.createCustodyPromotionLaunchCreatorPolicy({custodyResident}),/actual|custody|resident/i);
 let reads=0;const options={custodyResident:{}};Object.defineProperty(options,'loadQuote',{enumerable:true,get(){reads++;throw Error('CALLER LOADER');}});
 assert.throws(()=>api.createCustodyPromotionLaunchCreatorPolicy(options),/exact|field|data/i);assert.equal(reads,0);
});

test('private promotion creator refuses constructor accessors inherited fields and alternate authority references',()=>{
 assert.equal(typeof api.createCustodyPromotionLaunchCreatorPolicy,'function');let reads=0;
 const options={};Object.defineProperty(options,'custodyResident',{enumerable:true,get(){reads++;throw Error('OWNER GETTER');}});
 assert.throws(()=>api.createCustodyPromotionLaunchCreatorPolicy(options),/exact|field|data/i);assert.equal(reads,0);
 assert.throws(()=>api.createCustodyPromotionLaunchCreatorPolicy(Object.create({custodyResident:{}})),/exact|field|data/i);
 for(const name of ['connection','store','policy','promotionQuote','allowExpired','env'])assert.throws(()=>api.createCustodyPromotionLaunchCreatorPolicy({custodyResident:{},[name]:{}}),/exact|field|data/i);
});

test('private promotion creator cannot convert quote JSON unsigned review or copied labels into creator consent',()=>{
 assert.equal(typeof api.requireCustodyPromotionLaunchCreatorPolicy,'function');let reads=0;
 const pins={};Object.defineProperty(pins,'custodyResident',{get(){reads++;throw Error('PIN GETTER');}});
 for(const proof of [{},{kind:'paid-promotion-protected-launch-creator-consent'},
  {kind:'custody-launch-promotion-quote',quote:{tier:'pro'}},{request:{},financialAdmission:false}])assert.throws(()=>api.requireCustodyPromotionLaunchCreatorPolicy(proof,pins),/actual|private|proof/i);
 assert.equal(reads,0);
});

async function disabledLogicalModule(env,fixture=null){
 // Loader-only control of the selection ordering. This never establishes an
 // actual primary resident, SQL receipt, native approval or production proof.
 const url=new URL('../server/custody-launch-promotion-creator.mjs?disabled='+crypto.randomUUID(),import.meta.url).href;
 const fixtureData=fixture?{generation:{generationId:fixture.pins.generationId,genesisHash:fixture.pins.genesisHash,deployment:{programId:fixture.pins.programId,programDataSha256:fixture.pins.programDataSha256,authority:fixture.pins.authority}},
  descriptor:{generationIdentityDigest:fixture.pins.generationIdentityDigest,runtimeReleaseDigest:'f'.repeat(64)},promotionPolicy:fixture.policy,
  base:{serviceFees:fixture.pins.serviceFees,policyHash:fixture.options.quote.policyHash,servicePolicySha256:fixture.pins.baseLaunchServicePolicySha256}}:null;
 const shim='data:text/javascript,'+encodeURIComponent(`const testModule=${JSON.stringify(url)},data=${JSON.stringify(fixtureData)};export const state={current:0,prepared:null};
 export const owner={async assertCurrent(){state.current++;await state.onCurrent?.();}};
 export const actual={generation:{publicDescriptor:()=>data.descriptor,assertStoreBindings(){},async inspectLaunchPreparation(input){state.prepared=input;throw Error('LOGICAL_PREPARATION_BOUNDARY');}},store:{},rewardStore:{},policy:{generation:data?.generation}};
 export const context={env:${JSON.stringify(env)},policy:actual.policy,store:actual.store};
 export function requireDevnetGenerationCustodyResident(value){if(value!==owner)throw Error('logical owner mismatch');return actual;}
 export function requireDevnetGenerationAdmission(){return {context};}
 export function verifyDevnetGenerationNativeContext(){throw Error('UNEXPECTED NATIVE ACCESS');}
 export function requireDevnetGenerationLaunchPreparationIdentity(){throw Error('UNEXPECTED PREPARATION ACCESS');}
 export function requireLaunchSetupContext(value){if(value!==context)throw Error('logical context mismatch');return context;}
 export const serviceRepository={},promotionRepository={};
 export function requireOwnedLaunchServiceQuoteRepository(){return serviceRepository;}
 export function requireOwnedLaunchPromotionQuoteRepository(){return promotionRepository;}
 export function readCustodyLaunchServicePolicy(){return data.base;}
 export function readCustodyPolicyFile(){return data.promotionPolicy;}
 export function createCustodyLaunchPromotionQuoteProducer(){return {async drain(){}};}`);
 const exactURL=new URL('../server/custody-launch-service-quote.mjs',import.meta.url).href;
 const serviceShim='data:text/javascript,'+encodeURIComponent(`export {launchServiceExact} from ${JSON.stringify(exactURL)};export {readCustodyLaunchServicePolicy,readCustodyPolicyFile} from ${JSON.stringify(shim)};`);
 const redirected=['./devnet-generation-custody.mjs','./devnet-generation-admission.mjs','./custody-launch-setup-eligibility.mjs','./postgres-store.mjs','./custody-launch-promotion-quote.mjs'];
 const hook=registerHooks({resolve(specifier,context,next){if(context.parentURL===url){if(redirected.includes(specifier))return{url:shim,shortCircuit:true};if(specifier==='./custody-launch-service-quote.mjs')return{url:serviceShim,shortCircuit:true};}return next(specifier,context);}});
 try{const control=await import(shim);return{module:await import(url),owner:control.owner,state:control.state};}finally{hook.deregister();}
}

test('logical promotion creator default-off selection refuses before root policy SQL and native reads',async()=>{
 assert.equal(typeof api.createCustodyPromotionLaunchCreatorPolicy,'function');
 for(const env of [{},{FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED:'false'}]){
  const logical=await disabledLogicalModule(env);
  assert.throws(()=>logical.module.createCustodyPromotionLaunchCreatorPolicy({custodyResident:logical.owner}),error=>error.code==='CUSTODY_PROMOTION_CREATOR_DISABLED');
 }
});

test('logical promotion creator malformed and Mainnet selection cannot reach private prerequisites',async()=>{
 assert.equal(typeof api.createCustodyPromotionLaunchCreatorPolicy,'function');
 for(const env of [{FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED:true},
  {SOLANA_CLUSTER:'mainnet-beta',VITE_SOLANA_CLUSTER:'mainnet-beta',FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED:'true',FUNDED_LAUNCH_PROMOTION_POLICY_FILE:'/run/policy',FUNDED_LAUNCH_PROMOTION_POLICY_SHA256:'a'.repeat(64)},
  {SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED:'true'}]){
  const logical=await disabledLogicalModule(env);
  assert.throws(()=>logical.module.createCustodyPromotionLaunchCreatorPolicy({custodyResident:logical.owner}),/literal|devnet|path|policy/i);
 }
});

async function enabledLogicalFixture(t){
 const f=custodyPromotionBuildFixture(t),built=await buildCustodyPromotionLaunchTransaction(f.options),env={SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',
  FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED:'true',FUNDED_LAUNCH_PROMOTION_POLICY_FILE:'/run/test-only/policy.json',FUNDED_LAUNCH_PROMOTION_POLICY_SHA256:f.pins.promotionPolicySha256,
  FUNDED_V3_LAUNCH_ENABLED:'true',FUNDED_V3_COLLECTION_ENABLED:'true',FUNDED_V3_SETTLEMENT_ENABLED:'true',FUNDED_V3_AGENCY_ENABLED:'true'};
 const logical=await disabledLogicalModule(env,f),verifier=logical.module.createCustodyPromotionLaunchCreatorPolicy({custodyResident:logical.owner});
 t.after(async()=>{verifier.stop();await verifier.drain();});
 const request={mint:String(f.mint.publicKey),preparationId:'12345678-1234-4123-8123-123456789abc',serviceQuoteId:f.options.quote.id,promotionQuoteId:f.options.promotionQuote.id,
  transactionBase64:Buffer.from(built.transaction.serialize()).toString('base64'),registration:built.registration,lastValidBlockHeight:built.lastValidBlockHeight};
 return{...logical,verifier,request};
}

test('logical promotion creator accepts the actual preparation UUID shape and captures nested request data before owner awaits',async t=>{
 const f=await enabledLogicalFixture(t),original={mint:f.request.mint,preparationId:f.request.preparationId};
 f.state.onCurrent=async()=>{f.request.mint='changed caller mint';f.request.preparationId='changed caller preparation';f.request.registration.creatorLaunchBurn.quoteId='changed caller quote';};
 await assert.rejects(f.verifier.reviewUnsigned(f.request),/LOGICAL_PREPARATION_BOUNDARY/);
 assert.equal(f.state.current,1);assert.deepEqual(f.state.prepared,original);
});

test('logical promotion creator rejects mismatched quote IDs developer fields and accessor graphs before owner awaits',async t=>{
 for(const change of [request=>{request.promotionQuoteId='launch_tier_1_abcdef0123456789';},request=>{request.registration.developerLockSeconds=1;},
  request=>{request.preparationId='a'.repeat(64);},request=>{request.registration.creatorLaunchBurn.receipt={signature:'forged'};}]){
  const f=await enabledLogicalFixture(t);change(f.request);await assert.rejects(f.verifier.reviewUnsigned(f.request));assert.equal(f.state.current,0);
 }
 const f=await enabledLogicalFixture(t);let touched=0;
 Object.defineProperty(f.request.registration.creatorLaunchBurn,'tier',{enumerable:true,get(){touched++;throw Error('NESTED GETTER');}});
 await assert.rejects(f.verifier.reviewUnsigned(f.request),/data|accessor/i);assert.equal(touched,0);assert.equal(f.state.current,0);
});
