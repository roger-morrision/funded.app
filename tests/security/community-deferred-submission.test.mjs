import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {Connection,Keypair,VersionedTransaction,TransactionMessage,SystemProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {buildCommunityManifest} from '../../community-merkle.js';
import {communityAddresses} from '../../server/community-claim-chain.mjs';
import * as automatic from '../../server/community-auto-delivery.mjs';
import {executeCommunityJournal} from '../../server/community-execution-journal.mjs';
const signer=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const gate=()=>{let resolve;return{promise:new Promise(done=>{resolve=done;}),resolve:value=>resolve(value)};};
const GENESIS='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
function fixture(){
 const secret=signer(2),program=signer(1).publicKey,mint=signer(3).publicKey,eligibility=signer(4).publicKey;
 const f={state:{communityExecutions:{}},clock:100000,balance:9_000_000_000,counts:{},proofCalls:0,signs:0,sends:[],sendMode:'exact',goodProof:false,genesis:GENESIS,valid:true,balanceSlot:200};
 const authority={publicKey:secret.publicKey,remoteSign:async bytes=>{f.signs++;return f.sign(bytes);}};
 f.sign=async bytes=>nacl.sign.detached(bytes,secret.secretKey);
 const wallets=[5,6,7,8].map(n=>String(signer(n).publicKey));
 const snapshot={finalized:true,coverage:'finalized-exact-slot-v1',slot:100,blockTime:100,mint:String(eligibility),supplyBaseUnits:'400',accounts:wallets.map(wallet=>({wallet,balance:'100'}))};
 const manifest=buildCommunityManifest({drop:String(communityAddresses({programId:program,authority:secret.publicKey,mint}).drop),launchMint:String(mint),eligibilityMint:String(eligibility),
  migrationSignature:bs58.encode(new Uint8Array(64).fill(1)),migrationSlot:100,migrationBlockTime:100,snapshot,amountBaseUnits:'400'});manifest.expiresAt=400;
 const record={mint:String(mint),authority:String(secret.publicKey),programId:String(program),tokenProgram:String(TOKEN_PROGRAM_ID),snapshotBasis:'pump-migration',automaticDeliveryVersion:2,openingSignature:'opening',manifest};
 let queue=Promise.resolve();
 const store={read:async()=>structuredClone(f.state),update(change){const pending=queue.then(async()=>{const draft=structuredClone(f.state),value=await change(draft);f.state=draft;return structuredClone(value);});queue=pending.catch(()=>{});return pending;}};
 const connection=new Connection('http://127.0.0.1:1',{commitment:'finalized',disableRetryOnRateLimit:true,fetch:async(_url,options)=>{
  const request=JSON.parse(options.body),{method,params}=request;f.counts[method]=(f.counts[method]||0)+1;
  await turn();let result;
  if(method==='getGenesisHash'){if(f.genesisError)throw Error('Genesis transport failed');result=f.genesis;}
  else if(method==='getLatestBlockhash')result={context:{slot:200},value:{blockhash:String(signer(90).publicKey),lastValidBlockHeight:1000}};
  else if(method==='getMinimumBalanceForRentExemption')result=params[0]===512?500000:100000;
  else if(method==='getFeeForMessage')result={context:{slot:200},value:5000};
  else if(method==='isBlockhashValid')result={context:{slot:200},value:f.valid};
  else if(method==='getBalance'){if(f.balanceHook)await f.balanceHook(f.counts[method]);result={context:{slot:f.balanceSlot},value:f.balance};}
  else if(method==='sendTransaction'){
   const tx=VersionedTransaction.deserialize(Buffer.from(params[0],'base64')),signature=bs58.encode(tx.signatures[0]);
   assert(nacl.sign.detached.verify(tx.message.serialize(),tx.signatures[0],secret.publicKey.toBytes()));
   assert(Object.values(f.state.communityExecutions).some(row=>row.signature===signature&&row.signedTransaction===params[0]&&row.debitReservation),'Raw bytes and reservation must precede physical transport.');
   f.sends.push({signature,wire:params[0]});if(f.sendMode==='throw')throw Error('Send transport failed');result=f.sendMode==='mismatch'?bs58.encode(new Uint8Array(64).fill(9)):signature;
  }else if(method==='getTransaction')result=null;
  else if(method==='getSignatureStatuses')result={context:{slot:200},value:params[0].map(()=>null)};
  else if(method==='getBlockHeight')result=900;
  else throw Error('Unexpected physical RPC '+method);
  return new Response(JSON.stringify({jsonrpc:'2.0',id:request.id,result}),{status:200,headers:{'content-type':'application/json'}});
 }});
 const prove=async row=>{f.proofCalls++;await connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:0});return f.goodProof?{signature:row.signature,finalized:true,balanceDeltaVerified:true,slot:200}:null;};
 const proofFor=leaf=>({status:'claimable',mint:record.mint,recipient:leaf.recipient,amount:leaf.amount,index:leaf.index,drop:manifest.drop,root:manifest.root,snapshotHash:manifest.snapshotHash,expiresAt:manifest.expiresAt});
 const service={automaticRecipientProofWave:async({leaves})=>new Map(leaves.map(leaf=>[leaf.recipient,proofFor(leaf)])),recipientProof:async({wallet})=>proofFor(manifest.leaves.find(leaf=>leaf.recipient===wallet))};
 f.delivery=automatic.createCommunityAutoDelivery({connection,store,service,authority,programId:String(program),approvedHash:'a'.repeat(64),now:()=>f.clock,verifyDelivery:args=>prove(args)});
 f.args=(leaf=manifest.leaves[0],{open=false,deferFreshProof=false}={})=>{
  const action=open?'open':leaf.recipient;return{store,connection,authority,key:`community:${mint}:${action}`,
   intent:{cluster:'devnet',approvedHash:'a'.repeat(64),programId:String(program),authority:String(secret.publicKey),mint:String(mint),root:manifest.root,snapshotHash:manifest.snapshotHash,action},
   now:()=>f.clock,expiresAt:400,deferFreshProof,prove,
   prepare:async()=>({transaction:new VersionedTransaction(new TransactionMessage({payerKey:secret.publicKey,recentBlockhash:String(signer(90).publicKey),
    instructions:[SystemProgram.transfer({fromPubkey:secret.publicKey,toPubkey:signer(6).publicKey,lamports:1})]}).compileToV0Message()),lastValidBlockHeight:1000,estimatedRentLamports:'600000'})};
 };
 Object.assign(f,{connection,record,leaves:manifest.leaves,authority,store,prove});
 f.row=leaf=>f.state.communityExecutions[`community:${mint}:${(leaf||manifest.leaves[0]).recipient}`];return f;
}

test('four actual community journals share only in-flight genesis and validity while keeping individual fee and balance RPCs',async()=>{
 const f=fixture(),run=await f.delivery.prepareWave(f.record,f.leaves),results=await Promise.all(f.leaves.map(leaf=>run(leaf)));
 assert(results.every(row=>row.status==='verification-pending'));assert.equal(f.counts.getGenesisHash,1);assert.equal(f.counts.isBlockhashValid,1);
 assert.equal(f.counts.getFeeForMessage,4);assert(f.counts.getBalance>=8);assert.equal(f.counts.sendTransaction,4);assert.equal(f.counts.getTransaction||0,0);
 assert.equal(f.proofCalls,0);assert.equal(f.signs,4);
 for(const leaf of f.leaves){const row=f.row(leaf);assert(row.signedTransaction);assert(row.debitReservation);assert.equal(row.proof,undefined);assert.equal(row.status,'verification-pending');}
 const next=fixture(),nextRun=await next.delivery.prepareWave(next.record,next.leaves);await Promise.all(next.leaves.map(leaf=>nextRun(leaf)));
 assert.equal(next.counts.getGenesisHash,1);assert.equal(next.counts.isBlockhashValid,1,'Another wave must perform fresh physical guard RPCs.');
});

test('community guard coalescing clears settled successes and errors and never combines different blockhash parameters',async()=>{
 const f=fixture();assert.equal(typeof automatic.createCommunityWaveReadConnection,'function');
 const wrapped=automatic.createCommunityWaveReadConnection(f.connection);
 await Promise.all(Array.from({length:4},()=>wrapped.getGenesisHash()));assert.equal(f.counts.getGenesisHash,1);
 await wrapped.getGenesisHash();assert.equal(f.counts.getGenesisHash,2);
 f.genesisError=true;await Promise.allSettled(Array.from({length:4},()=>wrapped.getGenesisHash()));assert.equal(f.counts.getGenesisHash,3);
 f.genesisError=false;await wrapped.getGenesisHash();assert.equal(f.counts.getGenesisHash,4);
 await Promise.all([wrapped.isBlockhashValid(String(signer(90).publicKey),'finalized'),wrapped.isBlockhashValid(String(signer(91).publicKey),'finalized'),wrapped.isBlockhashValid(String(signer(90).publicKey),'confirmed')]);
 assert.equal(f.counts.isBlockhashValid,3);
 await Promise.all(Array.from({length:4},()=>wrapped.getBalanceAndContext(f.authority.publicKey,{commitment:'finalized',minContextSlot:0})));
 assert.equal(f.counts.getBalance,4);
});

test('deferred community proof applies only to newly acquired durable leaf signatures with exact successful acknowledgement',async()=>{
 const f=fixture(),args=f.args(undefined,{deferFreshProof:true}),first=await executeCommunityJournal(args);
 assert.equal(first.status,'verification-pending');assert.equal(f.proofCalls,0);assert(f.row().signedTransaction);assert(f.row().debitReservation);
 await executeCommunityJournal(args);assert(f.proofCalls>=1,'Existing signatures still reconcile immediately.');assert.equal(f.signs,1);assert.equal(f.sends.length,2);assert.equal(f.sends[0].wire,f.sends[1].wire);
 for(const mode of ['default','open','throw','mismatch']){
  const other=fixture();other.sendMode=mode==='throw'||mode==='mismatch'?mode:'exact';
  await executeCommunityJournal(other.args(undefined,{open:mode==='open',deferFreshProof:mode!=='default'}));
  assert(other.proofCalls>=1,mode+' must retain immediate proof behavior');
 }
});

test('deferred community acknowledgements keep reservations until full proof and reconcile after expiry without another send',async()=>{
 const f=fixture(),args=f.args(undefined,{deferFreshProof:true});await executeCommunityJournal(args);const wire=f.row().signedTransaction;
 f.clock=400000;f.goodProof=true;const final=await executeCommunityJournal(args);
 assert.equal(final.status,'finalized');assert.equal(f.sends.length,1);assert.equal(f.signs,1);assert.equal(f.row().signedTransaction,wire);assert.equal(f.row().debitReservation,undefined);assert(wire);
 const bad=fixture(),badArgs=bad.args(undefined,{deferFreshProof:true});await executeCommunityJournal(badArgs);
 badArgs.prove=async row=>({signature:row.signature,finalized:true,balanceDeltaVerified:false,slot:200});
 await assert.rejects(executeCommunityJournal(badArgs),/finalized balance-change proof/);assert(bad.row().debitReservation);assert.equal(bad.row().proof,undefined);
});

test('deferred community sends retain both reserve checks deadline checks and wrong-genesis rejection',async()=>{
 const low=fixture();low.balance=3_000_000_000+604999;
 await assert.rejects(executeCommunityJournal(low.args(undefined,{deferFreshProof:true})),/reserve/);assert.equal(low.signs,0);assert.equal(low.sends.length,0);
 const dropped=fixture();dropped.balanceHook=async count=>{if(count>=2)dropped.balance=3_000_000_000;};
 await assert.rejects(executeCommunityJournal(dropped.args(undefined,{deferFreshProof:true})),/reserve/);assert.equal(dropped.signs,1);assert.equal(dropped.sends.length,0);
 const expired=fixture();expired.balanceHook=async count=>{if(count>=2)expired.clock=400000;};
 await executeCommunityJournal(expired.args(undefined,{deferFreshProof:true}));assert.equal(expired.sends.length,0);assert(expired.row().debitReservation);
 const wrong=fixture();wrong.genesis='wrong-network';await assert.rejects(executeCommunityJournal(wrong.args(undefined,{deferFreshProof:true})),/requires Devnet/);
 assert.equal(wrong.signs,0);assert.deepEqual(wrong.state.communityExecutions,{});
});

test('a community preparation lease expiring during signing cannot create a replacement owner or lose its late original',async()=>{
 const f=fixture(),entered=gate(),held=gate(),normal=f.sign;
 f.sign=async bytes=>{const signature=await normal(bytes);if(f.signs===1){entered.resolve();await held.promise;}return signature;};
 const args=f.args(undefined,{deferFreshProof:true}),old=executeCommunityJournal(args);await entered.promise;f.clock+=60001;
 const token=f.row().token;assert.equal((await executeCommunityJournal(args)).status,'reconciliation-pending');const reserved=structuredClone(f.row());assert.equal(f.signs,1);assert.equal(f.sends.length,0);held.resolve();await old;
 assert.equal(f.row().token,token);assert.deepEqual(f.row().debitReservation,reserved.debitReservation);assert.equal(f.signs,1);assert.equal(f.sends.length,1);assert.equal(f.proofCalls,0);assert(f.row().signedTransaction);assert(f.row().debitReservation);
});
