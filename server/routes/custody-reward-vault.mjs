// Creator access control only. Private custody independently admits the source,
// costs, reservation, signer and original; no session is a monetary capability.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {requireOwnedCustodyResidentClient} from '../custody-resident-client.mjs';
import {requireWalletReferralClient} from '../wallet-referral-client.mjs';
import {requireOwnedReferralAuth} from '../referral-auth.mjs';
import {requireDevnetGenerationAdmission} from '../devnet-generation-admission.mjs';
import {validateDevnetGenerationCustodyAPISelection} from '../devnet-generation-policy.mjs';
import {requirePostgresStoreIdentity,requirePostgresStoreIsolation} from '../postgres-store.mjs';
import {WALLET_IDENTITY_ORIGIN} from '../wallet-referral-http-data.mjs';
import {cookieValue} from '../x-auth.mjs';
import {trackProcessOperation} from '../process-lifecycle.mjs';

const prefix='/api/custody/reward-vault/',hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function exact(value,keys){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact fixed custody route data required.');
 const fields=Object.getOwnPropertyDescriptors(value);assert(Reflect.ownKeys(fields).length===keys.length&&keys.every(key=>fields[key]?.enumerable&&'value' in fields[key]),'Exact fixed custody route fields required.');
 return Object.fromEntries(keys.map(key=>[key,fields[key].value]));
}
export function createCustodyRewardVaultRoutes(options){
 const {store,generation,custodyClient,walletReferralClient,referralAuth,body,respond}=exact(options,['store','generation','custodyClient','walletReferralClient','referralAuth','body','respond']);
 requireOwnedCustodyResidentClient(custodyClient,{store,generation});requireWalletReferralClient(walletReferralClient,{store});requireOwnedReferralAuth(referralAuth,{store,walletReferralClient});
 const actual=requireDevnetGenerationAdmission(generation),identity=requirePostgresStoreIdentity(store),descriptor=generation.publicDescriptor(),binding=Object.freeze({version:1,generationId:descriptor.generationId,generationIdentityDigest:descriptor.generationIdentityDigest});
 assert(typeof body==='function'&&typeof respond==='function','Fixed route transport helpers required.');
 const active=new Set();let stopped=false;
 const check=()=>{
  assert(!stopped,'Fixed custody route stopped.');assert.equal(requirePostgresStoreIdentity(store),identity);
  assert.equal(requireDevnetGenerationAdmission(generation),actual);generation.assertStoreBindings({store});
  requireOwnedCustodyResidentClient(custodyClient,{store,generation});requireWalletReferralClient(walletReferralClient,{store});requireOwnedReferralAuth(referralAuth,{store,walletReferralClient});
  assert(actual.policy.version===3&&actual.policy.generation.cluster==='devnet'&&!actual.context.residentBootstrap&&!actual.context.custodyBootstrap&&!actual.context.priceBootstrap&&requirePostgresStoreIsolation(store).component==='app'&&validateDevnetGenerationCustodyAPISelection(actual.context.env),'Actual selected Devnet app reader required.');
  assert(referralAuth.requiresWalletReferralIdentity()===true,'Actual private wallet identity auth required.');
 };
 check();
 const current=async()=>{check();await generation.assertReleaseCurrent();check();};
 const reply=(res,status,value)=>{res.setHeader('cache-control','no-store');respond(res,status,value);return true;};
 const pending=res=>reply(res,503,{error:'The exact private preparation or original requires recovery.',originalOnly:true,financialAdmission:false});
 async function dispatch(req,res,url,action){
  try{
   check();
   if(req.method!=='POST'||url.search||!['prepare','execute','recover'].includes(action))return reply(res,404,{error:'Not found.'});
   if(req.headers.origin!==WALLET_IDENTITY_ORIGIN)return reply(res,403,{error:'Use wallet sign-in from the app origin.'});
   const input=exact(await body(req),action==='prepare'?['mint']:['mint','preparationId']);check();
   assert(typeof input.mint==='string'&&String(new PublicKey(input.mint))===input.mint,'Canonical fixed preparation mint required.');
   if(action!=='prepare')assert(hex(input.preparationId),'Exact retained preparation ID required.');
   await current();
   const session=await referralAuth.session(cookieValue(req,'funded_referral_session'));check();
   if(!session?.wallet)return reply(res,401,{error:'Sign in with the launch creator wallet.'});
   const state=await store.read();check();await current();
   const prepared=state.devnetGenerationLaunchPreparations?.[input.mint];
   if(!prepared||prepared.mint!==input.mint||prepared.creator!==session.wallet||prepared.kind!=='protected-v3-launch'||!same(prepared.binding,binding))return reply(res,403,{error:'This wallet does not own the current launch preparation.'});
   // The SQL view is immutable owner provenance for access control. The fixed
   // private producer still verifies the native-created source independently.
   const fixed={kind:'reward-vault',inputs:{mint:input.mint}};
   if(action==='prepare'){const result=await custodyClient.prepare(fixed);check();return reply(res,200,result);}
   const retained=await custodyClient.inspectPreparation(fixed);check();
   if(!retained||retained.preparationId!==input.preparationId)return pending(res);
   if(action==='execute'&&retained.status==='recovery-only'){
    const original=await custodyClient.recoverPrepared({preparationId:input.preparationId});check();
    return original.originalArchived===true&&['succeeded','failed','expired'].includes(original.terminalOutcome)?reply(res,200,original):pending(res);
   }
   const result=await custodyClient[action==='execute'?'executePrepared':'recoverPrepared']({preparationId:input.preparationId});check();return reply(res,200,result);
  }catch{return pending(res);}
 }
 return Object.freeze({
  handle(req,res,url){
   if(!url.pathname.startsWith(prefix))return Promise.resolve(false);
   const operation=trackProcessOperation('custody-reward-vault-route',()=>dispatch(req,res,url,url.pathname.slice(prefix.length)));active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;
  },
  stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);},
 });
}
