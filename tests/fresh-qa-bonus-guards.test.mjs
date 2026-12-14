import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {Keypair,PublicKey,Transaction,TransactionInstruction,SystemProgram,ComputeBudgetProgram} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {buildRewardManifest} from '../reward-merkle.js';
import {rewardAddresses,rewardReserveAddress} from '../server/automatic-reward-chain.mjs';
import {rewardBatchTransaction} from '../server/reward-batch.mjs';
import {validateFreshQaBonusMessage,validateFreshQaBonusAttempt,createFreshQaBonusSignerGuard,withFreshQaBonusRun} from '../scripts/devnet-e2e/fresh-qa-bonus-guards.mjs';
const disc=name=>createHash('sha256').update('global:'+name).digest().subarray(0,8),u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;},u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
function fixture(){
 const payer=Keypair.generate(),programId=Keypair.generate().publicKey.toBase58(),mint=Keypair.generate().publicKey.toBase58();
 const manifest=buildRewardManifest({cycleId:'a'.repeat(64),asset:'SOL',allocations:[{recipient:Keypair.generate().publicKey.toBase58(),amount:'100'}]});
 const snapshot={end:1796712300,hash:'a'.repeat(64)},context={mint,source:'2'.repeat(88),day:'qa5m:fixture'};
 const{vault,cycle}=rewardAddresses({programId,authority:payer.publicKey,mint,cycleId:manifest.cycleId});
 const reserve=rewardReserveAddress({programId,vault,asset:'SOL'}),router=PublicKey.findProgramAddressSync([Buffer.from('funded-fee-router-v1')],new PublicKey(programId))[0];
 const instruction=new TransactionInstruction({programId:new PublicKey(programId),keys:[payer.publicKey,vault,reserve,cycle,router,SystemProgram.programId].map((pubkey,i)=>({pubkey,isSigner:i===0,isWritable:[0,2,3].includes(i)})),
  data:Buffer.concat([disc('create_bitmap_cycle'),Buffer.from(manifest.cycleId,'hex'),Buffer.from(manifest.root,'hex'),PublicKey.default.toBuffer(),u64(manifest.totalAmount),u64(snapshot.end),u64(snapshot.end),u32(manifest.leaves.length)])});
 const tx=new Transaction({feePayer:payer.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()}).add(instruction);
 return{payer,programId,manifest,snapshot,context,tx,instruction,authority:payer.publicKey};
}
test('fresh bonus signing refuses unrelated transfers, cycles and modified review bytes',()=>{
 for(const mutate of [x=>x.tx.add(SystemProgram.transfer({fromPubkey:x.payer.publicKey,toPubkey:Keypair.generate().publicKey,lamports:1})),
  x=>{x.instruction.keys[3].pubkey=Keypair.generate().publicKey;},x=>{x.instruction.data[40]^=1;},
  x=>{x.instruction.data=disc('close_reward_payment');},
  x=>{const ix=ComputeBudgetProgram.setComputeUnitLimit({units:10000});ix.keys.push({pubkey:Keypair.generate().publicKey,isSigner:false,isWritable:false});x.tx.add(ix);}]){
  const x=fixture();mutate(x);assert.throws(()=>validateFreshQaBonusMessage(x.tx.serializeMessage(),x));
 }
});
test('an existing local authority keypair signs only after exact scope and budget checks',async()=>{
 const x=fixture(),connection={getFeeForMessage:async()=>({value:5000}),getMultipleAccountsInfo:async()=>[null],
  getMinimumBalanceForRentExemption:async()=>179000,getBalance:async()=>3500000000,
  simulateTransaction:async()=>({value:{err:null,accounts:[{lamports:3499816000}]}})};
 const guard=createFreshQaBonusSignerGuard({...x,authority:x.payer,connection,rewardStore:{read:async()=>({})}});
 const message=x.tx.serializeMessage(),signature=await guard.authority.remoteSign(message,'legacy');
 assert.equal(nacl.sign.detached.verify(message,signature,x.payer.publicKey.toBytes()),true);
 let secretRead=false;const blocked={publicKey:x.payer.publicKey,get secretKey(){secretRead=true;return x.payer.secretKey;}};
 const denied=createFreshQaBonusSignerGuard({...x,authority:blocked,connection,rewardStore:{read:async()=>({})}});
 x.tx.add(SystemProgram.transfer({fromPubkey:x.payer.publicKey,toPubkey:Keypair.generate().publicKey,lamports:1}));
 await assert.rejects(denied.authority.remoteSign(x.tx.serializeMessage(),'legacy'));
 assert.equal(secretRead,false);
});
test('fresh bonus guard blocks reserve or cumulative budget breaches before remote signing',async()=>{
 for(const mutate of [x=>{x.balance=3000100000;},x=>{x.fee=50001;},x=>{x.simulatedAfter=2999999999;},x=>{x.previousCost='4990000';}]){
  const x=fixture();Object.assign(x,{balance:3500000000,fee:5000,simulatedAfter:3499816000,previousCost:'0'});mutate(x);
  const authority={publicKey:x.payer.publicKey,remoteSign:async()=>{throw Error('Guard bypassed before remote signing.');}};
  const connection={getFeeForMessage:async()=>({value:x.fee}),getMultipleAccountsInfo:async keys=>keys.map(()=>null),
   getMinimumBalanceForRentExemption:async size=>size*1000,getBalance:async()=>x.balance,
   simulateTransaction:async()=>({value:{err:null,accounts:[{lamports:x.simulatedAfter}]}})};
  x.tx.sign(x.payer);const signature=bs58.encode(x.tx.signature),key=`${x.context.source}:${signature}`;
  const rewardStore={read:async()=>({freshQaBonusTransactions:x.previousCost==='0'?{}:{[key]:{
   source:x.context.source,mint:x.context.mint,day:x.context.day,hash:x.snapshot.hash,signature,status:'finalized',
   maxCostLamports:x.previousCost,feeLamports:'5000',rentLamports:String(BigInt(x.previousCost)-5000n),
   transactionBase64:x.tx.serialize().toString('base64'),blockhash:x.tx.recentBlockhash,lastValidBlockHeight:500,instructions:['create_bitmap_cycle']}}})};
  const guard=createFreshQaBonusSignerGuard({...x,authority,connection,rewardStore});
  await assert.rejects(guard.authority.remoteSign(x.tx.serializeMessage(),'legacy'),error=>!/Guard bypassed/.test(error.message));
 }
});

test('saved signed attempts bind signature, lifetime, costs and exact reviewed scope before reconciliation',()=>{
 const x=fixture();x.tx.sign(x.payer);const signature=bs58.encode(x.tx.signature),key=`${x.context.source}:${signature}`;
 const row={source:x.context.source,mint:x.context.mint,day:x.context.day,hash:x.snapshot.hash,signature,status:'signed',
  transactionBase64:x.tx.serialize().toString('base64'),blockhash:x.tx.recentBlockhash,lastValidBlockHeight:500,
  maxCostLamports:'184000',feeLamports:'5000',rentLamports:'179000',instructions:['create_bitmap_cycle']};
 assert.equal(validateFreshQaBonusAttempt(key,row,x),row);
 for(const mutate of [r=>{delete r.source;},r=>{r.signature=bs58.encode(Keypair.generate().secretKey);},r=>{r.blockhash=Keypair.generate().publicKey.toBase58();},
  r=>{r.lastValidBlockHeight=0;},r=>{r.transactionBase64+='\n';},r=>{r.maxCostLamports='5000';},r=>{r.instructions=['cleanup'];},
  r=>{r.mint=Keypair.generate().publicKey.toBase58();},r=>{const b=Buffer.from(r.transactionBase64,'base64');b[1]^=1;r.transactionBase64=b.toString('base64');}]){
  const corrupt=structuredClone(row);mutate(corrupt);assert.throws(()=>validateFreshQaBonusAttempt(key,corrupt,x),undefined,mutate.toString());
 }
});

test('an unresolved previously signed wire blocks a second signature before any signer call',async()=>{
 const x=fixture();x.tx.sign(x.payer);const signature=bs58.encode(x.tx.signature),key=`${x.context.source}:${signature}`;let signed=0;
 const prior={source:x.context.source,mint:x.context.mint,day:x.context.day,hash:x.snapshot.hash,signature,status:'signed',
  maxCostLamports:'184000',feeLamports:'5000',rentLamports:'179000',transactionBase64:x.tx.serialize().toString('base64'),
  blockhash:x.tx.recentBlockhash,lastValidBlockHeight:500,instructions:['create_bitmap_cycle']};
 const connection={getFeeForMessage:async()=>({value:5000}),getMultipleAccountsInfo:async()=>[null],getMinimumBalanceForRentExemption:async()=>179000,
  getBalance:async()=>3500000000,simulateTransaction:async()=>({value:{err:null,accounts:[{lamports:3499816000}]}})};
 const guard=createFreshQaBonusSignerGuard({...x,authority:{publicKey:x.payer.publicKey,remoteSign:async()=>{signed++;return new Uint8Array(64);}},connection,
  rewardStore:{read:async()=>({freshQaBonusTransactions:{[key]:prior}})}});
 await assert.rejects(guard.authority.remoteSign(x.tx.serializeMessage(),'legacy'),/reconcile|unresolved/i);assert.equal(signed,0);
});
test('the bounded exact bitmap cycle can be signed and its exact wire alone may broadcast',async()=>{
 const x=fixture(),signature=new Uint8Array(64).fill(1),authority={publicKey:x.payer.publicKey,remoteSign:async()=>signature};
 const connection={getFeeForMessage:async()=>({value:5000}),getMultipleAccountsInfo:async()=>[null],
  getMinimumBalanceForRentExemption:async()=>179000,getBalance:async()=>3500000000,
  simulateTransaction:async()=>({value:{err:null,accounts:[{lamports:3499816000}]}})};
 const guard=createFreshQaBonusSignerGuard({...x,authority,connection,rewardStore:{read:async()=>({})}});
 await guard.authority.remoteSign(x.tx.serializeMessage(),'legacy');
 x.tx.addSignature(x.payer.publicKey,Buffer.from(signature));
 assert.equal(guard.authorizeWire(x.tx.serialize({verifySignatures:false})).maxCostLamports,'184000');
 const other=fixture();other.tx.sign(other.payer);
 assert.throws(()=>guard.authorizeWire(other.tx.serialize()),/not authorized/);
});

test('production bitmap payout batches sign only reviewed leaves with a fee-only bound and no empty account RPC',async()=>{
 for(const count of [1,4]){
  const x=fixture();x.manifest=buildRewardManifest({cycleId:'a'.repeat(64),asset:'SOL',allocations:Array.from({length:count},()=>({recipient:Keypair.generate().publicKey.toBase58(),amount:'100'}))});
  const{vault,cycle}=rewardAddresses({programId:x.programId,authority:x.payer.publicKey,mint:x.context.mint,cycleId:x.manifest.cycleId});
  const reserve=rewardReserveAddress({programId:x.programId,vault,asset:'SOL'});
  const prepared=x.manifest.leaves.map(leaf=>({transaction:new Transaction().add(new TransactionInstruction({programId:new PublicKey(x.programId),
   keys:[x.payer.publicKey,vault,reserve,cycle,new PublicKey(leaf.recipient),SystemProgram.programId].map((pubkey,index)=>({pubkey,isSigner:index===0,isWritable:index<5})),
   data:Buffer.concat([disc('payout_bitmap_sol'),u64(leaf.amount),u32(leaf.index),u32(leaf.proof.length),...leaf.proof.map(hex=>Buffer.from(hex,'hex'))])}))}));
  const tx=rewardBatchTransaction(prepared,x.payer.publicKey,Keypair.generate().publicKey.toBase58());
  const connection={getFeeForMessage:async()=>({value:5000}),getMultipleAccountsInfo:async()=>{throw Error('Empty account RPC must be skipped.');},
   getMinimumBalanceForRentExemption:async()=>{throw Error('Payouts create no accounts.');},getBalance:async()=>3500000000,
   simulateTransaction:async()=>({value:{err:null,accounts:[{lamports:3499995000}]}})};
  const guard=createFreshQaBonusSignerGuard({...x,authority:x.payer,connection,rewardStore:{read:async()=>({})}});
  tx.addSignature(x.payer.publicKey,Buffer.from(await guard.authority.remoteSign(tx.serializeMessage(),'legacy')));
  assert.equal(tx.verifySignatures(),true);const authorized=guard.authorizeWire(tx.serialize());
  assert.equal(authorized.maxCostLamports,'5000');assert.equal(authorized.rentLamports,'0');assert.deepEqual(authorized.instructions,Array(count).fill('payout_bitmap_sol'));
 }
});
test('a source-wide durable run lock excludes a second helper before any financial work',async()=>{
 const ledger={},rewardStore={transaction:async change=>change(ledger)},context={source:'2'.repeat(88),mint:'mint',day:'day'};
 let finish,started;const ready=new Promise(resolve=>{started=resolve;});
 const first=withFreshQaBonusRun({rewardStore,context,hash:'a'.repeat(64)},async()=>{started();await new Promise(resolve=>{finish=resolve;});return'first';});
 await ready;
 await assert.rejects(withFreshQaBonusRun({rewardStore,context,hash:'a'.repeat(64)},async()=>{throw Error('Lock bypassed.');}),/Another helper owns/);
 finish();assert.equal(await first,'first');assert.equal(ledger.freshQaBonusRuns[context.source].status,'released');
});

test('JSON-persisted malformed run and transaction containers stop before financial work',async()=>{
 for(const name of ['freshQaBonusRuns','freshQaBonusTransactions'])for(const value of [[],null,'invalid']){
  let disk=JSON.stringify({[name]:value}),worked=0;
  const rewardStore={transaction:async change=>{const ledger=JSON.parse(disk);const result=await change(ledger);disk=JSON.stringify(ledger);return result;}};
  await assert.rejects(withFreshQaBonusRun({rewardStore,context:{source:'source',mint:'mint',day:'day'},hash:'a'.repeat(64)},async()=>{worked++;}));
  assert.equal(worked,0);assert.deepEqual(JSON.parse(disk),{[name]:value});
 }
});

test('a present malformed keyed run is never replaced before financial work',async()=>{
 for(const value of [null,false,0,'',[]]){
  let disk=JSON.stringify({freshQaBonusRuns:{source:value}}),worked=0;
  const rewardStore={transaction:async change=>{const ledger=JSON.parse(disk);const result=await change(ledger);disk=JSON.stringify(ledger);return result;}};
  await assert.rejects(withFreshQaBonusRun({rewardStore,context:{source:'source',mint:'mint',day:'day'},hash:'a'.repeat(64)},async()=>{worked++;}));
  assert.equal(worked,0);assert.deepEqual(JSON.parse(disk),{freshQaBonusRuns:{source:value}});
 }
});
