// Fixed Devnet identity producer; neither sessions nor monetary SourcePermits
// are issued here. Only an initialized isolated resident owns this writer.
import assert from 'node:assert/strict';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireOwnedWalletReferralIdentityRepository} from './postgres-store.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const producers=new WeakMap(),origin='https://funded.vip';
function exact(value,keys){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact resident identity input required.');
 const fields=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(fields).length===keys.length&&keys.every(k=>fields[k]?.enumerable&&'value' in fields[k]),'Exact resident identity fields required.');
 return Object.fromEntries(keys.map(k=>[k,fields[k].value]));
}
export function requireWalletReferralResident(value){const saved=producers.get(value);assert(saved,'Actual private wallet referral resident required.');return value;}
function proofSnapshot(value){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Plain wallet proof required.');
 const fields=Object.getOwnPropertyDescriptors(value),keys=['challengeId','kind','wallet','signatureType','signedMessage','signature','session'];
 assert(Reflect.ownKeys(fields).every(k=>typeof k==='string'&&keys.includes(k)&&fields[k].enumerable&&'value' in fields[k]&&(typeof fields[k].value==='string'||fields[k].value===undefined)),'Plain wallet proof fields required.');
 return Object.fromEntries(Object.entries(fields).map(([k,d])=>[k,d.value]));
}
export function createWalletReferralResident(options){
 const {custodyResident}=exact(options,['custodyResident']),owned=requireDevnetGenerationCustodyResident(custodyResident),{store,generation,policy,rewardStore}=owned;
 assert(policy.version===3&&policy.generation.cluster==='devnet','Isolated Devnet identity policy required.');
 const repository=requireOwnedWalletReferralIdentityRepository(store),descriptor=generation.publicDescriptor();
 const binding=Object.freeze({generationId:descriptor.generationId,generationIdentityDigest:descriptor.generationIdentityDigest});
 let stopped=false;const active=new Set();
 const check=()=>{assert(!stopped,'Private wallet referral resident stopped.');assert.equal(requireDevnetGenerationCustodyResident(custodyResident),owned);assert.equal(requireOwnedWalletReferralIdentityRepository(store),repository);generation.assertStoreBindings({store,rewardStore});};
 const current=async()=>{check();await custodyResident.assertCurrent();check();};
 const run=work=>{const operation=trackProcessOperation('wallet-referral-resident',()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 const prepare=value=>run(async()=>{
  const input=exact(value,['kind','origin','referralCode','referralSource']);assert.equal(input.origin,origin,'Approved Devnet wallet origin required.');
  await current();const result=await repository.prepare({...input,binding});await current();return result;
 });
 const redeem=value=>run(async()=>{
  const input=exact(value,['origin','input']);assert.equal(input.origin,origin,'Approved Devnet wallet origin required.');
  input.input=proofSnapshot(input.input);
  await current();const result=await repository.redeem({...input,binding});await current();return result;
 });
 const readUpline=value=>run(async()=>{
  const input=exact(value,['wallet','qualifiedAtMs']);
  await current();const proof=await repository.readUpline({...input,binding});await current();return proof;
 });
 const inspectUpline=proof=>{check();return repository.inspectUpline(proof);};
 const producer=Object.freeze({prepare,redeem,readUpline,inspectUpline,stop(){stopped=true;repository.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await repository.drain();}});
 producers.set(producer,Object.freeze({custodyResident,store,generation}));return producer;
}
