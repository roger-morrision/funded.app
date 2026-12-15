import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {requirePostgresStoreIdentity} from './postgres-store.mjs';
import {requirePairedLiveCosts} from './paired-claim-costs.mjs';
import {createPairedClaimJournal} from './paired-claim-journal.mjs';
import {createPairedClaimTransport} from './paired-claim-transport.mjs';
import {buildPairedClaimTransaction,requirePairedClaimOriginal,pairedClaimDigest} from './paired-claim-intent.mjs';
import {requireDevnetGenerationAdmission,assertDevnetGenerationSourcePermit} from './devnet-generation-admission.mjs';
import {requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {requireDevnetGenerationPolicy,devnetGenerationDigests} from './devnet-generation-policy.mjs';
import {readPairedClaimPreparations,readPairedClaimPhaseBefore} from './paired-claim-preparation.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

export function requirePairedClaimSession({session,wallet,now=Date.now()}){
 assert(session&&typeof session.wallet==='string'&&Number.isFinite(session.expiresAt)&&session.expiresAt>now,'The wallet session is missing or expired.');
 assert(new PublicKey(session.wallet).toBase58()===session.wallet&&PublicKey.isOnCurve(new PublicKey(session.wallet).toBytes()),'The wallet session is invalid.');
 if(wallet!==undefined)assert.equal(session.wallet,wallet,'The receiving wallet differs from this session.');return session.wallet;
}
const unavailable=(row,code='PAIRED_SOURCE_ADMISSION_UNAVAILABLE')=>({status:'execution-unavailable',code,error:'Pair-token claims are unavailable right now.',financialAdmission:false,
 ...(row?{intentId:row.intentId,intendedAmountUnits:row.intent.amountUnits,quoteMint:row.intent.quoteMint,decimals:row.intent.decimals}:{})});
const pending=row=>({status:'verification-pending',intentId:row.intentId,intendedAmountUnits:row.intent.amountUnits,quoteMint:row.intent.quoteMint,decimals:row.intent.decimals,financialAdmission:false});
const serviceOwners=new WeakMap();
export function requireOwnedPairedClaimService(service,{store}={}){
 const owned=serviceOwners.get(service);assert(owned,'An actual owned paired claim service is required.');
 const identity=requirePostgresStoreIdentity(owned.store);if(store)assert.equal(identity,requirePostgresStoreIdentity(store),'Paired service store differs.');return service;
}

export function createPairedClaimService({store,connection,generation=null,policy=null,rewardStore,authority,operationsRecipient}){
 requirePostgresStoreIdentity(store);const journal=createPairedClaimJournal({store,connection}),transport=createPairedClaimTransport({store,connection,generation,rewardStore,authority});
 let stopped=false;const active=new Set(),check=()=>{requirePostgresStoreIdentity(store);assert(!stopped,'Paired service admission stopped.');};
 const run=(name,work)=>{const pending=trackProcessOperation('paired-service-'+name,work);active.add(pending);void pending.then(()=>active.delete(pending),()=>active.delete(pending));return pending;};
 async function readScoped({session,generationId,intentId}){
  const wallet=requirePairedClaimSession({session}),row=await journal.readIntent({generationId,intentId});assert(row,'The saved pair-token claim is unavailable.');
  requirePairedClaimSession({session,wallet:row.intent.wallet});assert.equal(wallet,row.intent.wallet);return row;
 }
 async function approval(row){
  check();
  requireDevnetGenerationAdmission(generation);generation.assertStoreBindings({store,...(rewardStore?{rewardStore}:{})});await generation.assertReleaseCurrent();
  const phase='funding',request={source:{kind:'protected-v3-launch',mint:row.intent.mint},operation:'paired-claim-sign',intentId:row.intentId,intentHash:row.intentHash,phase,messageHash:row.phases.funding.messageHash};
  const permit=await generation.requireSource(request);await assertDevnetGenerationSourcePermit({generation,permit,...request,store,...(rewardStore?{rewardStore}:{})});check();
  const before=row.phases.funding.before;
  requirePairedLiveCosts({intent:row.intent,phase,before});
  const transaction=buildPairedClaimTransaction({intent:row.intent,phase,before});assert.equal(pairedClaimDigest(transaction.serializeMessage()),row.phases.funding.messageHash);
  return{status:'awaiting-wallet-signature',pairedClaimOriginal:true,cluster:'devnet',generationId:row.generationId,mint:row.intent.mint,kind:row.intent.kind,wallet:row.intent.wallet,
   claimIntentIds:[row.intentId],intentId:row.intentId,financialAdmission:false,transactions:[{intentId:row.intentId,phase,pairedClaimOriginal:true,blockhash:before.blockhash,
   lastValidBlockHeight:before.lastValidBlockHeight,transactionBase64:transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')}]};
 }
 async function fresh(p,wallet){
  check();requireDevnetGenerationAdmission(generation);requireDevnetGenerationPolicy(policy);generation.assertStoreBindings({store,...(rewardStore?{rewardStore}:{})});
  const source={kind:'protected-v3-launch',mint:p.mint},identity=await generation.inspectSource({source}),scope=requireDevnetGenerationSourceIdentity(identity);check();
  assert.equal(scope.generation,generation);assert.deepEqual(scope.source,source);assert.equal(scope.generationIdentityDigest,devnetGenerationDigests(policy).generationIdentityDigest);
  const g=policy.generation;if(p.generationId!==undefined)assert.equal(p.generationId,g.generationId);assert(scope.nativeSlot>=g.baseline.slot);
  await generation.assertReleaseCurrent();const state=await store.read();check();const launch=state.launches?.[p.mint];assert(launch,'Recorded launch required.');
  const read=await readPairedClaimPreparations({connection,generation:{generationId:g.generationId,cluster:g.cluster,genesisHash:g.genesisHash,...g.deployment,baselineSlot:g.baseline.slot},launch,state,wallet,kind:p.kind,operationsRecipient});
  await generation.assertReleaseCurrent();check();const rows=[];
  for(const prepared of read.intents){check();rows.push(await journal.reserveIntent(prepared));}return rows;
 }
 async function fundingReady(row){
  if(row.phases.funding)return row;
  // A finalized dependency created by a sibling category is authenticated by
  // the canonical reader; it does not obtain a second setup signing ticket.
  let before;try{before=await readPairedClaimPhaseBefore({connection,intent:row.intent,phase:'funding'});}catch{
   if(!row.phases.automation)return row;
   const setup=await transport.execute({generationId:row.generationId,intentId:row.intentId,phase:'automation'});if(setup.status!=='verified')return row;
   row=await journal.readIntent(row);before=await readPairedClaimPhaseBefore({connection,intent:row.intent,phase:'funding'});
  }
  check();return journal.reserveIntent({intent:row.intent,intentHash:row.intentHash,expectedRevision:row.revision,preparation:{phase:'funding',before}});
 }
 async function prepare(p){
  check();const wallet=requirePairedClaimSession({session:p.session});assert(['creator','referral'].includes(p.kind),'Use the dedicated X claim service.');
  assert(typeof p.mint==='string'&&new PublicKey(p.mint).toBase58()===p.mint);requirePostgresStoreIdentity(store);
  const generationId=p.generationId??(generation?(requireDevnetGenerationAdmission(generation),generation.publicDescriptor().generationId):undefined);
  let selected=generationId?(await journal.readWalletSummary({generationId,wallet,xUserId:null})).filter(r=>r.mint===p.mint&&r.kind===p.kind&&!['paid','failed','expired'].includes(r.status)):[];
  // Source-native preparation is separate from the ordinary display listing.
  // An empty/unavailable execution context never means zero earned entitlement.
  if(!selected.length){
   try{selected=await fresh({...p,generationId},wallet);}catch(error){if(error.status===503||error.code==='ERR_ASSERTION'||error.code==='DEVNET_GENERATION_ADAPTER_UNSUPPORTED')return unavailable(null,'PAIRED_NATIVE_PREPARATION_UNAVAILABLE');throw error;}
   if(!selected.length)return{status:'not-claimable',financialAdmission:false};
  }
  const results=[];
  for(const summary of selected){
   let row=await readScoped({...p,generationId:summary.generationId||generationId,intentId:summary.intentId});
   if(!row.phases.funding){try{row=await fundingReady(row);}catch(error){if(error.status===503||error.code==='ERR_ASSERTION'||error.code==='DEVNET_GENERATION_ADAPTER_UNSUPPORTED'){results.push(unavailable(row));continue;}throw error;}}
   const funding=row.phases.funding;if(!funding){results.push(pending(row));continue;}
   if(funding.signing||funding.original||funding.proof){results.push(await transport.reconcile({generationId:row.generationId,intentId:row.intentId,phase:'funding'}));continue;}
   if(funding.walletApproval){try{results.push(await transport.execute({generationId:row.generationId,intentId:row.intentId,phase:'funding'}));}catch{results.push(unavailable(row));}continue;}
   try{results.push(await approval(row));}catch(error){
    if(error.code==='DEVNET_GENERATION_ADAPTER_UNSUPPORTED'||error.code==='ERR_ASSERTION')results.push(unavailable(row));else throw error;
   }
  }
  if(results.length===1)return results[0];
  const paidUnits=results.filter(r=>r.status==='paid').reduce((n,r)=>n+BigInt(r.amountUnits),0n);
  return{status:results.some(r=>r.status==='awaiting-wallet-signature')?'awaiting-wallet-signature':results.every(r=>r.status==='paid')?'paid':results.some(r=>r.status==='paid')?'partial':results.some(r=>r.status==='execution-unavailable')?'execution-unavailable':'verification-pending',results,
   pairedClaimOriginal:true,cluster:'devnet',generationId,mint:p.mint,kind:p.kind,wallet,claimIntentIds:results.map(r=>r.intentId),
   ...(paidUnits>0n?{amountUnits:String(paidUnits),quoteMint:results.find(r=>r.status==='paid').quoteMint,decimals:results.find(r=>r.status==='paid').decimals}:{}),
   transactions:results.flatMap(r=>r.transactions||[]),financialAdmission:false};
 }
 async function submit(p){
  check();requirePairedClaimSession({session:p.session});assert(Array.isArray(p.approvedTransactions)&&p.approvedTransactions.length>0&&p.approvedTransactions.length<=3,'Select saved pair-token approvals.');
  const rows=[];
  // Resolve all wallet scopes before executing any sibling level.
  for(const item of p.approvedTransactions){
   assert(item&&item.phase==='funding'&&typeof item.transactionBase64==='string','A saved funding approval is required.');
   const row=await readScoped({...p,intentId:item.intentId||p.intentId});assert(['creator','referral'].includes(row.intent.kind),'Use the dedicated X claim service.');
   if(p.mint!==undefined)assert.equal(row.intent.mint,p.mint,'The claim belongs to another coin.');if(p.kind!==undefined)assert.equal(row.intent.kind,p.kind,'The claim belongs to another reward.');
   assert(row.phases.funding,'Saved funding preparation is required.');
   requirePairedClaimOriginal({intent:row.intent,phase:'funding',before:row.phases.funding.before,original:{transactionBase64:item.transactionBase64}});
   assert(!rows.some(r=>r.row.intentId===row.intentId),'Duplicate paired approval intent.');rows.push({row,item});
  }
  if(p.pairedClaimIntentIds!==undefined){
   assert(Array.isArray(p.pairedClaimIntentIds)&&p.pairedClaimIntentIds.length<=3&&new Set(p.pairedClaimIntentIds).size===p.pairedClaimIntentIds.length,'Saved claim identities changed.');
   for(const intentId of p.pairedClaimIntentIds)if(!rows.some(r=>r.row.intentId===intentId)){
    const row=await readScoped({...p,intentId});assert(['creator','referral'].includes(row.intent.kind)&&row.phases.funding,'Saved paired funding required.');
    if(p.mint!==undefined)assert.equal(row.intent.mint,p.mint);if(p.kind!==undefined)assert.equal(row.intent.kind,p.kind);rows.push({row,item:null});
   }
  }
  const asset=rows[0].row.intent.quoteMint,mint=rows[0].row.intent.mint;assert(rows.every(r=>r.row.intent.quoteMint===asset&&r.row.intent.mint===mint),'Separate each coin and quote asset.');
  const results=[];
  for(const {row,item}of rows){
   if(!item&&!row.phases.funding.original&&!row.phases.funding.walletApproval){results.push(unavailable(row));continue;}
   try{results.push(await transport.execute({generationId:row.generationId,intentId:row.intentId,phase:'funding',walletApproval:item?.transactionBase64}));}
   catch(error){results.push({...pending(row),code:typeof error.code==='string'?error.code:'PAIRED_CLAIM_PENDING',error:'This pair-token claim could not be confirmed yet.'});}
  }
  const paid=results.filter(r=>r.status==='paid'),amount=paid.reduce((n,r)=>n+BigInt(r.amountUnits),0n);
  return{status:paid.length===results.length?'paid':paid.length?'partial':'verification-pending',...(paid.length?{amountUnits:String(amount)}:{}),quoteMint:asset,decimals:rows[0].row.intent.decimals,results,financialAdmission:false};
 }
 const service=Object.freeze({prepare:p=>run('prepare',()=>prepare(p)),submit:p=>run('submit',()=>submit(p)),
  // Readiness cannot be inferred from an environment flag or journal alone.
  executionCapabilities:()=>Object.freeze({creator:false,referral:false,x:false}),
  stop(){stopped=true;transport.stop();journal.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await transport.drain();await journal.drain();}});
 serviceOwners.set(service,{store});return service;
}
