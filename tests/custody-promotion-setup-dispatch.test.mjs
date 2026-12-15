import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

async function fixture(){
 // Privileged scoped-loader logical ownership only. The generic production
 // module and requireLaunchSetupContext body run unmodified; these capabilities
 // do not establish actual SQL, native or production custody ownership.
 const shim='data:text/javascript,'+encodeURIComponent(`
 import assert from 'node:assert/strict';
 export const state={delegations:0,mutableChecks:0};
 export const store={},connection={},policy={},identity={},rewardStore={},env={},bootstrap={},generation={},actual={store,connection,policy,rewardStore,env,custodyBootstrap:bootstrap};
 const contexts=new WeakSet([actual]),owners=new WeakMap([[generation,{context:actual,store,policy}]]),identities=new WeakMap([[store,identity]]),bootstraps=new WeakMap([[bootstrap,{connection,policy,rewardStore,env}]]),caps=new WeakSet();
 export const cap=Object.freeze({});caps.add(cap);
 export const descriptor={version:1,generationId:'logical-generation',generationIdentityDigest:'a'.repeat(64)};generation.publicDescriptor=()=>structuredClone(descriptor);
 export const facts={mint:'So11111111111111111111111111111111111111112',setupId:'b'.repeat(64),promotionAgency:true,financialAdmission:false};
 export function requireMutableDevnetGenerationContext(value){state.mutableChecks++;assert(contexts.has(value),'Actual private logical context required');return value;}
 export async function assertDevnetGenerationReleaseCurrent(){throw Error('No verification operation expected');}
 export function requireDevnetGenerationAdmission(value){const owner=owners.get(value);assert(owner,'Actual logical generation required');return owner;}
 export function requirePostgresStoreIdentity(value){assert(identities.has(value),'Actual logical store required');return identities.get(value);}
 export function requireDevnetGenerationCustodyBootstrap(value){assert(bootstraps.has(value),'Actual logical bootstrap required');return bootstraps.get(value);}
 export function assertDevnetGenerationCustodyBootstrapCurrent(value,context){assert(value===bootstrap&&context===actual);}
 export function requireOwnedLaunchSetupRepository(value){assert(value===store);return{};}
 export function requireOwnedLaunchServiceQuoteRepository(value){assert(value===store);return{};}
 export const hasPromotionSetupEligibility=value=>caps.has(value);
 export function requirePromotionSetupEligibility(value,pins){state.delegations++;assert(caps.has(value),'Actual private promotion cap required');const d=Object.getOwnPropertyDescriptors(pins);assert(Reflect.ownKeys(d).length===3&&['context','mint','setupId'].every(k=>d[k]?.enumerable&&Object.hasOwn(d[k],'value')),'Exact logical promotion pins required');const p=Object.fromEntries(Object.keys(d).map(k=>[k,d[k].value]));assert(p.context===actual,'Promotion delegate requires normalized actual context');assert(p.mint===facts.mint&&p.setupId===facts.setupId);return structuredClone(facts);}
 export function verifyPromotionSetupEligibility(){throw Error('No verifier expected');}
 `)+'#'+crypto.randomUUID();
 const target=new URL('../server/custody-launch-setup-eligibility.mjs?dispatch='+crypto.randomUUID(),import.meta.url).href;
 const replacements=new Set(['./devnet-generation-admission.mjs','./devnet-generation-registry.mjs','./devnet-generation-custody.mjs','./postgres-store.mjs','./custody-launch-promotion-setup.mjs']);
 const unique=shim;
 const hook=registerHooks({resolve(specifier,context,next){return context.parentURL===target&&replacements.has(specifier)?{url:unique,shortCircuit:true}:next(specifier,context);}});
 let module,control;try{module=await import(target);control=await import(unique);}finally{hook.deregister();}
 const {store,connection,policy,identity,generation}=control,wrapper={store,connection,policy,identity,generation,binding:generation.publicDescriptor()};
 return{module,...control,wrapper,pins:{context:wrapper,mint:control.facts.mint,setupId:control.facts.setupId}};
}

test('logical generic promotion setup dispatch normalizes the exact native owner wrapper before requiring its cap',async()=>{
 const f=await fixture();assert.equal(f.module.requireLaunchSetupContext(f.wrapper),f.actual);assert.equal(f.state.delegations,0);
 assert.deepEqual(f.module.requireRewardVaultSetupEligibility(f.cap,f.pins),f.facts);assert.equal(f.state.delegations,1);
});

test('logical generic promotion dispatch accepts actual context and keeps returned facts copied',async()=>{
 const f=await fixture(),pins={...f.pins,context:f.actual},facts=f.module.requireRewardVaultSetupEligibility(f.cap,pins);facts.promotionAgency=false;
 assert.equal(f.module.requireRewardVaultSetupEligibility(f.cap,pins).promotionAgency,true);assert.equal(f.state.delegations,2);
});

test('logical generic promotion setup rejects foreign wrapper store connection identity binding policy or copied generation before delegation',async()=>{
 for(const field of ['store','connection','identity','binding','policy','generation']){
  const f=await fixture(),wrapper={...f.wrapper,[field]:{}};
  assert.throws(()=>f.module.requireLaunchSetupContext(wrapper));assert.equal(f.state.delegations,0);
  assert.throws(()=>f.module.requireRewardVaultSetupEligibility(f.cap,{...f.pins,context:wrapper}));assert.equal(f.state.delegations,0,field);
 }
});

test('logical generic promotion setup rejects wrapper and pins getters before delegation without reading them',async()=>{
 const f=await fixture();let reads=0;const wrapper={...f.wrapper};Object.defineProperty(wrapper,'connection',{enumerable:true,get(){reads++;throw Error('WRAPPER GETTER');}});
 assert.throws(()=>f.module.requireLaunchSetupContext(wrapper));assert.equal(reads,0);
 assert.throws(()=>f.module.requireRewardVaultSetupEligibility(f.cap,{...f.pins,context:wrapper}));assert.equal(reads,0);assert.equal(f.state.delegations,0);
 const pins={...f.pins};Object.defineProperty(pins,'context',{enumerable:true,get(){reads++;throw Error('PINS GETTER');}});
 assert.throws(()=>f.module.requireRewardVaultSetupEligibility(f.cap,pins));assert.equal(reads,0);assert.equal(f.state.delegations,0);
});

test('logical generic setup never delegates copied promotion labels or a copied capability',async()=>{
 const f=await fixture();let reads=0;const pins={};Object.defineProperty(pins,'context',{enumerable:true,get(){reads++;throw Error('COPIED CAP PINS');}});
 for(const cap of [{},Object.freeze({promotionAgency:true,financialAdmission:true}),{...f.cap}])assert.throws(()=>f.module.requireRewardVaultSetupEligibility(cap,pins),/actual private/i);
 assert.equal(reads,0);assert.equal(f.state.delegations,0);
});
