import assert from 'node:assert/strict';
import {requireDevnetGenerationPolicy,requireDevnetGenerationCurrentPolicy,assertDevnetGenerationEffectiveConfig,canonicalGenerationJSON,devnetGenerationDigests} from './devnet-generation-policy.mjs';
import {inspectPostgresStoreIdentity,requirePostgresStoreIdentity,transactPostgresGeneration,assertPostgresStoreIsolationCurrent,requirePostgresStoreIsolation,requirePostgresGenerationHistoryReader} from './postgres-store.mjs';
import {inspectAutomaticRewardStoreIdentity} from './automatic-reward-store.mjs';
import {assertDevnetGenerationResidentBootstrapCurrent} from './devnet-generation-resident.mjs';
import {assertDevnetGenerationCustodyBootstrapCurrent} from './devnet-generation-custody.mjs';

import {requireDevnetGenerationPriceBootstrap,assertDevnetGenerationPriceBootstrapCurrent} from './devnet-generation-price.mjs';
const transactions=new WeakMap(),contexts=new WeakSet();
export function requireDevnetGenerationRegistryContext(context){assert(contexts.has(context),'Actual private verified generation context required.');return context;}
export function requireMutableDevnetGenerationContext(context){requireDevnetGenerationRegistryContext(context);requireDevnetGenerationCurrentPolicy(context.policy);assert(context.custodyBootstrap,'Native generation producer requires its actual primary writer context.');return context;}
function currentConfig(context){if(context.priceBootstrap)assertDevnetGenerationPriceBootstrapCurrent(context.priceBootstrap,context);else if(context.custodyBootstrap)assertDevnetGenerationCustodyBootstrapCurrent(context.custodyBootstrap,context);else if(context.residentBootstrap)assertDevnetGenerationResidentBootstrapCurrent(context.residentBootstrap,context);else assertDevnetGenerationEffectiveConfig(context.policy,context.env);}
const same=(a,b)=>canonicalGenerationJSON(a)===canonicalGenerationJSON(b);
const transaction=(work,kind='release')=>{transactions.set(work,kind);return work;};
export function requireGenerationRegistryTransaction(work){assert(transactions.has(work),'Private generation registry transaction required.');return transactions.get(work);}
const binding=policy=>({version:1,generation:policy.generation,...devnetGenerationDigests(policy)});
const fileBinding=policy=>{const {runtimeReleaseDigest,...stable}=binding(policy);return stable;};
function checkRow(row,policy){
 const expected=fileBinding(policy);assert(row&&same(row.binding,expected),'Immutable operator-provisioned generation marker differs or is missing.');
 assert(Array.isArray(row.releases)&&row.releases.length>0&&row.releases.length<=10000,'Generation release history invalid.');
 let previous=null;
 for(let index=0;index<row.releases.length;index++){
  const release=row.releases[index];assert(release&&release.runtimeRelease.serial===index+1&&release.runtimeRelease.previousReleaseDigest===previous,'Generation release history chain invalid.');
  const digest=devnetGenerationDigests({generation:policy.generation,runtimeRelease:release.runtimeRelease}).runtimeReleaseDigest;
  assert(digest===release.digest,'Generation release history hash invalid.');previous=digest;
 }
 assert(row.activeRuntimeReleaseDigest===previous,'Generation active release history differs.');return row;
}
// Deliberately no exported installer/grant constructor. Admission supplies the
// verifier via this fixed import, avoiding a caller-supplied verifier option.
import {verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
export async function verifyDevnetGenerationRegistryContext({policy,store,rewardStore,connection,env=process.env,residentBootstrap,custodyBootstrap,priceBootstrap}){
 requireDevnetGenerationPolicy(policy);if(policy.version!==3||policy.generation.storage.isolation.version!==2)requirePostgresGenerationHistoryReader(store,policy);const selected={policy,env,residentBootstrap,custodyBootstrap,priceBootstrap};const primary=Boolean(custodyBootstrap||(priceBootstrap&&requireDevnetGenerationPriceBootstrap(priceBootstrap).component==='custody'));currentConfig(selected);
 // Native connection is read by the fixed implementation. No JSON proof can
 // substitute for its account bytes, loader identity or contextual slots.
 const actual=await inspectPostgresStoreIdentity(store),file=await inspectAutomaticRewardStoreIdentity(rewardStore),s=policy.generation.storage;
 const role=primary?s.isolation?.custodyWriterRole:s.databaseRole,urlHash=primary?policy.runtimeRelease.custodyDatabaseUrlSha256:policy.runtimeRelease.databaseUrlSha256;assert(['databaseName','databaseServerIdentitySha256'].every(k=>actual[k]===s[k])&&actual.databaseRole===role&&actual.databaseUrlSha256===urlHash&&file.pathSha256===s.rewardFilePathSha256,'Actual owned generation PG/FILE binding differs.');if(policy.version===3){const isolated=requirePostgresStoreIsolation(store);assert(isolated.component===(primary?'custody':'app'),'Actual generation SQL component differs.');}
 const native=await verifyDevnetGenerationNativeContext({policy,connection});currentConfig(selected);await assertPostgresStoreIsolationCurrent(store);assert((await inspectAutomaticRewardStoreIdentity(rewardStore)).namespace===file.namespace,'Actual FILE namespace changed during native generation verification.');currentConfig(selected);requirePostgresStoreIdentity(store);const context=Object.freeze({policy,store,rewardStore,connection,env,native,fileNamespace:file.namespace,...(residentBootstrap?{residentBootstrap}: {}),...(custodyBootstrap?{custodyBootstrap}:{}),...(priceBootstrap?{priceBootstrap}:{})});contexts.add(context);return context;
}
export async function readDevnetGenerationMarker(store){
 requirePostgresStoreIdentity(store);return transactPostgresGeneration(store,rows=>structuredClone(rows),{readOnly:true});
}
export async function provisionDevnetGenerationMarkers(options){
 assert(!Object.hasOwn(options,'residentBootstrap')&&!Object.hasOwn(options,'custodyBootstrap')&&!Object.hasOwn(options,'priceBootstrap'),'Resident bootstrap cannot provision generation markers.');requireDevnetGenerationPolicy(options.policy);throw new Error('Generation runtime cannot provision operator-owned markers; legacy policy is readonly history.');
}
export async function admitDevnetGenerationRelease(context){
 requireDevnetGenerationRegistryContext(context);throw new Error('Resident/runtime cannot advance operator-owned releases; legacy policy is readonly history.');
}
export async function assertDevnetGenerationReleaseCurrent(context){
 assert(contexts.has(context),'Private verified generation context required.');const {policy,store,rewardStore}=context;
 currentConfig(context);
 await assertPostgresStoreIsolationCurrent(store);
 assert((await inspectAutomaticRewardStoreIdentity(rewardStore)).namespace===context.fileNamespace&&same((await rewardStore.read()).devnetGeneration,fileBinding(policy)),'Generation FILE namespace/marker changed.');
 const result=await transactPostgresGeneration(store,rows=>{currentConfig(context);const row=checkRow(rows.active,policy);assert(row.activeRuntimeReleaseDigest===binding(policy).runtimeReleaseDigest,'Generation runtime release was superseded.');return true;},{readOnly:true});
 currentConfig(context);requirePostgresStoreIdentity(store);await assertPostgresStoreIsolationCurrent(store);assert((await inspectAutomaticRewardStoreIdentity(rewardStore)).namespace===context.fileNamespace&&same((await rewardStore.read()).devnetGeneration,fileBinding(policy)),'Generation FILE namespace/marker changed during current-release check.');currentConfig(context);requirePostgresStoreIdentity(store);return result;
}
export function assertDevnetGenerationStateCurrent(context,state){
 requireDevnetGenerationRegistryContext(context);currentConfig(context);const row=checkRow(state?.devnetGenerations?.active,context.policy);
 assert(row.activeRuntimeReleaseDigest===devnetGenerationDigests(context.policy).runtimeReleaseDigest,'Generation runtime release was superseded during the source transaction.');return row;
}
