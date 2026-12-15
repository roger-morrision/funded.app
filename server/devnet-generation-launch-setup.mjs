// Native creation + creator policy evidence only. This is a distinct private
// setup fact, never registered membership, a source permit or signing authority.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {requireStandardLaunchArchive,requirePromotionLaunchArchive} from './custody-launch-wallet.mjs';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationLaunchPreparationIdentity} from './devnet-generation-admission.mjs';
import {devnetGenerationDigest} from './devnet-generation-policy.mjs';
import * as factory from './postgres-store.mjs';
import {requireLaunchSetupCommit} from './postgres/launch-setup.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const identities=new WeakMap(),mutations=new WeakSet(),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const registrationKeys=['chain','cluster','mint','signature','creatorWallet','creator','communityAllocation','metadataUri','feeDistribution','pumpFeeRoute','policyStatement','policySignature','policyAuthorization','xUserId','marketingAgency','developerLockSeconds','creatorLaunchBurn','launchServiceFee'];
function exact(value,keys){assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact launch setup input required.');const d=Object.getOwnPropertyDescriptors(value);assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&'value' in d[k]),'Exact launch setup fields required.');return Object.fromEntries(keys.map(k=>[k,d[k].value]));}
function data(value,depth=0,budget={nodes:0}){
 assert(depth<=12&&++budget.nodes<=4000,'Bounded launch setup registration required.');if(value===null||typeof value==='boolean')return value;if(typeof value==='string'){assert(value.length<=32768,'Bounded launch setup string required.');return value;}if(typeof value==='number'){assert(Number.isFinite(value));return value;}
 assert(value&&typeof value==='object'&&(Array.isArray(value)||Object.getPrototypeOf(value)===Object.prototype),'Plain launch setup registration data required.');const d=Object.getOwnPropertyDescriptors(value);
 if(Array.isArray(value)){assert(value.length<=1000&&Reflect.ownKeys(d).length===value.length+1,'Exact launch setup array required.');return Array.from({length:value.length},(_,n)=>{assert(d[n]?.enumerable&&'value' in d[n],'Launch setup refuses registration accessors.');return data(d[n].value,depth+1,budget);});}
 assert(Reflect.ownKeys(d).length<=100,'Bounded launch setup object required.');return Object.fromEntries(Reflect.ownKeys(d).map(k=>{assert(typeof k==='string'&&!['__proto__','constructor','prototype'].includes(k)&&d[k].enumerable&&'value' in d[k],'Launch setup refuses registration accessors or hidden fields.');return[k,data(d[k].value,depth+1,budget)];}));
}
function mint(value){assert(typeof value==='string'&&String(new PublicKey(value))===value&&value!==String(PublicKey.default),'Canonical launch setup mint required.');return value;}
function request(value){
 const input=exact(value,['mint','preparationId','signature','registration']);mint(input.mint);assert(typeof input.preparationId==='string'&&input.preparationId.length>0&&input.preparationId.length<=128,'Exact launch preparation ID required.');
 assert(typeof input.signature==='string','Exact native launch signature required.');const sig=bs58.decode(input.signature);assert(sig.length===64&&bs58.encode(sig)===input.signature,'Canonical native launch signature required.');
 input.registration=data(input.registration);assert(Object.keys(input.registration).every(k=>registrationKeys.includes(k))&&Buffer.byteLength(JSON.stringify(input.registration))<=32768,'Exact bounded launch registration fields required.');
 assert(input.registration.mint===input.mint&&input.registration.signature===input.signature&&input.registration.pumpFeeRoute?.transaction===input.signature&&(!input.registration.chain||input.registration.chain==='solana'),'Native launch registration identity differs.');return input;
}
const material=row=>{const {createdAt,...rest}=row;return rest;};
export function requireLaunchSetupMutation(work){assert(mutations.has(work),'Actual private launch setup transition required.');return'create-native-setup';}
export function requireLaunchSetupIdentity(value,pins){
 const saved=identities.get(value);assert(saved,'Actual private launch setup identity required.');const p=exact(pins,['store','generation','kind','mint']);assert(p.kind==='reward-vault','Launch setup facts are only for reward-vault.');saved.check();
 assert(factory.requirePostgresStoreIdentity(p.store)===saved.storeIdentity&&p.generation===saved.generation&&p.mint===saved.row.mint,'Launch setup owner or mint differs.');
 const r=saved.row;return structuredClone({version:1,setupId:r.setupId,sourceHash:r.setupId,kind:r.kind,stage:r.stage,mint:r.mint,preparationId:r.preparationId,binding:r.binding,creator:r.creator,metadataStatementHash:r.metadataStatementHash,launchPolicyHash:r.launchPolicyHash,canonicalPolicy:r.canonicalPolicy,native:r.native,financialAdmission:false});
}
export function createLaunchSetupProducer(options){
 const {custodyResident}=exact(options,['custodyResident']),actual=requireDevnetGenerationCustodyResident(custodyResident),{store,generation,policy,rewardStore}=actual;
 assert(typeof factory.requireOwnedLaunchSetupRepository==='function','Actual private launch setup repository unavailable.');const repository=factory.requireOwnedLaunchSetupRepository(store),storeIdentity=factory.requirePostgresStoreIdentity(store),descriptor=generation.publicDescriptor(),g=policy.generation;
 const binding=Object.freeze({generationId:g.generationId,generationIdentityDigest:descriptor.generationIdentityDigest,genesisHash:g.genesisHash,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority}),active=new Set();let stopped=false;
 const check=()=>{assert(!stopped,'Launch setup producer stopped.');assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);assert.equal(factory.requireOwnedLaunchSetupRepository(store),repository);generation.assertStoreBindings({store,rewardStore});};
 const run=work=>{const operation=trackProcessOperation('launch-setup-producer',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 const current=async()=>{check();await custodyResident.assertCurrent();check();};
 const scope=coin=>({mint:coin,generationId:binding.generationId,generationIdentityDigest:binding.generationIdentityDigest});
 async function verify(input,{allowPublished=false}={}){
  await current();const prepared=await generation.inspectLaunchPreparation({mint:input.mint,preparationId:input.preparationId}),preparation=requireDevnetGenerationLaunchPreparationIdentity(prepared);assert.equal(preparation.generation,generation);
  assert(prepared.kind==='protected-v3-launch','Only protected native-created reward vault setup is supported.');
  const before=await store.read();check();if(!allowPublished)assert(!before.launches?.[input.mint]&&!before.devnetGenerationSources?.['protected-v3-launch:'+input.mint],'Completed managed source cannot create new setup provenance.');
  const created=await generation.verifyNativeCreation({mint:input.mint,signature:input.signature,expectedKind:'protected-v3-launch'}),verified=await generation.verifyRegistrationPolicy({creation:created.creation,record:input.registration}),canonicalPolicy=canonicalLaunchPolicy(input.registration),launchPolicyHash=devnetGenerationDigest(canonicalPolicy);
  assert.equal(verified.launchPolicyHash,launchPolicyHash,'Verified creator policy differs.');const proof=created.proof;
  assert(proof.mint===input.mint&&proof.signature===input.signature&&proof.feePayer===prepared.creator&&Number.isSafeInteger(proof.slot)&&proof.slot>g.baseline.slot&&proof.slot>prepared.absence.slot&&Number.isSafeInteger(proof.blockTime)&&proof.blockTime>0,'Actual new native launch birth required.');
  await current();const row={version:1,mint:input.mint,preparationId:input.preparationId,kind:'reward-vault',stage:'native-created-setup-pending',binding,creator:prepared.creator,metadataStatementHash:prepared.metadataStatementHash,launchPolicyHash,canonicalPolicy,registration:input.registration,native:{signature:input.signature,slot:proof.slot,blockTime:proof.blockTime,tokenProgram:proof.tokenProgram},absenceSlot:prepared.absence.slot,createdUnderRuntimeReleaseDigest:prepared.createdUnderRuntimeReleaseDigest,financialAdmission:false};
  if(canonicalPolicy.marketingAgency){
   await (canonicalPolicy.promotion?requirePromotionLaunchArchive:requireStandardLaunchArchive)({store,binding,setup:row});check();
  }
  return{setupId:devnetGenerationDigest({domain:'funded.launch.reward-vault.setup.v1',...row}),...row};
 }
 function response(row){assert(row?.version===1&&hex(row.setupId)&&same(row.binding,binding)&&row.kind==='reward-vault'&&row.stage==='native-created-setup-pending','Actual retained launch setup differs.');const cap=Object.freeze({});identities.set(cap,{row:structuredClone(row),generation,storeIdentity,check});return{schemaVersion:1,setupId:row.setupId,mint:row.mint,stage:row.stage,setupIdentity:cap,financialAdmission:false};}
 const recordNativeCreation=value=>run(async()=>{
  const input=request(value);await current();const prior=await repository.read(scope(input.mint)),old=requireLaunchSetupCommit(prior.receipt,repository),verified=await verify(input,{allowPublished:Boolean(old)});
  if(old)assert(same(material(old),verified),'Retained launch setup original differs.');
  const work=({row,databaseNow})=>{if(row){assert(same(material(row),verified),'Concurrent launch setup original differs.');return{row};}assert(Number.isSafeInteger(databaseNow)&&databaseNow>0);return{row:{...verified,createdAt:new Date(databaseNow).toISOString()}};};mutations.add(work);
  const committed=await repository.transact(scope(input.mint),work),saved=requireLaunchSetupCommit(committed.receipt,repository);check();const checked=await verify(request({mint:saved.mint,preparationId:saved.preparationId,signature:saved.native.signature,registration:saved.registration}),{allowPublished:true});assert(same(material(saved),checked),'Committed launch setup native provenance differs.');return response(saved);
 });
 const inspectRewardVaultSetup=value=>run(async()=>{
  const input=exact(value,['mint','setupId']);mint(input.mint);assert(hex(input.setupId),'Exact launch setup ID required.');await current();const result=await repository.read(scope(input.mint)),saved=requireLaunchSetupCommit(result.receipt,repository);assert(saved?.setupId===input.setupId,'Actual retained launch setup ID differs.');
  const checked=await verify(request({mint:saved.mint,preparationId:saved.preparationId,signature:saved.native.signature,registration:saved.registration}),{allowPublished:true});assert(same(material(saved),checked),'Retained launch setup native provenance differs.');return response(saved);
 });
 return Object.freeze({recordNativeCreation,inspectRewardVaultSetup,stop(){stopped=true;repository.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await repository.drain();}});
}
