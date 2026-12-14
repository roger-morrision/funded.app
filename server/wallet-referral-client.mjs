// Actual isolated app reader -> identity-only resident. It cannot sign or send.
import assert from 'node:assert/strict';
import {requirePostgresStoreIdentity,requirePostgresStoreIsolation,assertPostgresStoreIsolationCurrent} from './postgres-store.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {identityData,walletIdentityPrepare,walletIdentityProof,walletIdentityChallenge,walletIdentityResult,walletIdentityDisplay,WALLET_IDENTITY_ORIGIN,WALLET_IDENTITY_PREFIX,WALLET_IDENTITY_BODY_LIMIT} from './wallet-referral-http-data.mjs';
import {readWalletIdentityToken} from './wallet-referral-token.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const clients=new WeakMap();
export function requireWalletReferralClient(client,{store}={}){
 const actual=clients.get(client);assert(actual,'Actual private wallet identity client required.');
 assert.equal(requirePostgresStoreIdentity(actual.store),actual.identity);actual.generation.assertStoreBindings({store:actual.store});
 if(store)assert.equal(requirePostgresStoreIdentity(store),actual.identity,'Identity client belongs to another app reader.');return client;
}
export function createWalletReferralClient(options){
 const {store,generation}=identityData(options,['store','generation']),identity=requirePostgresStoreIdentity(store),owned=requireDevnetGenerationAdmission(generation),isolation=requirePostgresStoreIsolation(store);
 assert(isolation.component==='app'&&owned.policy.version===3&&owned.policy.generation.cluster==='devnet','Actual isolated Devnet app reader required.');
 assert.equal(requirePostgresStoreIdentity(owned.store),identity);generation.assertStoreBindings({store});
 const env=owned.context.env,binding=Object.freeze({generationId:owned.policy.generation.generationId,generationIdentityDigest:generation.publicDescriptor().generationIdentityDigest});
 const target=new URL(env.FUNDED_WALLET_IDENTITY_URL||'');
 assert(['http:','https:'].includes(target.protocol)&&!target.username&&!target.password&&!target.search&&!target.hash&&target.pathname==='/','Pinned identity-only endpoint required.');
 assert(typeof env.FUNDED_WALLET_IDENTITY_TOKEN_FILE==='string','Separate identity authentication reference required.');
 const active=new Set();let stopped=false;
 const check=()=>{assert(!stopped,'Wallet identity client stopped.');assert.equal(requirePostgresStoreIdentity(store),identity);generation.assertStoreBindings({store});};
 async function current(){check();await generation.assertReleaseCurrent();await assertPostgresStoreIsolationCurrent(store);check();}
 async function request(kind,input){
  await current();const token=readWalletIdentityToken(env);check();
  const response=await fetch(new URL(WALLET_IDENTITY_PREFIX+kind,target),{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(input)});
  assert(response.ok,'Private identity request unavailable.');let length=0;const chunks=[];
  for await(const chunk of response.body){length+=chunk.byteLength;assert(length<=WALLET_IDENTITY_BODY_LIMIT,'Private identity response too large.');chunks.push(Buffer.from(chunk));}
  const data=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));await current();return data;
 }
 const run=(name,work)=>{const operation=trackProcessOperation('wallet-referral-client-'+name,()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 const client=Object.freeze({
  assertCurrent:()=>run('current',current),
  sessionContext(){check();return Object.freeze({version:3,...binding});},
  referralState(wallet){assert(typeof wallet==='string');return run('display',async()=>{await current();const state=await store.read();await current();return walletIdentityDisplay({registration:state.referrals?.wallets?.[wallet],attribution:state.referrals?.attributions?.[wallet]},wallet);});},
  prepare(value){const input=walletIdentityPrepare(value);return run('prepare',async()=>walletIdentityChallenge(await request('prepare',input),input));},
  redeem(value){const input=identityData(value,['origin','input']);assert.equal(input.origin,WALLET_IDENTITY_ORIGIN);input.input=walletIdentityProof(input.input);return run('redeem',async()=>walletIdentityResult(await request('redeem',input),{wallet:input.input.wallet,binding}));},
  stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);},
 });clients.set(client,{store,generation,identity});return client;
}
