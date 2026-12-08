import assert from 'node:assert/strict';
import {Keypair,PublicKey,SystemProgram,Transaction} from '@solana/web3.js';
import nacl from 'tweetnacl';
import {getAssociatedTokenAddressSync,TOKEN_PROGRAM_ID} from '@solana/spl-token';
import bs58 from 'bs58';
import {createPayoutFixture} from './reward-payout-fixture-core.mjs';
import {devnetPayoutContext} from './devnet-payout-context.mjs';
import {rewardDiscriminator} from '../../server/reward-rent.mjs';
import {createAutomaticRewardChain} from '../../server/automatic-reward-chain.mjs';
import {buildRewardManifest} from '../../reward-merkle.js';

// Real production chain, SDK messages, PDAs and account/program codecs. The
// bank and keys are offline fixtures; nothing is submitted to a network.
export function bitmapPayoutFixture({asset='SOL',count=2}={}){
 const f=createPayoutFixture(devnetPayoutContext(),{asset,tokenProgram:TOKEN_PROGRAM_ID});
 if(count===4)f.plan.manifest=buildRewardManifest({cycleId:f.plan.manifest.cycleId,asset,allocations:[...f.plan.manifest.leaves.map(l=>({recipient:l.recipient,amount:l.amount})),
  ...[40,41].map(seed=>({recipient:String(Keypair.fromSeed(new Uint8Array(32).fill(seed)).publicKey),amount:'50'}))]});
 f.plan.receiptMode='bitmap';f.plan.kind='community';f.plan.payments={};
 const old=f.rows.get(String(f.cycle)).data,bytes=Buffer.alloc(179);old.copy(bytes);
 rewardDiscriminator('account','RewardBitmapCycle').copy(bytes);Buffer.from(f.plan.manifest.root,'hex').copy(bytes,72);
 bytes.writeBigUInt64LE(BigInt(f.plan.manifest.totalAmount),136);bytes.writeBigUInt64LE(0n,144);bytes.writeUInt32LE(count,168);bytes.writeUInt32LE(1,174);bytes[178]=0;
 f.rows.get(String(f.cycle)).data=bytes;f.rows.get(String(f.reserve)).data.writeBigUInt64LE(BigInt(f.plan.manifest.totalAmount)+41n,72);
 for(const leaf of f.plan.manifest.leaves){f.rows.delete(String(f.payment(leaf)));
  f.rows.set(leaf.recipient,{owner:SystemProgram.programId,data:Buffer.alloc(0),lamports:1000000,executable:false});}
 const clone=value=>JSON.parse(JSON.stringify(value));let state=clone({schedules:{[f.plan.id]:f.plan}});
 f.store={read:async()=>clone(state),readSchedule:async id=>clone(state.schedules[id]),transaction:async change=>{
  const draft=clone(state),result=await change(draft);await f.beforeCommit?.(draft,state);state=clone(draft);return result;}};
 f.state=()=>state;f.messageHashes=[];f.signingCalls=0;
 f.connection.simulateTransaction=async()=>({value:{err:null,unitsConsumed:10000}});
 f.connection.getSignaturesForAddress=async()=>f.signature?[{signature:f.signature,err:null,confirmationStatus:'finalized'}]:[];
 const readBalance=key=>f.rows.get(String(key))?.lamports??f.balances.get(String(key))??0;
 const addBalance=(key,amount)=>{const a=f.rows.get(String(key));if(a)a.lamports+=amount;else f.balances.set(String(key),readBalance(key)+amount);};
 f.land=()=>{
  const tx=Transaction.from(f.wire),message=tx.compileMessage(),pre=message.accountKeys.map(readBalance),preToken=new Map(f.tokens);
  let rent=0,total=0n;
  for(const ix of tx.instructions.filter(ix=>ix.programId.equals(f.program))){
   const amount=ix.data.readBigUInt64LE(8),index=ix.data.readUInt32LE(16),recipient=ix.keys[4].pubkey;
   assert.equal((bytes[178]>>index)&1,0,'A bitmap leaf may be credited once.');bytes[178]|=1<<index;total+=amount;
   if(asset==='SOL'){addBalance(f.vault,-Number(amount));addBalance(recipient,Number(amount));}
   else{const source=ix.keys[6].pubkey,dest=ix.keys[7].pubkey;
    if(!f.tokens.has(String(dest))){rent+=1000;addBalance(dest,1000);}
    f.tokens.set(String(source),f.tokens.get(String(source))-amount);f.tokens.set(String(dest),(f.tokens.get(String(dest))||0n)+amount);}
  }
  bytes.writeBigUInt64LE(bytes.readBigUInt64LE(144)+total,144);const liability=f.rows.get(String(f.reserve)).data;liability.writeBigUInt64LE(liability.readBigUInt64LE(72)-total,72);
  addBalance(f.operator,-5000-rent);const post=message.accountKeys.map(readBalance);
  const tokenRows=values=>message.accountKeys.flatMap((key,accountIndex)=>values.has(String(key))?[{accountIndex,mint:asset,uiTokenAmount:{amount:String(values.get(String(key)))}}]:[]);
  f.payoutTransaction={slot:f.slot,blockTime:200010,transaction:{signatures:[f.signature],message},meta:{err:null,fee:5000,preBalances:pre,postBalances:post,
   preTokenBalances:tokenRows(preToken),postTokenBalances:tokenRows(f.tokens)}};
  f.landed=true;
 };
 f.connection.sendRawTransaction=async wire=>{
  const tx=Transaction.from(wire);assert(tx.verifySignatures());await f.beforeSend?.(wire);f.sends++;f.wire=Buffer.from(wire);f.signature=bs58.encode(tx.signature);
  if(f.autoLand)f.land();if(f.transportFailure)throw Error('network timeout after bitmap submission');return f.signature;
 };
 f.connection.getSignatureStatuses=async()=>({context:{slot:f.slot},value:[f.landed?{slot:f.slot,err:null,confirmationStatus:'finalized'}:null]});
 const signer=Keypair.fromSeed(new Uint8Array(32).fill(33));
 f.chain=()=>createAutomaticRewardChain({connection:f.connection,programId:f.program,cluster:'devnet',expectedProgramDataSha256:f.release.programDataSha256,
  authority:{publicKey:signer.publicKey,remoteSign:async bytes=>{f.signingCalls++;return nacl.sign.detached(bytes,signer.secretKey);}}});
 if(asset!=='SOL')for(const leaf of f.plan.manifest.leaves){const dest=getAssociatedTokenAddressSync(new PublicKey(asset),new PublicKey(leaf.recipient),true,TOKEN_PROGRAM_ID);f.tokens.delete(String(dest));}
 return f;
}
