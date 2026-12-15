import assert from 'node:assert/strict';
import {requireWalletReferralClient} from '../wallet-referral-client.mjs';
import {requireOwnedReferralAuth} from '../referral-auth.mjs';
import {WALLET_IDENTITY_ORIGIN} from '../wallet-referral-http-data.mjs';
import {cookieValue} from '../x-auth.mjs';
import {tradeReferralInput,privateTradeReferral} from '../custody-trade-referrals.mjs';
import {trackProcessOperation} from '../process-lifecycle.mjs';

const prefix='/api/trade-referrals/';
export function createSelectedTradeReferralRoutes({store,generation,walletReferralClient,referralAuth,body,respond}){
 let stopped=false;const active=new Set();
 const check=()=>{
  assert(!stopped);generation.assertStoreBindings({store});
  requireWalletReferralClient(walletReferralClient,{store});requireOwnedReferralAuth(referralAuth,{store,walletReferralClient});
  assert.equal(referralAuth.requiresWalletReferralIdentity(),true);
 };
 check();
 async function dispatch(req,res,url){
  const reply=(status,data)=>{res.setHeader('cache-control','no-store');respond(res,status,data);return true;};
  try{
   check();
   const path=url.pathname.slice(prefix.length),claim=/^claims\/([a-f0-9-]{36})\/([1-3])$/.exec(path);
   const action=claim?'claim':path;
   if(action==='claims'?req.method!=='GET'||url.searchParams.size!==1||!url.searchParams.has('wallet'):url.search||req.method!=='POST'||(!claim&&!['quote','record'].includes(action)))return reply(404,{error:'Not found.'});
   if((action!=='claims'||req.headers.origin)&&req.headers.origin!==WALLET_IDENTITY_ORIGIN)return reply(403,{error:'Use the app origin.'});
   const windowStart=Math.floor(Date.now()/60000)*60000;
   if(!await store.chargeRpcRate('trade-referrals:'+req.socket.remoteAddress,1,30,windowStart))return reply(429,{error:'Retry shortly.'});
   const token=cookieValue(req,'funded_referral_session'),session=await referralAuth.session(token);check();
   const signIn=()=>reply(401,{error:'Sign in with the trading wallet.'});
   if(!session?.wallet||!Number.isSafeInteger(session.expiresAt)||session.expiresAt<=Date.now())return signIn();
   const sameSession=async()=>{
    const current=await referralAuth.session(token);check();
    return current?.wallet===session.wallet&&current.expiresAt===session.expiresAt&&current.expiresAt>Date.now();
   };
   if(action==='claims'&&url.searchParams.get('wallet')!==session.wallet)return reply(403,{error:'This referral wallet differs.'});
   let input;
   try{
    const raw=action==='claims'?{}:await body(req);
    if(claim)assert(raw&&Object.getPrototypeOf(raw)===Object.prototype&&Object.keys(raw).every(key=>['walletSignedTransaction','resumeSignature'].includes(key)));
    input=tradeReferralInput(action,claim?{quoteId:claim[1],level:Number(claim[2]),...raw}:raw);
   }catch{return reply(400,{error:'Exact trade fields required.'});}
   if(action!=='claims'&&!await sameSession())return signIn();
   if(action==='quote'&&session.wallet!==input.trader)return reply(403,{error:'The trading wallet changed.'});
   const result=await privateTradeReferral({generation,store,action,trader:session.wallet,input});
   check();if(!await sameSession())return signIn();
   return reply(['verification-pending','awaiting-wallet-signature'].includes(result.status)?202:200,result);
  }catch(error){
   return reply([403,429].includes(error.status)?error.status:503,{error:'The original trading fee could not be verified.'});
  }
 }
 return Object.freeze({handle(req,res,url){
  if(!url.pathname.startsWith(prefix))return Promise.resolve(false);
  const request=trackProcessOperation('selected-trade-referral-route',()=>dispatch(req,res,url));
  active.add(request);void request.then(()=>active.delete(request),()=>active.delete(request));return request;
 },stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});
}
