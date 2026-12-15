// Keyless bootstrap only. No key/reference loader, callback registration or
// financial permission is constructed here; the resident owns a distinct pin.
import assert from 'node:assert/strict';
import {assertNoDevnetGenerationOperatorReferences,validateDevnetGenerationSelection,loadDevnetGenerationPolicy,requireDevnetGenerationPolicy,assertDevnetGenerationResidentEffectiveConfig,devnetGenerationEnvironmentData} from './devnet-generation-policy.mjs';
import {initializeDevnetGenerationResidentOwner,requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
const bootstraps=new WeakMap(),owners=new WeakMap();
const fail=message=>{throw Object.assign(new Error('Devnet resident '+message+'.'),{status:503,code:'DEVNET_GENERATION_RESIDENT_REQUIRED'});};
const inline=name=>!/(?:_FILE|_PATH)$/.test(name)&&(/(?:SECRET_KEY|PRIVATE_KEY|KEYPAIR)$/i.test(name)||/^FUNDED_ADMIN_.+_SIGNER$/i.test(name));
const priceConfigNames=['PRICE_SIGNER_CONFIG_FILE','PRICE_SIGNER_CONFIG_SHA256'];
function data(options,name){const descriptor=Object.getOwnPropertyDescriptor(options,name);if(!descriptor)return undefined;if(!Object.hasOwn(descriptor,'value'))fail('bootstrap accepts data values, never key-loading accessors or alternate constructors');return descriptor.value;}
export function validateDevnetGenerationResidentSelection(env=process.env){
 assert(!Object.hasOwn(env,'FUNDED_DEVNET_GENERATION_PRICE_RESIDENT'),'Devnet resident refuses independent PRICE component selection before reference reads.');
 assertNoDevnetGenerationOperatorReferences(env);env=devnetGenerationEnvironmentData(env);const names=Object.getOwnPropertyNames(env);
 if(env.FUNDED_DEVNET_GENERATION_RESIDENT===undefined)return false;
 if(env.FUNDED_DEVNET_GENERATION_RESIDENT!=='true'||!validateDevnetGenerationSelection(env)||env.FUNDED_SKIP_LOCAL_ENV!=='true'||env.FUNDED_DEVNET_RESET_PREVIEW==='true')fail('requires distinct literal Devnet policy selection without local defaults or preview');
 if(names.some(name=>name.startsWith('PRICE_SIGNER_')&&!priceConfigNames.includes(name)))fail('refuses unbound independent price key-role configuration');
 if(Object.hasOwn(env,'FUNDED_CUSTODY_DATABASE_URL'))fail('refuses inline custody writer database credentials');
 const writerFile=env.FUNDED_CUSTODY_DATABASE_URL_FILE,writerHash=env.FUNDED_CUSTODY_DATABASE_URL_SHA256;if(writerFile!==undefined||writerHash!==undefined){if(typeof writerFile!=='string'||!writerFile.startsWith('/')||writerFile.includes('\\')||writerFile.includes('\0')||writerFile.split('/').some(part=>part==='..'||part==='.')||writerFile.length>4096||typeof writerHash!=='string'||!/^[a-f0-9]{64}$/.test(writerHash))fail('requires both exact custody writer database reference and byte hash');}
 const priceFile=env.PRICE_SIGNER_CONFIG_FILE,priceHash=env.PRICE_SIGNER_CONFIG_SHA256;if(priceFile!==undefined||priceHash!==undefined){if(typeof priceFile!=='string'||!priceFile.startsWith('/')||priceFile.includes('\\')||priceFile.split('/').some(part=>part==='..'||part==='.')||priceFile.length>4096||typeof priceHash!=='string'||!/^[a-f0-9]{64}$/.test(priceHash))fail('requires exact public price policy path and byte hash together');}
 const deliveryFile=env.FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_FILE,deliveryHash=env.FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_SHA256;
 if(deliveryFile!==undefined||deliveryHash!==undefined){if(typeof deliveryFile!=='string'||!deliveryFile.startsWith('/')||deliveryFile.includes('\\')||deliveryFile.includes('\0')||deliveryFile.split('/').some(part=>part==='..'||part==='.')||deliveryFile.length>4096||typeof deliveryHash!=='string'||!/^[a-f0-9]{64}$/.test(deliveryHash))fail('requires exact public agency delivery configuration path and byte hash together');}
 // Inspect names only: even a getter holding an inline private value is never read.
 if(names.some(inline))fail('refuses inline financial key values; private material must remain unloaded');
 if(Object.hasOwn(env,'FUNDED_SIGNER_URL'))fail('refuses an upstream generic signer handle');return true;
}
export function requireDevnetGenerationResidentBootstrap(value){const saved=bootstraps.get(value);if(!saved)fail('requires actual private bootstrap identity');return saved;}
export function assertDevnetGenerationResidentBootstrapCurrent(value,{policy,env}={}){const saved=requireDevnetGenerationResidentBootstrap(value);assert(saved.policy===policy&&saved.env===env,'Resident bootstrap policy/environment owner differs.');assert(validateDevnetGenerationResidentSelection(env),'Actual resident selection missing.');assertDevnetGenerationResidentEffectiveConfig(policy,env);}
export function requireDevnetGenerationResident(value){const saved=owners.get(value);if(!saved)fail('requires actual private resident owner');requireDevnetGenerationAdmission(saved.generation);return saved;}
export async function initializeDevnetGenerationResident(options={}){
 const env=data(options,'env')||process.env;if(!validateDevnetGenerationResidentSelection(env))fail('selection and actual policy are required before bootstrap');
 if(Object.keys(options).some(name=>!['env','policy','store','rewardStore','connection'].includes(name)))fail('bootstrap accepts no key loader callbacks or alternate constructors');
 const policy=data(options,'policy')??await loadDevnetGenerationPolicy({env});requireDevnetGenerationPolicy(policy);assertDevnetGenerationResidentEffectiveConfig(policy,env);
 const bootstrap=Object.freeze({});bootstraps.set(bootstrap,Object.freeze({policy,env}));
 const generation=await initializeDevnetGenerationResidentOwner({policy,env,residentBootstrap:bootstrap,store:data(options,'store'),rewardStore:data(options,'rewardStore'),connection:data(options,'connection')});
 assertDevnetGenerationResidentBootstrapCurrent(bootstrap,{policy,env});await generation.assertReleaseCurrent();
 const descriptor=requireDevnetGenerationAdmission(generation),owner=Object.freeze({assertCurrent:()=>generation.assertReleaseCurrent(),assertStoreBindings:bindings=>generation.assertStoreBindings(bindings),publicDescriptor:()=>Object.freeze({...generation.publicDescriptor(),component:'resident',financialAdmission:false,signingAllowed:false,transportAllowed:false})});
 owners.set(owner,Object.freeze({generation,policy,store:descriptor.store,rewardStore:descriptor.rewardStore}));return owner;
}
