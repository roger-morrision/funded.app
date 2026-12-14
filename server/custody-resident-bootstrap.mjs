// Fixed dependency composition for the dedicated resident entry point. No
// caller store, FILE constructor, RPC factory, key loader or inline writer URL.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Connection} from '@solana/web3.js';
import {devnetGenerationEnvironmentData,loadDevnetGenerationPolicy,requireDevnetGenerationIsolation,assertDevnetGenerationResidentEffectiveConfig} from './devnet-generation-policy.mjs';
import {validateDevnetGenerationResidentSelection,initializeDevnetGenerationResident} from './devnet-generation-resident.mjs';
import {initializeDevnetGenerationCustodyResident,requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {createPostgresStore} from './postgres-store.mjs';
import {createAutomaticRewardStore,drainAutomaticRewardTransactions} from './automatic-reward-store.mjs';
import {rewardLedgerPath} from './reward-ledger-path.mjs';

export async function initializeCustodyResidentRuntime(options={}){
 assert(options&&Object.getPrototypeOf(options)===Object.prototype,'Exact resident runtime input required.');const fields=Object.getOwnPropertyDescriptors(options);
 assert(Reflect.ownKeys(fields).every(k=>k==='env'&&fields[k].enumerable&&'value' in fields[k]),'Exact resident runtime data fields required.');
 const env=devnetGenerationEnvironmentData(fields.env?.value??process.env);assert(validateDevnetGenerationResidentSelection(env),'Actual Devnet resident selection required.');
 let reader,owner;
 try{
  const policy=await loadDevnetGenerationPolicy({env});requireDevnetGenerationIsolation(policy);assertDevnetGenerationResidentEffectiveConfig(policy,env);
  assert(typeof env.DATABASE_URL==='string'&&env.DATABASE_URL.length>0&&typeof env.SOLANA_RPC_URL==='string'&&env.SOLANA_RPC_URL.length>0,'Pinned reader and native RPC configuration required.');
  const rpc=new URL(env.SOLANA_RPC_URL);assert(['http:','https:'].includes(rpc.protocol)&&!rpc.username&&!rpc.password&&!rpc.hash,'Pinned native RPC configuration invalid.');
  const path=rewardLedgerPath(env);assert.equal(createHash('sha256').update(path).digest('hex'),policy.generation.storage.rewardFilePathSha256,'Pinned resident FILE path differs.');
  reader=createPostgresStore(env.DATABASE_URL,{policy,env});await reader.health();
  const rewardStore=createAutomaticRewardStore(path),connection=new Connection(env.SOLANA_RPC_URL,'finalized');
  const parent=await initializeDevnetGenerationResident({env,policy,store:reader,rewardStore,connection});owner=await initializeDevnetGenerationCustodyResident({resident:parent});
  let closed=false;
  return Object.freeze({custodyResident:owner,async close(){if(closed)return;await drainAutomaticRewardTransactions();await requireDevnetGenerationCustodyResident(owner).store.close();await reader.close();closed=true;}});
 }catch{
  if(owner)await requireDevnetGenerationCustodyResident(owner).store.close().catch(()=>{});if(reader)await reader.close().catch(()=>{});
  throw Object.assign(new Error('Actual isolated resident dependency bootstrap is unavailable.'),{status:503,code:'CUSTODY_RESIDENT_BOOTSTRAP_UNAVAILABLE'});
 }
}
