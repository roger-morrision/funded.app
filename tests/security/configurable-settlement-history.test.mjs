import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {Keypair,Transaction} from '@solana/web3.js';
import {loadV3SettlementPosition} from '../../server/v3-settlement-position.mjs';
import {buildV3PolicySettlement} from '../../server/v3-policy-builders.mjs';
import {deriveAgencyPolicyV3} from '../../agency-mint-router-v3.js';
import {protocolGrossUnits} from '../../mint-router-v3.js';
import bs58 from 'bs58';
import {createFinalizedReadCache} from '../../server/finalized-read-cache.mjs';
import {withFundingProofDeadline} from '../../server/v3-funding-proof-deadline.mjs';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {processLifecycle} from '../../server/process-lifecycle.mjs';
const key=()=>Keypair.generate().publicKey,code=name=>createHash('sha256').update('global:'+name).digest().subarray(0,8);
function fixture(name){
 const programId=key(),mint=key(),authority=key(),creator=key(),split={operationsPercent:40,referralLevelPercents:[3,1.25,.75],communityPercent:20,buybackPercent:25,agencyPercent:10};
 const policy=deriveAgencyPolicyV3(programId,mint).address,signature='2'.repeat(88),laterSignature='3'.repeat(88),buySignature='4'.repeat(88);
 const ix=buildV3PolicySettlement({programId,mint,authority,creator,split,auto:true,claimId:Buffer.alloc(32,1),expectedLamports:10000000n}).instruction;
 const tx=new Transaction({feePayer:authority,recentBlockhash:key().toBase58()}).add(ix),message=tx.compileMessage();
 const connection={getAccountInfoAndContext:async()=>({context:{slot:30},value:{}}),getBlockSignatures:async()=>({signatures:[signature]}),
  getSignaturesForAddress:async()=>[{signature:buySignature,slot:25,confirmationStatus:'finalized',err:null},{signature:laterSignature,slot:20,confirmationStatus:'finalized',err:null},{signature,slot:10,confirmationStatus:'finalized',err:null}],
  getTransaction:async sig=>sig===laterSignature?{slot:20,meta:{err:null},transaction:{signatures:[sig],message}}:
   {slot:25,meta:{err:null},transaction:{signatures:[sig],message:{accountKeys:[programId,policy],isAccountWritable:()=>true,instructions:[{programIdIndex:0,accounts:[1],data:code(name)}]}}}};
 return{connection,signature,slot:10,programId,mint,authority,creator,split,expectedLamports:10000000n,categoryLamports:[8000000,...protocolGrossUnits(split)],verifyPolicy:async()=>({verified:true,settledLamports:20000000n})};
}
test('cumulative settlement reconstruction survives both configurable buyback variants',async()=>{
 for(const name of ['buyback_configured_mint_v3','buyback_configured_agency_mint_v3']){
  const proof=await loadV3SettlementPosition(fixture(name));assert.equal(proof.settledBeforeLamports,'0');assert.equal(proof.settledAfterLamports,'10000000');assert.equal(proof.policySettledLamports,'20000000');
 }
});

test('cumulative native settlement reconstruction survives a later paired-token conversion',async()=>{
 const proof=await loadV3SettlementPosition(fixture('convert_token_budget_v3'));
 assert.equal(proof.settledBeforeLamports,'0');
 assert.equal(proof.settledAfterLamports,'10000000');
 assert.equal(proof.policySettledLamports,'20000000');
});
test('unknown writable policy instructions still block cumulative settlement payouts',async()=>{
 await assert.rejects(loadV3SettlementPosition(fixture('unknown_policy_mutation')),/Unknown V3 policy mutation/);
});

function longHistory(name='disburse_mint_v3'){
 const f=fixture(name),original=f.connection,reads=[],metrics={active:0,peak:0};
 const refs=[...Array.from({length:210},(_,index)=>({signature:bs58.encode(Buffer.alloc(64,index+5)),slot:300-index,confirmationStatus:'finalized',err:null})),
  {signature:'3'.repeat(88),slot:20,confirmationStatus:'finalized',err:null},{signature:f.signature,slot:10,confirmationStatus:'finalized',err:null}];
 const slots=new Map(refs.map(ref=>[ref.signature,ref.slot]));
 const connection={...original,getGenesisHash:async()=>SOLANA_GENESIS['mainnet-beta'],
  getAccountInfoAndContext:async()=>({context:{slot:1000},value:{}}),getSignaturesForAddress:async()=>refs,
  getTransaction:async(signature,options)=>{
   assert.equal(options.commitment,'finalized');assert.equal(options.maxSupportedTransactionVersion,1);
   reads.push(signature);metrics.active++;metrics.peak=Math.max(metrics.peak,metrics.active);
   try{await new Promise(resolve=>setImmediate(resolve));return{...await original.getTransaction(signature),slot:slots.get(signature)};}
   finally{metrics.active--;}
  }};
 return{f,connection,refs,reads,metrics};
}

test('Devnet cumulative history uses bounded parallel finalized reads without skipping proof',async()=>{
 const h=longHistory(),connection=createFinalizedReadCache(h.connection);
 const proof=await loadV3SettlementPosition({...h.f,connection});
 assert.equal(proof.settledBeforeLamports,'0');assert.equal(proof.settledAfterLamports,'10000000');assert.equal(proof.policySettledLamports,'20000000');
 assert.equal(h.reads.length,211);assert.equal(new Set(h.reads).size,211);assert.equal(h.metrics.peak,4);
 await loadV3SettlementPosition({...h.f,connection});assert.equal(h.reads.length,211,'A pass still shares its exact finalized reads');
});

test('Devnet settlement history owns unfinished reads after a finalized window rejects',async()=>{
 const h=longHistory(),pending=Promise.withResolvers(),reads=[];
 h.connection.getTransaction=signature=>{
  reads.push(signature);
  if(reads.length===1)return Promise.reject(Error('RPC unavailable'));
  return pending.promise;
 };
 await assert.rejects(processLifecycle.runRoot({group:'http',name:'settlement-history-test'},
  ()=>loadV3SettlementPosition({...h.f,connection:h.connection})),/RPC unavailable/);
 assert.equal(reads.length,4);
 let drained=false;
 const drain=processLifecycle.drain('http').then(()=>{drained=true;});
 await new Promise(resolve=>setImmediate(resolve));
 try{assert.equal(drained,false);}
 finally{pending.resolve(null);await drain;}
});

test('Mainnet cumulative history keeps transaction reads serial',async()=>{
 const h=longHistory();await loadV3SettlementPosition({...h.f,cluster:'mainnet-beta',connection:createFinalizedReadCache(h.connection)});
 assert.equal(h.reads.length,211);assert.equal(h.metrics.peak,1);
});

test('Devnet cumulative history rejects malformed pages before starting transaction reads',async()=>{
 for(const mutate of [refs=>{refs[20]={...refs[20],signature:refs[0].signature};},refs=>{refs[20].signature='invalid';},
  refs=>{refs[20].confirmationStatus='confirmed';},refs=>{refs[20].slot=refs[19].slot+1;},refs=>{while(refs.length<1001)refs.push(refs.at(-1));}]){
  const h=longHistory();mutate(h.refs);
  await assert.rejects(loadV3SettlementPosition({...h.f,connection:h.connection}),/Invalid finalized policy history|ordering or finality gap/);
  assert.equal(h.reads.length,0,'A malformed page must not dispatch unvalidated history reads');
 }
});

test('Devnet cumulative history stops later read windows after a rejected transaction proof',async()=>{
 for(const change of ['unknown','missing','slot','failure','signature']){
  const h=longHistory(change==='unknown'?'unknown_policy_mutation':'disburse_mint_v3'),read=h.connection.getTransaction;
  h.connection.getTransaction=async(...args)=>{const tx=await read(...args);if(args[0]!==h.refs[0].signature||change==='unknown')return tx;
   if(change==='missing')return null;if(change==='slot')tx.slot++;if(change==='failure')tx.meta={err:{InstructionError:[0,'Custom']}};
   if(change==='signature')tx.transaction={...tx.transaction,signatures:['wrong']};return tx;};
  await assert.rejects(loadV3SettlementPosition({...h.f,connection:h.connection}),/Unknown V3 policy mutation|Finalized later settlement history is unavailable/);
  assert(h.reads.length<=4);assert(h.metrics.peak<=4);
 }
});

test('Devnet cumulative history deadline stops further windows and observes late read rejections',async()=>{
 const h=longHistory(),rejects=[],unhandled=[];let started=0;
 h.connection.getTransaction=()=>{started++;return new Promise((_resolve,reject)=>rejects.push(reject));};
 const onUnhandled=error=>unhandled.push(error);process.on('unhandledRejection',onUnhandled);
 try{
  await assert.rejects(withFundingProofDeadline({connectionFactory:()=>h.connection,url:'http://inert.invalid',store:{read:async()=>({})},timeoutMs:250},
   ({connection})=>loadV3SettlementPosition({...h.f,connection:createFinalizedReadCache(connection)})),error=>error.code==='V3_PROOF_TIMEOUT');
  assert.equal(started,4);for(const reject of rejects)reject(Error('Late aborted history read'));
  await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(started,4);assert.deepEqual(unhandled,[]);
 }finally{process.removeListener('unhandledRejection',onUnhandled);}
});

test('Devnet cumulative history observes late window rejections after a synchronous read failure',async()=>{
 const h=longHistory(),rejects=[],unhandled=[];let started=0;
 h.connection.getTransaction=()=>{if(++started===1)throw Error('History RPC failed synchronously');return new Promise((_resolve,reject)=>rejects.push(reject));};
 const onUnhandled=error=>unhandled.push(error);process.on('unhandledRejection',onUnhandled);
 try{
  await assert.rejects(loadV3SettlementPosition({...h.f,connection:h.connection}),/History RPC failed synchronously/);
  assert.equal(started,4);for(const reject of rejects)reject(Error('Late failed window read'));
  await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(started,4);assert.deepEqual(unhandled,[]);
 }finally{process.removeListener('unhandledRejection',onUnhandled);}
});
