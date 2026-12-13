import{getQaSourceActorFacade,requireQaSourceActorFacade}from'./devnet-qa-source-actors-v4.mjs';
import{reconcileQaExistingAutomation}from'./devnet-qa-direct-actor-gate-v4.mjs';
import {PublicKey,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {buildInitializeMintAutomationV3,verifyMintAutomationV3} from '../mint-automation-v3.js';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {signTransaction} from './transaction-signing.mjs';
import {submitCreatorSettlement,creatorSettlementRetryState} from './creator-settlement-transaction.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
const bucket='v3MintAutomationInitializations';
export async function boundedClaimWork(work,timeoutMs){
 let timer;const error=Object.assign(Error('Claim preparation timed out. Retry shortly.'),{code:'V3_CLAIM_DEADLINE'});
 if(!Number.isFinite(timeoutMs)||timeoutMs<=0)throw error;
 try{return await Promise.race([trackProcessOperation('claim-preparation',()=>Promise.resolve().then(work)),new Promise((_,reject)=>{timer=setTimeout(()=>reject(error),Math.max(1,timeoutMs));})]);}
 finally{clearTimeout(timer);}
}
// Account initialization has its own durable signature. It can never be
// mistaken for a payout receipt or replaced while the outcome is ambiguous.
export async function ensureJournaledClaimAutomation({store,connection,authority,input,read,run,authorize,
 submit=submitCreatorSettlement,retryState=creatorSettlementRetryState,submissionTimeoutMs=8000,qaSourceActors=getQaSourceActorFacade()}){
 if(qaSourceActors){requireQaSourceActorFacade(qaSourceActors);if(String(input.mint)===qaSourceActors.mint)return reconcileQaExistingAutomation({facade:qaSourceActors,input,authority,read});}
 const built=buildInitializeMintAutomationV3({...input,authority:authority.publicKey});
 const intent={cluster:'devnet',programId:String(new PublicKey(input.programId)),mint:String(new PublicKey(input.mint)),
  authority:String(authority.publicKey),creator:String(new PublicKey(input.creator)),policy:String(new PublicKey(input.policy)),
  recipients:input.recipients.map(value=>String(new PublicKey(value||PublicKey.default)))};
 const intentHash=allocationAuditHash(intent),key=intent.mint;
 const observed=await read(({connection})=>connection.getAccountInfo(built.automation,'finalized'));
 if(observed){
  if(!verifyMintAutomationV3(observed,input))throw Error('Immutable payout automation destinations differ.');
  const saved=(await store.read())[bucket]?.[key];
  if(saved){if(saved.intentHash!==intentHash||allocationAuditHash(saved.intent)!==intentHash)throw Error('Saved payout setup intent differs.');
   await store.update(state=>{const row=state[bucket]?.[key];if(row?.intentHash===intentHash&&row.signature===saved.signature){state[bucket][key]={...row,status:'account-ready',accountFinalized:true,verifiedAt:new Date().toISOString()};}});}
  return{ready:true};
 }
 let existing=(await store.read())[bucket]?.[key];
 if(existing&&(existing.intentHash!==intentHash||allocationAuditHash(existing.intent)!==intentHash))throw Error('Saved payout setup intent differs.');
 const pending=row=>({ready:false,initializationSignature:row.signature});
 if(existing?.signature){
  const retry=await read(({connection})=>retryState({connection,signatures:[existing.signature],blockhash:existing.blockhash,
   receiptAddress:String(built.automation),lastValidBlockHeight:existing.lastValidBlockHeight}));
  if(!retry.retry)return pending(existing);
 }
 const latest=await read(({connection})=>connection.getLatestBlockhash('finalized'));
 const transaction=new Transaction({feePayer:authority.publicKey,recentBlockhash:latest.blockhash}).add(built.instruction);
 await run(()=>signTransaction(transaction,[authority],{mode:'partial'}));
 const signature=bs58.encode(transaction.signature),signedTransaction=transaction.serialize().toString('base64');
 const locked=await store.update(state=>{
  if(!authorize(state))return false;
  const current=state[bucket]?.[key];
  if(current?.signature!==existing?.signature||current?.status==='account-ready')return false;
  (state[bucket]||={})[key]={intent,intentHash,status:'verification-pending',signature,signedTransaction,
   blockhash:latest.blockhash,lastValidBlockHeight:latest.lastValidBlockHeight,receiptAddress:String(built.automation),startedAt:new Date().toISOString()};
  return true;
 });
 if(!locked)return{ready:false};
 try{
  await run(()=>submit({connection,transaction,authority,automatic:true,waitForFinalization:false,
   timeoutMs:typeof submissionTimeoutMs==='function'?submissionTimeoutMs():submissionTimeoutMs}));
 }catch{return pending({signature});}
 // Finalized immutable account identity is initialization proof only.
 const account=await read(({connection})=>connection.getAccountInfo(built.automation,'finalized'));
 if(!account)return pending({signature});
 if(!verifyMintAutomationV3(account,input))throw Error('Finalized payout setup destinations differ.');
 await store.update(state=>{const row=state[bucket]?.[key];if(row?.signature===signature){state[bucket][key]={...row,status:'account-ready',accountFinalized:true,verifiedAt:new Date().toISOString()};}});
 return{ready:true};
}
