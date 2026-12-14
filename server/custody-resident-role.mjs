// Public role/reference binding only. This module never opens a key file.
import assert from 'node:assert/strict';
import {isAbsolute} from 'node:path';
import {PublicKey} from '@solana/web3.js';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requirePostgresStoreIdentity} from './postgres-store.mjs';
import {SIGNER_ROLES} from './remote-signer.mjs';
import {configuredDevnetProgram} from '../configured-devnet-program.js';

const bindings=new WeakMap();
function roles(policy){return[['authority',policy.generation.deployment.authority],['keeper',policy.generation.deployment.keeper],['referral',policy.generation.appTradeFees.referralVault],['community-app-owner',configuredDevnetProgram('devnet',policy.generation.deployment.programId)?.upgradeAuthority]];}
const references=role=>role==='community-app-owner'?['FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE','FUNDED_ADMIN_OPERATIONS_SIGNER_FILE']:[SIGNER_ROLES[role]+'_FILE'];
function check(saved){
 const resident=requireDevnetGenerationCustodyResident(saved.resident),owned=requireDevnetGenerationAdmission(resident.generation);
 assert(resident.generation===saved.generation&&resident.store===saved.store&&requirePostgresStoreIdentity(resident.store)===saved.storeIdentity&&owned.context.env===saved.env,'Resident role actual owner changed.');
 assert(roles(resident.policy).some(([role,key])=>role===saved.role&&key===saved.publicKey)&&saved.env[saved.referenceVariable]===saved.keyFile,'Resident role or pinned key reference changed.');return resident;
}
export async function bindCustodyResidentRole(options){
 assert(options&&Object.keys(options).sort().join('|')==='resident|signerPublicKey','Resident role accepts no caller key or policy callbacks.');
 const {resident,signerPublicKey}=options,actual=requireDevnetGenerationCustodyResident(resident),owned=requireDevnetGenerationAdmission(actual.generation),storeIdentity=requirePostgresStoreIdentity(actual.store);
 await resident.assertCurrent();assert(typeof signerPublicKey==='string'&&String(new PublicKey(signerPublicKey))===signerPublicKey&&PublicKey.isOnCurve(new PublicKey(signerPublicKey).toBytes()),'A canonical resident public signer is required.');
 const env=owned.context.env,candidates=roles(actual.policy).filter(([,key])=>key===signerPublicKey).flatMap(([role])=>references(role).map(referenceVariable=>({role,referenceVariable}))),selected=candidates.find(({referenceVariable})=>typeof env[referenceVariable]==='string'&&env[referenceVariable].length>0);
 assert(selected,'No pinned resident key reference exists for this native public signer.');
 const {role,referenceVariable}=selected,keyFile=env[referenceVariable];assert(isAbsolute(keyFile)&&!keyFile.includes('\0'),'An absolute root-pinned resident key reference is required.');
 const saved={resident,generation:actual.generation,policy:actual.policy,store:actual.store,rewardStore:actual.rewardStore,storeIdentity,env,role,publicKey:signerPublicKey,referenceVariable,keyFile};check(saved);await resident.assertCurrent();check(saved);
 const value=Object.freeze({});bindings.set(value,Object.freeze(saved));return value;
}
export function requireCustodyResidentRole(value,pins={}){
 const saved=bindings.get(value);assert(saved,'Actual private resident role binding required.');check(saved);
 for(const[name,expected]of Object.entries(pins)){
  if(name==='store')assert.equal(requirePostgresStoreIdentity(expected),saved.storeIdentity,'Resident role store differs.');
  else{assert(['generation','resident','publicKey','role'].includes(name),'Unsupported resident role pin.');assert.equal(saved[name],expected,'Resident role pin differs.');}
 }
 return Object.freeze({resident:saved.resident,generation:saved.generation,store:saved.store,rewardStore:saved.rewardStore,env:saved.env,role:saved.role,publicKey:saved.publicKey,keyFile:saved.keyFile,referenceVariable:saved.referenceVariable,financialAdmission:false});
}
export async function assertCustodyResidentRoleCurrent(value,pins){
 const saved=requireCustodyResidentRole(value,pins);await saved.resident.assertCurrent();return requireCustodyResidentRole(value,pins);
}
