import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import {Keypair,SystemProgram,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {executeCommunityJournal} from '../../server/community-execution-journal.mjs';
import {allocationAuditHash} from '../../server/allocation-audit-hash.mjs';
const signer=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
const gate=()=>{let resolve;return{promise:new Promise(done=>{resolve=done;}),resolve:value=>resolve(value)};};
function fixture(){
 const secret=signer(70),mint=String(signer(71).publicKey);
 const f={state:{communityExecutions:{}},clock:100000,balance:9_000_000_000,balanceSlot:200,fee:5000,rent:1000000,prepares:0,signs:0,sends:[],proof:false,valid:true,height:100};
 let queue=Promise.resolve();
 const store={read:async()=>structuredClone(f.state),update(change){const result=queue.then(async()=>{
  const draft=structuredClone(f.state),value=await change(draft);f.state=draft;return structuredClone(value);
 });queue=result.catch(()=>{});return result;}};
 f.sign=async bytes=>nacl.sign.detached(bytes,secret.secretKey);
 const authority={publicKey:secret.publicKey,remoteSign:async bytes=>{f.signs++;return f.sign(bytes);}};
 f.readBalance=async()=>f.balance;
 const connection={getGenesisHash:async()=> 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
  getFeeForMessage:async()=>({value:f.fee}),getBalanceAndContext:async(_payer,config)=>{
   f.lastBalanceConfig=config;return{context:{slot:f.balanceSlot},value:await f.readBalance()};
  },isBlockhashValid:async()=>({value:f.valid}),
  getSignatureStatuses:async()=>({value:[null]}),getBlockHeight:async()=>f.height,getTransaction:async()=>null,
  sendRawTransaction:async bytes=>{
   const wire=Buffer.from(bytes).toString('base64');
   assert(Object.values(f.state.communityExecutions).some(row=>row.signedTransaction===wire&&row.debitReservation),'Reservation and exact signed bytes must persist before send.');
   f.sends.push(Buffer.from(bytes));throw Error('Unknown send outcome');
  }};
 f.args=n=>{
  const recipient=signer(n).publicKey,intent={cluster:'devnet',approvedHash:'a'.repeat(64),authority:String(authority.publicKey),mint,action:String(recipient)};
  return{store,connection,key:`community:${mint}:${recipient}`,intent,authority,now:()=>f.clock,expiresAt:300,
   prepare:async()=>{f.prepares++;return{transaction:new VersionedTransaction(new TransactionMessage({payerKey:authority.publicKey,recentBlockhash:String(signer(72).publicKey),
    instructions:[SystemProgram.transfer({fromPubkey:authority.publicKey,toPubkey:recipient,lamports:1})]}).compileToV0Message()),lastValidBlockHeight:200,estimatedRentLamports:String(f.rent)};},
   prove:async row=>f.proof?{signature:row.signature,finalized:true,balanceDeltaVerified:true,slot:120}:null};
 };
 f.run=n=>executeCommunityJournal(f.args(n));f.row=n=>f.state.communityExecutions[f.args(n).key];f.cost=()=>f.fee+f.rent;
 return f;
}

test('community reservation rejects a provided authority that differs from the actual payer before RPC lease or signing',async()=>{
 const f=fixture(),args=f.args(73);args.intent.authority=String(signer(75).publicKey);let rpc=0;
 args.connection.getGenesisHash=async()=>{rpc++;return'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';};
 await assert.rejects(executeCommunityJournal(args),/authority|payer|approved/i);
 assert.equal(rpc,0);assert.equal(f.signs,0);assert.equal(f.sends.length,0);assert.deepEqual(f.state.communityExecutions,{});
});

test('concurrent community quotes atomically reserve all pending fees and rent above the 3 SOL floor',async()=>{
 const f=fixture();f.balance=3_000_000_000+f.cost();
 const results=await Promise.allSettled([f.run(73),f.run(74),f.run(75),f.run(76)]);
 assert.equal(results.filter(row=>row.status==='fulfilled').length,1);assert.equal(f.signs,1);assert.equal(f.sends.length,1);
 const pending=Object.values(f.state.communityExecutions).filter(row=>row.signature);
 assert.equal(pending.length,1);assert.equal(pending[0].debitReservation.totalLamports,String(f.cost()));
});

test('four community quote contenders admit only the capacity covered by atomic durable reservations',async()=>{
 for(const capacity of [1,3,4]){
  const f=fixture();f.balance=3_000_000_000+capacity*f.cost();
  const results=await Promise.allSettled([f.run(73),f.run(74),f.run(75),f.run(76)]);
  assert.equal(results.filter(row=>row.status==='fulfilled').length,capacity);
  assert.equal(f.signs,capacity);assert.equal(f.sends.length,capacity);
  const signed=Object.values(f.state.communityExecutions).filter(row=>row.signature);
  assert.equal(signed.length,capacity);
  const reserved=signed.reduce((sum,row)=>sum+BigInt(row.debitReservation.totalLamports),0n);
  assert.equal(reserved,BigInt(capacity*f.cost()));assert.equal(BigInt(f.balance)-reserved,3_000_000_000n);
 }
});

test('a concurrent finalized debit invalidates an older balance quote before its reservation can commit',async()=>{
 const f=fixture();f.balance=3_000_000_000+2*f.cost()-1;await f.run(73);
 const entered=gate(),held=gate();let reads=0;
 f.readBalance=async()=>{reads++;const captured=f.balance;if(reads===1){entered.resolve();await held.promise;}return captured;};
 const second=f.run(74);await entered.promise;f.proof=true;await f.run(73);f.proof=false;f.balance-=f.cost();held.resolve();
 await assert.rejects(second,/reserve|budget|liabilit/i);assert(reads>=2,'Released liabilities require a fresh balance quote.');
 assert.equal(f.signs,1);assert.equal(f.sends.length,1);
});

test('released community debits pin every subsequent balance to their authoritative finalized bank slot',async()=>{
 const f=fixture();await f.run(73);f.proof=true;await f.run(73);f.proof=false;
 f.balanceSlot=119;
 await assert.rejects(f.run(74),/stale|bank|slot/i);
 assert.deepEqual(f.lastBalanceConfig,{commitment:'finalized',minContextSlot:120});assert.equal(f.signs,1);assert.equal(f.sends.length,1);
 f.balanceSlot=120;await f.run(74);assert.equal(f.sends.length,2);
});

test('community finalized proofs or failure statuses without authoritative slots retain conservative liabilities',async()=>{
 for(const outcome of ['proof','failure']){
  const f=fixture(),args=f.args(73);await executeCommunityJournal(args);
  const held=structuredClone(f.row(73).debitReservation);
  if(outcome==='proof')args.prove=async row=>({signature:row.signature,finalized:true,balanceDeltaVerified:true});
  else args.connection.getSignatureStatuses=async()=>({value:[{confirmationStatus:'finalized',err:{InstructionError:[0,'Custom']}}]});
  await executeCommunityJournal(args);assert.deepEqual(f.row(73).debitReservation,held);
  f.balance=3_000_000_000+f.cost();await assert.rejects(f.run(74),/reserve|liabilit/i);
 }
 const f=fixture(),args=f.args(73);await executeCommunityJournal(args);
 args.connection.getSignatureStatuses=async()=>({value:[{confirmationStatus:'finalized',err:{InstructionError:[0,'Custom']},slot:150}]});
 await executeCommunityJournal(args);assert.equal(f.row(73).debitReservation,undefined);
 f.balanceSlot=149;await assert.rejects(f.run(74),/stale|bank|slot/i);assert.equal(f.lastBalanceConfig.minContextSlot,150);
});

test('pending community replay keeps its exact durable reservation signature and bytes while rechecking the reserve',async()=>{
 const f=fixture();const first=await f.run(73),saved=structuredClone(f.row(73));
 f.balance=3_000_000_000+f.cost()-1;
 await assert.rejects(f.run(73),/reserve|budget/i);assert.equal(f.signs,1);assert.equal(f.sends.length,1);
 assert.deepEqual(f.row(73).debitReservation,saved.debitReservation);assert.equal(f.row(73).signature,first.signature);
 f.balance++;const replay=await f.run(73);assert.equal(replay.signature,first.signature);assert.equal(f.prepares,1);assert.equal(f.signs,1);
 assert.equal(f.sends.length,2);assert(f.sends[0].equals(f.sends[1]));
});

test('finalized and definitively unlanded community attempts release reservations while ambiguous outcomes retain them',async()=>{
 for(const outcome of ['proof','unlanded']){
  const f=fixture();await f.run(73);assert(f.row(73).debitReservation);
  if(outcome==='proof')f.proof=true;else{f.valid=false;f.height=351;}
  const result=await f.run(73);assert.equal(result.status,outcome==='proof'?'finalized':'expired-unlanded');
  assert.equal(f.row(73).debitReservation,undefined);
  f.proof=false;f.valid=true;f.balance=3_000_000_000+f.cost();await f.run(74);assert.equal(f.sends.length,2);
 }
});

test('legacy unknown community signatures retain conservative liabilities without forged exact quotes or changed intents',async()=>{
 const f=fixture(),args=f.args(73),wire=Buffer.from('trusted old community open/pay bytes').toString('base64');
 f.state.communityExecutions[args.key]={key:args.key,intent:args.intent,intentHash:allocationAuditHash(args.intent),signature:'legacy-signature',
  signedTransaction:wire,status:'verification-pending',blockhash:String(signer(72).publicKey),lastValidBlockHeight:200};
 args.prepare=async()=>assert.fail('Legacy unknown signature must never prepare again.');
 f.balance=3_000_000_000+10_100_000+f.cost()-1;
 await assert.rejects(f.run(74),/reserve|budget|liabilit/i);assert.equal(f.signs,0);
 assert.equal(f.row(73).signedTransaction,wire);assert.equal(f.row(73).intentHash,allocationAuditHash(args.intent));assert.equal(f.row(73).debitReservation,undefined);
 f.balance=3_000_000_000+10_100_000;
 await executeCommunityJournal(args);assert.equal(f.signs,0);assert.equal(f.row(73).debitReservation.kind,'legacy-conservative-v1');
 assert.equal(f.row(73).debitReservation.totalLamports,'10100000');assert.equal(f.row(73).debitReservation.feeLamports,undefined);
 assert.equal(f.row(73).signature,'legacy-signature');assert.equal(f.row(73).signedTransaction,wire);
});

test('unknown community signing retains its exact custody hold and blocks another signer or sibling spend',async()=>{
 const f=fixture();f.balance=3_000_000_000+f.cost();
 f.sign=async()=>{assert(f.row(73).debitReservation,'Reservation must precede signing.');throw Error('Signer unavailable');};
 await assert.rejects(f.run(73),/Signer unavailable/);assert.equal(f.row(73).debitReservation.totalLamports,String(f.cost()));assert.equal(f.row(73).status,'signing');assert.equal(f.sends.length,0);
 f.sign=async bytes=>nacl.sign.detached(bytes,signer(70).secretKey);f.clock+=60001;
 assert.equal((await f.run(73)).status,'reconciliation-pending');await assert.rejects(f.run(74),/reserve/);assert.equal(f.signs,1);assert.equal(f.sends.length,0);
});

test('an expired community preparation lease cannot replace an in-flight signing owner or its reservation',async()=>{
 const f=fixture(),entered=gate(),held=gate();
 f.sign=async bytes=>{const sig=nacl.sign.detached(bytes,signer(70).secretKey);if(f.signs===1){entered.resolve();await held.promise;}return sig;};
 const old=f.run(73);await entered.promise;const oldToken=f.row(73).token;
 f.clock+=60001;assert.equal((await f.run(73)).status,'reconciliation-pending');const reserved=structuredClone(f.row(73));
 assert.equal(reserved.token,oldToken);assert(reserved.debitReservation);assert.equal(f.signs,1);assert.equal(f.sends.length,0);held.resolve();await old;
 assert.equal(f.row(73).token,oldToken);assert.deepEqual(f.row(73).debitReservation,reserved.debitReservation);assert(f.row(73).signedTransaction);assert.equal(f.signs,1);assert.equal(f.sends.length,1);
});

test('community debit quotes reject unbounded fees or rent and expiry during signing retains the full original without sending',async()=>{
 for(const field of ['fee','rent']){
  const f=fixture();f[field]=field==='fee'?100001:10000001;
  await assert.rejects(f.run(73),/bounded|reserve|quote/i);assert.equal(f.signs,0);assert.equal(f.sends.length,0);
 }
 const f=fixture();f.sign=async bytes=>{f.clock=300000;return nacl.sign.detached(bytes,signer(70).secretKey);};
 assert.equal((await f.run(73)).status,'reconciliation-pending');assert.equal(f.sends.length,0);assert(f.row(73).debitReservation);assert(f.row(73).signature);assert(f.row(73).signedTransaction);
 const wire=f.row(73).signedTransaction;assert.equal((await f.run(73)).status,'reconciliation-pending');assert.equal(f.row(73).signedTransaction,wire);assert.equal(f.signs,1);assert.equal(f.sends.length,0);
});
