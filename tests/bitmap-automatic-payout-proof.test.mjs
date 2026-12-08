import test from 'node:test';import assert from 'node:assert/strict';
import {Keypair,PublicKey,SystemProgram,Transaction,TransactionInstruction} from '@solana/web3.js';
import {buildRewardManifest} from '../reward-merkle.js';
import {rewardAddresses,rewardReserveAddress} from '../server/automatic-reward-chain.mjs';
import {rewardDiscriminator} from '../server/reward-rent.mjs';
import {loadAutomaticPayoutProof} from '../server/x-auto-payouts.mjs';
const key=()=>Keypair.generate().publicKey;
function fixture(){
 const program=key(),authority=key(),mint=key(),recipients=[key(),key()];
 const manifest=buildRewardManifest({cycleId:'05'.repeat(32),asset:'SOL',allocations:recipients.map(recipient=>({recipient:String(recipient),amount:'100'}))});
 const{vault,cycle}=rewardAddresses({programId:program,authority,mint,cycleId:manifest.cycleId}),reserve=rewardReserveAddress({programId:program,vault,asset:'SOL'});
 const bytes=Buffer.alloc(179);rewardDiscriminator('account','RewardBitmapCycle').copy(bytes);vault.toBuffer().copy(bytes,8);
 Buffer.from(manifest.cycleId,'hex').copy(bytes,40);Buffer.from(manifest.root,'hex').copy(bytes,72);
 bytes.writeBigUInt64LE(200n,136);bytes.writeBigUInt64LE(200n,144);bytes.writeBigInt64LE(1000n,152);bytes.writeBigInt64LE(1000n,160);
 bytes.writeUInt32LE(2,168);bytes[173]=1;bytes.writeUInt32LE(1,174);bytes[178]=3;
 const transaction=new Transaction({feePayer:authority,recentBlockhash:key().toBase58()});
 for(const leaf of manifest.leaves){const data=Buffer.alloc(24);rewardDiscriminator('global','payout_bitmap_sol').copy(data);data.writeBigUInt64LE(BigInt(leaf.amount),8);data.writeUInt32LE(leaf.index,16);data.writeUInt32LE(leaf.proof.length,20);
  transaction.add(new TransactionInstruction({programId:program,keys:[authority,vault,reserve,cycle,new PublicKey(leaf.recipient),SystemProgram.programId].map((pubkey,index)=>({pubkey,isSigner:index===0,isWritable:index<5})),data:Buffer.concat([data,...leaf.proof.map(hex=>Buffer.from(hex,'hex'))])}));}
 const message=transaction.compileMessage(),pre=message.accountKeys.map(()=>1000000),post=[...pre];
 post[0]-=5000;post[message.accountKeys.findIndex(k=>k.equals(vault))]-=200;
 for(const recipient of recipients)post[message.accountKeys.findIndex(k=>k.equals(recipient))]+=100;
 const tx={slot:20,blockTime:1001,transaction:{signatures:['sig'],message},meta:{err:null,fee:5000,preBalances:pre,postBalances:post}};
 const schedule={id:'holder',mint:String(mint),kind:'holder',asset:'SOL',receiptMode:'bitmap',status:'paid',cutoffAt:1000,payoutAt:1000,
  cycle:String(cycle),manifest,payments:Object.fromEntries(manifest.leaves.map(leaf=>[leaf.recipient,{status:'paid',signature:'sig',amount:leaf.amount,amountReceived:leaf.amount,payment:String(cycle),finalized:true,balanceDeltaVerified:true,bitmap:true}]))};
 const connection={getAccountInfo:async address=>{assert.equal(String(address),String(cycle),'Bitmap proof must not read a legacy payment account.');return{owner:program,data:bytes};},getTransaction:async()=>tx};
 return{programId:String(program),authority:String(authority),schedule,connection,recipient:manifest.leaves[0].recipient,bytes,tx,cycle,vault};
}
test('automatic holder verifier proves actual shared bitmap batches and exact per-recipient credits',async()=>{
 const x=fixture(),proof=await loadAutomaticPayoutProof(x);assert.equal(proof.amount,'100');assert.equal(proof.paymentAccount,String(x.cycle));assert.equal(proof.signature,'sig');
});
test('bitmap automatic holder proof rejects changed cycle, paid bit, instruction and transfer evidence',async()=>{
 for(const mutate of [x=>{x.bytes[178]=0;},x=>{x.bytes[72]^=1;},x=>{x.bytes.writeBigUInt64LE(99n,144);},
  x=>{x.schedule.payments[x.recipient].payment=String(key());},x=>{x.tx.meta.postBalances[x.tx.transaction.message.accountKeys.findIndex(k=>String(k)===x.recipient)]--;},
  x=>{x.tx.transaction.message.instructions[0].accounts[2]=0;},x=>{x.tx.meta.preBalances[0]=2**53;},x=>{x.tx.meta.err={InstructionError:[0,'failure']};}]){
  const x=fixture();mutate(x);await assert.rejects(loadAutomaticPayoutProof(x),undefined,mutate.toString());
 }
});

test('expired bitmap cycles preserve historical paid-leaf proofs while rejecting unpaid leaves',async()=>{
 const x=fixture(),other=x.schedule.manifest.leaves[1].recipient,message=x.tx.transaction.message;
 x.bytes[173]=0;x.bytes[178]=1;x.bytes.writeBigUInt64LE(100n,144);
 message.instructions.splice(1);x.tx.meta.postBalances[message.accountKeys.findIndex(k=>k.equals(x.vault))]+=100;
 x.tx.meta.postBalances[message.accountKeys.findIndex(k=>String(k)===other)]-=100;
 assert.equal((await loadAutomaticPayoutProof(x)).amount,'100');
 await assert.rejects(loadAutomaticPayoutProof({...x,recipient:other}),/bitmap entitlement/);
 x.bytes[173]=2;await assert.rejects(loadAutomaticPayoutProof(x),/bitmap|flag/i);
});

