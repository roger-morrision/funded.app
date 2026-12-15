// Creator access only. Private promotion producers independently admit original
// message, quotes, native costs and capacity; a browser session is no such grant.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {postPromotionLaunch,promotionLaunchActions,promotionLaunchInput} from '../custody-launch-promotion-client.mjs';
import {requireOwnedCustodyResidentClient} from '../custody-resident-client.mjs';
import {requireWalletReferralClient} from '../wallet-referral-client.mjs';
import {requireOwnedReferralAuth} from '../referral-auth.mjs';
import {requireDevnetGenerationAdmission} from '../devnet-generation-admission.mjs';
import {validateDevnetGenerationCustodyAPISelection} from '../devnet-generation-policy.mjs';
import {requirePostgresStoreIdentity,requirePostgresStoreIsolation} from '../postgres-store.mjs';
import {launchServiceExact as exact} from '../custody-launch-service-quote.mjs';
import {WALLET_IDENTITY_ORIGIN} from '../wallet-referral-http-data.mjs';
import {cookieValue} from '../x-auth.mjs';
import {trackProcessOperation} from '../process-lifecycle.mjs';

const prefix='/api/custody/promotion-launch/',accesses=new WeakMap(),handoffs=new WeakMap();
function match(saved,pins){
 const p=exact(pins,['generation','store','action','input']);
 assert(p.generation===saved.generation&&p.store===saved.store&&p.action===saved.action&&same(p.input,saved.input),'Promotion access owner/action/input differs.');
 saved.check();assert(cookieValue(saved.req,'funded_referral_session')===saved.cookie,'Promotion request session cookie changed.');
}
function liveSession(session,wallet){assert(session?.wallet===wallet&&Number.isSafeInteger(session.expiresAt)&&session.expiresAt>Date.now(),'Current unexpired creator wallet session required.');}
export async function requirePromotionLaunchAccess(access,pins){
 const saved=accesses.get(access);assert(saved&&!saved.used,'Actual private one-use promotion access required.');saved.used=true;match(saved,pins);
 // This actual identity RPC/SQL session check is the final await before the
 // client's synchronous one-use handoff consumption and fixed private fetch.
 const session=await saved.referralAuth.session(saved.cookie);match(saved,pins);liveSession(session,saved.wallet);
 const handoff=Object.freeze({});handoffs.set(handoff,{...saved,expiresAt:session.expiresAt});return handoff;
}
export function consumePromotionLaunchHandoff(handoff,pins){
 const saved=handoffs.get(handoff);handoffs.delete(handoff);assert(saved,'Actual private unused promotion session handoff required.');
 match(saved,pins);assert(Number.isSafeInteger(saved.expiresAt)&&saved.expiresAt>Date.now(),'Promotion session expired before private dispatch.');
}
export function createCustodyPromotionLaunchRoutes(options){
 const {store,generation,custodyClient,walletReferralClient,referralAuth,body,respond}=exact(options,['store','generation','custodyClient','walletReferralClient','referralAuth','body','respond']);
 const actual=requireDevnetGenerationAdmission(generation),identity=requirePostgresStoreIdentity(store),descriptor=generation.publicDescriptor();
 const binding=Object.freeze({version:1,generationId:descriptor.generationId,generationIdentityDigest:descriptor.generationIdentityDigest});
 assert(typeof body==='function'&&typeof respond==='function','Fixed promotion route transport helpers required.');let stopped=false;const active=new Set();
 const check=()=>{
  assert(!stopped,'Promotion launch routes stopped.');assert.equal(requireDevnetGenerationAdmission(generation),actual);assert.equal(requirePostgresStoreIdentity(store),identity);generation.assertStoreBindings({store});
  assert(actual.policy.version===3&&actual.policy.generation.cluster==='devnet'&&actual.context.env.FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED==='true'
   &&!actual.context.custodyBootstrap&&!actual.context.residentBootstrap&&!actual.context.priceBootstrap&&requirePostgresStoreIsolation(store).component==='app'&&validateDevnetGenerationCustodyAPISelection(actual.context.env),'Actual selected optional promotion app reader required.');
  requireOwnedCustodyResidentClient(custodyClient,{store,generation});requireWalletReferralClient(walletReferralClient,{store});requireOwnedReferralAuth(referralAuth,{store,walletReferralClient});
  assert(referralAuth.requiresWalletReferralIdentity()===true,'Actual private wallet identity auth required.');
 };check();
 const current=async()=>{check();await generation.assertReleaseCurrent();check();};
 const reply=(res,status,value)=>{res.setHeader('cache-control','no-store');respond(res,status,value);return true;};
 const pending=res=>reply(res,503,{error:'The exact private promotion preparation or original requires recovery.',originalOnly:true,financialAdmission:false});
 async function dispatch(req,res,url,action){
  try{
   check();if(req.method!=='POST'||url.search||!promotionLaunchActions.includes(action))return reply(res,404,{error:'Not found.'});
   if(req.headers.origin!==WALLET_IDENTITY_ORIGIN)return reply(res,403,{error:'Use wallet sign-in from the app origin.'});
   const input=promotionLaunchInput(action,await body(req));check();
   // Only exact cryptographic contributions may append after session loss.
   // The private archive has no fresh quote, signer or transport authority.
   if(action==='archive')return reply(res,200,await postPromotionLaunch({generation,store,action,input,access:null}));
   await current();const cookie=cookieValue(req,'funded_referral_session'),session=await referralAuth.session(cookie);check();
   if(!session?.wallet||!Number.isSafeInteger(session.expiresAt)||session.expiresAt<=Date.now())return reply(res,401,{error:'Sign in with the launch creator wallet.'});
   if(action!=='config'){
    const state=await store.read();check();await current();const prepared=state.devnetGenerationLaunchPreparations?.[input.mint];
    if(!prepared||prepared.mint!==input.mint||prepared.creator!==session.wallet||prepared.kind!=='protected-v3-launch'||!same(prepared.binding,binding))return reply(res,403,{error:'This wallet does not own the current launch preparation.'});
    if(action==='prepare')assert(input.preparationId===prepared.id&&input.registration.creatorWallet===session.wallet,'Exact owned signed metadata preparation required.');
   }
   const access=Object.freeze({});accesses.set(access,{generation,store,action,input,req,cookie,wallet:session.wallet,referralAuth,check,used:false});
   let value;try{value=await postPromotionLaunch({generation,store,action,input,access});}finally{accesses.delete(access);}check();
   assert(cookieValue(req,'funded_referral_session')===cookie,'Promotion request cookie changed after private response.');
   const latest=await referralAuth.session(cookie);check();liveSession(latest,session.wallet);
   assert(cookieValue(req,'funded_referral_session')===cookie,'Promotion request cookie changed during final identity read.');
   if(action==='quote')assert(value.serviceQuote.payer===session.wallet&&value.promotionQuote.payer===session.wallet);
   if(value.walletSigners)assert(value.walletSigners[0]===session.wallet);
   if(action==='construct'||action==='inspect'){
    if(value.registration)assert(value.registration.creatorWallet===session.wallet);
    if(value.creator)assert(value.creator===session.wallet);
   }
   return reply(res,200,value);
  }catch{return pending(res);}
 }
 return Object.freeze({handle(req,res,url){
  if(!url.pathname.startsWith(prefix)&&url.pathname!==prefix.slice(0,-1))return Promise.resolve(false);
  const operation=trackProcessOperation('custody-promotion-launch-route',()=>dispatch(req,res,url,url.pathname.slice(prefix.length)));active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;
 },stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});
}
