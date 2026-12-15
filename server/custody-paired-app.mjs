// Public selected app only. Session and identity always belong to the actual
// app reader. A browser cannot nominate a wallet, an amount or a transport.
import assert from 'node:assert/strict';
import {requireWalletReferralClient} from './wallet-referral-client.mjs';
import {requireOwnedReferralAuth} from './referral-auth.mjs';
import {WALLET_IDENTITY_ORIGIN} from './wallet-referral-http-data.mjs';
import {cookieValue} from './x-auth.mjs';
import {requireOwnedCustodyResidentClient} from './custody-resident-client.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {pairedData,requirePairedFundingEnabled} from './custody-paired-source.mjs';
import {pairedPublicRequest,pairedInspectionScope} from './custody-paired-public-protocol.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const owners=new WeakMap(),handoffs=new WeakMap();
export function requireLivePairedSession(scope,latest){
 assert(latest?.wallet===scope.wallet&&latest.expiresAt===scope.expiresAt&&scope.expiresAt>Date.now(),
  'Paired wallet session changed or expired.');
}
export async function authorizePairedHandoff(cap,{store,generation,scope}){
 const saved=handoffs.get(cap);
 assert(saved&&saved.store===store&&saved.generation===generation,'Actual paired app session required.');
 assert.deepEqual(scope,saved.scope);
 await saved.current();
 assert(handoffs.get(cap)===saved);
}
export function requireCustodyPairedApp(app,{store}){
 const saved=owners.get(app);assert(saved&&saved.store===store,'Owned paired app required.');saved.check();return app;
}
export function createCustodyPairedApp(options){
 const {store,generation,custodyClient,walletReferralClient,referralAuth}=pairedData(options,
  ['store','generation','custodyClient','walletReferralClient','referralAuth']);
 const {context,policy}=requireDevnetGenerationAdmission(generation),g=policy.generation;
 const active=new Set();let stopped=false;
 function check(){
  assert(!stopped&&g.cluster==='devnet');generation.assertStoreBindings({store});
  requireOwnedCustodyResidentClient(custodyClient,{store,generation});
  requireWalletReferralClient(walletReferralClient,{store});
  requireOwnedReferralAuth(referralAuth,{store,walletReferralClient});
  assert(referralAuth.requiresWalletReferralIdentity());
 }
 function enabled(kind){
  check();try{requirePairedFundingEnabled(context.env,kind);return true;}catch{return false;}
 }
 async function dispatch(req,url,{mint,kind,input,wallet:expectedWallet}){
  const refused=(status,error)=>({status,body:{error,originalOnly:true,financialAdmission:false}});
  try{
   check();
   if(req.method!=='POST'||url.search||req.headers.origin!==WALLET_IDENTITY_ORIGIN)return refused(403,'Use the Devnet app origin.');
   if(!enabled(kind))return refused(503,'Pair-token claims are unavailable.');
   if(!await store.chargeRpcRate('paired-claim:'+req.socket.remoteAddress,1,60,Math.floor(Date.now()/60000)*60000))return refused(429,'Retry shortly.');
   let request;
   try{request=pairedPublicRequest(input);}catch{return refused(400,'The pair-token request changed.');}
   const token=cookieValue(req,'funded_referral_session'),session=await referralAuth.session(token);
   if(!session?.wallet||session.wallet!==expectedWallet||!Number.isSafeInteger(session.expiresAt)||session.expiresAt<=Date.now())return refused(401,'Sign in with the earning wallet.');
   const {wallet,expiresAt}=session,{generationId,generationIdentityDigest}=generation.publicDescriptor();
   const current=async()=>{
    check();await generation.assertReleaseCurrent();
    const latest=await referralAuth.session(token);
    requireLivePairedSession(session,latest);assert(enabled(kind));
   };
   const {preparationId,intentId,messageHash}=request;
   if(request.action!=='prepare'&&request.generationId!==generationId)return refused(409,'The saved claim belongs to a different generation.');
   const scope=pairedInspectionScope({schemaVersion:1,wallet,mint,kind,expiresAt,generationId,generationIdentityDigest,
    original:request.action==='prepare'?null:{preparationId,intentId,messageHash}},generation.publicDescriptor());
   await current();
   const handoff=Object.freeze({});handoffs.set(handoff,{store,generation,scope,current});
   try{
    const inspection=await custodyClient.inspectPairedFunding({scope,handoff});
    await current();
    const results=await custodyClient.performPairedFunding({inspection,request});
    await current();
    return{status:200,body:{schemaVersion:1,mode:'paired-private-v1',generationId,wallet,mint,kind,results,financialAdmission:false}};
   }finally{handoffs.delete(handoff);}
  }catch{return refused(503,'Check the original pair-token claim before continuing.');}
 }
 check();
 const app=Object.freeze({enabled,dispatch(...args){
  const op=trackProcessOperation('app-paired-funding',()=>dispatch(...args));active.add(op);
  void op.then(()=>active.delete(op),()=>active.delete(op));return op;
 },stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});
 owners.set(app,{store,check});return app;
}
