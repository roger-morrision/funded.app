// Public owner claim surface. No amount, beneficiary or transaction plan can
// be specified by the caller. Each direct original covers one frozen source.
import assert from 'node:assert/strict';
import {requireWalletReferralClient} from '../wallet-referral-client.mjs';
import {requireOwnedReferralAuth} from '../referral-auth.mjs';
import {WALLET_IDENTITY_ORIGIN} from '../wallet-referral-http-data.mjs';
import {cookieValue} from '../x-auth.mjs';
import {requireOwnedCustodyResidentClient} from '../custody-resident-client.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from '../devnet-generation-admission.mjs';
import {directAdapter,directLedger,requireDirectFlags} from '../custody-standard-disbursement.mjs';
import {projectedStandardFunding} from '../custody-standard-funding.mjs';
import {deriveMintAutomationV3} from '../../mint-automation-v3.js';
import {walletSignatureRequest} from '../wallet-paid-claim.mjs';
import {trackProcessOperation} from '../process-lifecycle.mjs';

const pattern=/^\/api\/tokens\/([1-9A-HJ-NP-Za-km-z]{32,44})\/v3-(creator-wallet|referral)-(claim-batch|payout\/([1-9A-HJ-NP-Za-km-z]{64,88}))(?:\/([1-3]))?$/;
export function directClaimPath(pathname){
 const parts=pattern.exec(pathname);
 if(!parts||(parts[2]==='referral')!==Boolean(parts[5]))return null;
 return{mint:parts[1],category:parts[5]?'referral-'+parts[5]:'creator-wallet',signature:parts[4]};
}
export function createCustodyStandardClaims({store,generation,custodyClient,walletReferralClient,referralAuth,body,respond}){
 const {context,policy}=requireDevnetGenerationAdmission(generation),g=policy.generation;
 const active=new Set();let stopped=false;
 const check=()=>{
  assert(!stopped&&g.cluster==='devnet');generation.assertStoreBindings({store});
  requireOwnedCustodyResidentClient(custodyClient,{store,generation});
  requireWalletReferralClient(walletReferralClient,{store});
  requireOwnedReferralAuth(referralAuth,{store,walletReferralClient});
  assert(referralAuth.requiresWalletReferralIdentity());
 };
 check();
 async function dispatch(req,res,url,{mint,category,signature}){
  const reply=(status,data)=>{res.setHeader('cache-control','no-store');respond(res,status,data);return true;};
  try{
   check();
   if(url.search||req.headers.origin!==WALLET_IDENTITY_ORIGIN)return reply(403,{error:'Use the Devnet app origin.'});
   if(!await store.chargeRpcRate('standard-claim:'+req.socket.remoteAddress,1,30,Math.floor(Date.now()/60000)*60000))return reply(429,{error:'Retry shortly.'});
   const token=cookieValue(req,'funded_referral_session'),session=await referralAuth.session(token);
   if(!session?.wallet||!Number.isFinite(session.expiresAt)||session.expiresAt<=Date.now())return reply(401,{error:'Sign in with the earning wallet.'});
   const {wallet}=session;
   const current=async()=>{
    check();await generation.assertReleaseCurrent();
    const actual=await referralAuth.session(token);
    assert(actual?.wallet===wallet&&actual.expiresAt>Date.now()&&session.expiresAt>Date.now());check();
   };
   requireDirectFlags(context.env,category);
   const input=await body(req);
   if(!input||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).length&&
    (Reflect.ownKeys(input).length!==1||typeof Object.getOwnPropertyDescriptor(input,'walletSignedTransaction')?.value!=='string'
      ||!input.walletSignedTransaction||input.walletSignedTransaction.length>1800))return reply(400,{error:'Exact wallet claim fields required.'});
   await current();
   const binding=requireDevnetGenerationSourceIdentity(await generation.inspectSource({source:{kind:'protected-v3-launch',mint}}));
   assert(binding.generation===generation);
   const state=await store.read(),launch=state.launches[mint],eligible=[];
   for(const [id,s] of Object.entries(state.v3Settlements||{})){
    if(s?.mint!==mint||signature&&id!==signature||s.status!=='finalized')continue;
    const {ledger,id:key,level}=directLedger(category,id),row=state[ledger]?.[key];
    if(!signature&&row?.status==='finalized')continue;
    const owner=level?s.referralUpline?.[level-1]:launch.creatorWallet;
    const amount=level?s.allocationPlan?.protocol?.referralLamports?.[level-1]:s.allocationPlan?.creatorDirected?.walletLamports;
    if(owner!==wallet||!/^[1-9]\d*$/.test(amount))continue;
    const {descriptor:d}=projectedStandardFunding({g,binding,sourceHash:binding.sourceHash,env:context.env,launch,collection:state.collections[id],settlement:s,kind:category});
    assert(d.allocation.recipient===wallet&&d.collection.signature===id);
    eligible.push({collectionSignature:id,level,amount,ledger,key,row});
    if(eligible.length>1)break;
   }
   if(!eligible.length)return reply(403,{error:'No matching allocation for this earning wallet.'});
   if(eligible.length!==1)return reply(409,{error:'Claim each Standard collection individually.'});
   const {collectionSignature,level,amount,ledger,key,row}=eligible[0];
   const inputs={mint,category,collectionSignature},fixed={kind:directAdapter,inputs};
   const details={source:'standard-v3-claim',cluster:'devnet',mint,wallet,recipient:wallet,collectionSignature,collections:[collectionSignature],amount,amountLamports:amount,
    kind:level?'referral':'creator-wallet',...(level?{level}:{})};
   const prior=await custodyClient.inspectPreparation(fixed);await current();
   if(!prior){
    assert(!row&&!input.walletSignedTransaction);
    // A manual wallet claim cannot initiate an authority-funded setup. The
    // automatic worker initializes the exact recipients under its own gate.
    if(!await context.connection.getAccountInfo(deriveMintAutomationV3(g.deployment.programId,mint),'finalized'))
      return reply(409,{error:'The automatic payout destinations have not been initialized yet.'});
   }
   const prepared=(!prior||prior.originalOnly&&!input.walletSignedTransaction)?await custodyClient.prepare(fixed):prior,{preparationId}=prepared;
   assert(prepared.walletSigners.length===1&&prepared.walletSigners[0]===wallet);
   await current();
   let result=prior?await custodyClient.recoverPrepared({preparationId}):null;
   if(!result||result.status==='prepared'){
    assert(!prepared.originalOnly&&prepared.unsignedTransactionBase64);
    if(!input.walletSignedTransaction)return reply(202,walletSignatureRequest({...details,transaction:prepared.unsignedTransactionBase64,
     custodyMessageHash:prepared.messageHash,custodyPreparationId:preparationId,lastValidBlockHeight:prepared.lastValidBlockHeight}));
    await current();
    await custodyClient.submitDirectWallet({preparationId,walletTransactionBase64:input.walletSignedTransaction});
    await current();
    try{result=await custodyClient.executePrepared({preparationId});}
    catch(error){
     // The wallet partial is already durable. A lost HTTP acknowledgement
     // cannot issue a second approval or imply that the original failed.
     if(error.code!=='CUSTODY_RESIDENT_ORIGINAL_PENDING'||error.record?.messageHash!==prepared.messageHash)throw error;
     await current();
     return reply(202,{...details,status:'verification-pending',originalOnly:true,signature:error.record.signature||null});
    }
   }
   await current();
   if(result.terminalOutcome==='failed')return reply(409,{status:'failed',originalOnly:true,signature:result.signature});
   if(!result.originalArchived||!result.signature||result.terminalOutcome!=='succeeded')return reply(202,{...details,status:'verification-pending',originalOnly:true,signature:result.signature||null});
   const receipt=(await store.read())[ledger]?.[key];
   assert(receipt?.status==='finalized'&&receipt.custodyReservationId===result.reservationId&&receipt.slot===result.terminalSlot&&receipt.signature===result.signature
     &&receipt.amount===amount&&receipt.recipient===wallet&&receipt.mint===mint&&receipt.balanceDeltaVerified===true);
   return reply(200,{...details,status:'finalized',custodyPreparationId:preparationId,balanceDeltaVerified:true,signature:receipt.signature,feeLamports:receipt.feeLamports});
  }catch{return reply(503,{error:'The original Standard claim requires verification.',originalOnly:true,financialAdmission:false});}
 }
 return Object.freeze({handle(req,res,url){
  const parts=req.method==='POST'&&directClaimPath(url.pathname);
  if(!parts)return false;
  const task=trackProcessOperation('custody-owner-claim',()=>dispatch(req,res,url,parts));active.add(task);
  void task.then(()=>active.delete(task),()=>active.delete(task));return task;
 },stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});
}
