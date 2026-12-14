// Independently composable authenticated identity endpoints. No signing endpoint.
import assert from 'node:assert/strict';
import {timingSafeEqual} from 'node:crypto';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {assertDevnetGenerationResidentEffectiveConfig} from './devnet-generation-policy.mjs';
import {createWalletReferralResident} from './wallet-referral-resident.mjs';
import {identityData,walletIdentityPrepare,walletIdentityProof,WALLET_IDENTITY_PREFIX,WALLET_IDENTITY_BODY_LIMIT} from './wallet-referral-http-data.mjs';
import {readWalletIdentityToken} from './wallet-referral-token.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

export function createWalletReferralResidentHttp(options){
 const {custodyResident}=identityData(options,['custodyResident']),owned=requireDevnetGenerationCustodyResident(custodyResident);
 const producer=createWalletReferralResident({custodyResident}),env=requireDevnetGenerationAdmission(owned.generation).context.env;
 const active=new Set();let stopped=false;
 const reply=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
 async function dispatch(req,res){
  try{
   assert(!stopped,'Wallet identity HTTP stopped.');assert.equal(requireDevnetGenerationCustodyResident(custodyResident),owned);
   assertDevnetGenerationResidentEffectiveConfig(owned.policy,env);
   const expected=Buffer.from('Bearer '+readWalletIdentityToken(env)),header=req.headers.authorization;
   const given=Buffer.from(typeof header==='string'?header:'');
   if(given.length!==expected.length||!timingSafeEqual(given,expected))return reply(res,401,{error:'Unauthorized.'});
   if(req.method!=='POST'||![WALLET_IDENTITY_PREFIX+'prepare',WALLET_IDENTITY_PREFIX+'redeem'].includes(req.url))return reply(res,404,{error:'Not found.'});
   let length=0;const chunks=[];
   for await(const chunk of req){length+=Buffer.byteLength(chunk);if(length>WALLET_IDENTITY_BODY_LIMIT)return reply(res,413,{error:'Identity request too large.'});chunks.push(Buffer.from(chunk));}
   let input;
   try{input=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{return reply(res,400,{error:'Invalid identity request.'});}
   let request;
   try{
    if(req.url.endsWith('/prepare'))request=walletIdentityPrepare(input);
    else{request=identityData(input,['origin','input']);request.input=walletIdentityProof(request.input);}
   }catch{return reply(res,400,{error:'Invalid identity request.'});}
   assert(!stopped,'Wallet identity HTTP stopped.');
   const result=await(req.url.endsWith('/prepare')?producer.prepare(request):producer.redeem(request));
   assert(!stopped,'Wallet identity HTTP stopped.');return reply(res,200,result);
  }catch{return reply(res,503,{error:'Private wallet identity is unavailable.',financialAdmission:false});}
 }
 return Object.freeze({
  handle(req,res){
   if(typeof req.url!=='string'||!req.url.startsWith(WALLET_IDENTITY_PREFIX))return Promise.resolve(false);
   const operation=trackProcessOperation('wallet-referral-http',()=>dispatch(req,res));active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation.then(()=>true);
  },
  stop(){stopped=true;producer.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await producer.drain();},
 });
}
