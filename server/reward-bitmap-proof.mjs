import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {getAssociatedTokenAddressSync,NATIVE_MINT,NATIVE_MINT_2022} from '@solana/spl-token';
import {SOLANA_GENESIS} from '../solana-network.js';
import {requireBitmapPayoutAttempt} from './reward-bitmap-attempt.mjs';
import {rewardPayoutProof} from './reward-payout-evidence.mjs';
import {bitmapPaid} from './reward-rent.mjs';
import {finalizedRewardProgramContext} from './reward-expiry-attempt.mjs';
import {readCommittedRewardContext} from './reward-committed-context.mjs';

function nativeDeltas(tx,attempt,plan){
 const keys=tx.transaction.message.accountKeys,pre=tx.meta.preBalances,post=tx.meta.postBalances,b=attempt.before;
 const expected=new Map(keys.map(k=>[String(k),0n])),add=(key,n)=>{const name=String(key);assert(expected.has(name));expected.set(name,expected.get(name)+n);};
 let rent=0n;const sol=plan.manifest.asset==='SOL';
 for(const leaf of attempt.leaves){
  const amount=BigInt(leaf.amount);
  if(sol){add(b.vault,-amount);add(leaf.recipient,amount);}
  else{const token=new PublicKey(b.tokenProgram),mint=new PublicKey(plan.manifest.asset),dest=getAssociatedTokenAddressSync(mint,new PublicKey(leaf.recipient),true,token),index=keys.findIndex(k=>k.equals(dest));
   const existed=tx.meta.preTokenBalances?.some(row=>row.accountIndex===index&&row.mint===plan.manifest.asset);
   const deposit=existed?0n:BigInt(b.tokenRentLamports)>BigInt(pre[index])?BigInt(b.tokenRentLamports)-BigInt(pre[index]):0n;
   rent+=deposit;add(dest,deposit);
   if(mint.equals(NATIVE_MINT)||mint.equals(NATIVE_MINT_2022)){
    add(getAssociatedTokenAddressSync(mint,new PublicKey(b.vault),true,token),-amount);add(dest,amount);}
  }
 }
 add(keys[0],-BigInt(tx.meta.fee)-rent);
 return keys.every((key,index)=>BigInt(post[index])-BigInt(pre[index])===expected.get(String(key)));
}
export async function finalizedBitmapPayoutAttempt(options){
 try{
  const {connection,attempt,plan,programId,currentAuthority,cluster}=options,saved=requireBitmapPayoutAttempt(attempt,options);
  assert.equal(await connection.getGenesisHash(),SOLANA_GENESIS[cluster]);
  const [statuses,tx]=await Promise.all([connection.getSignatureStatuses([attempt.signature],{searchTransactionHistory:true}),
   connection.getTransaction(attempt.signature,{commitment:'finalized',maxSupportedTransactionVersion:1})]);
  const status=statuses.value?.[0];
  assert(tx?.meta?.err===null&&Number.isSafeInteger(tx.slot)&&tx.slot>=attempt.before.slot&&status?.confirmationStatus==='finalized'&&status.err===null
   &&status.slot===tx.slot&&Number.isSafeInteger(statuses.context?.slot)&&statuses.context.slot>=tx.slot
   &&Number.isSafeInteger(tx.blockTime)&&tx.blockTime>=plan.payoutAt&&tx.transaction.signatures?.length===1
   &&tx.transaction.signatures[0]===attempt.signature&&Buffer.from(tx.transaction.message.serialize()).equals(saved.message));
  const keys=tx.transaction.message.accountKeys;
  for(const balances of [tx.meta.preBalances,tx.meta.postBalances])assert(Array.isArray(balances)&&balances.length===keys.length&&balances.every(n=>Number.isSafeInteger(n)&&n>=0));
  assert(tx.meta.fee===attempt.before.feeLamports&&nativeDeltas(tx,attempt,plan),'Bitmap transaction custody or fee differs.');
  const context=await finalizedRewardProgramContext({...options,transactionSlot:tx.slot});
  const after=await readCommittedRewardContext({...options,readOnlyRecovery:true});
  const total=attempt.leaves.reduce((sum,leaf)=>sum+BigInt(leaf.amount),0n);
  assert(after.slot>=context.programDataContextSlot&&after.record.bitmap&&attempt.leaves.every(leaf=>bitmapPaid(after.record.bitmap,leaf.index))
   &&BigInt(after.record.distributedAmount)>=BigInt(saved.record.distributedAmount)+total
   &&BigInt(after.liability.outstanding)<=BigInt(saved.liability.outstanding)-total,'Bitmap transaction lacks its paid accounting transition.');
  const proofs={};for(const leaf of attempt.leaves){
   const proof=rewardPayoutProof(tx,{program:new PublicKey(programId),cycle:new PublicKey(plan.cycle),vault:new PublicKey(attempt.before.vault),manifest:plan.manifest,leaf,bitmap:true});
   assert(proof?.signature===attempt.signature&&proof.finalized&&proof.balanceDeltaVerified);
   proofs[leaf.recipient]={...proof,payment:plan.cycle,bitmap:true,messageHash:attempt.messageHash,payoutTransactionVerified:true,vaultBalanceDeltaVerified:true,
    programId:String(programId),genesisHash:SOLANA_GENESIS[cluster],programDataSha256:options.expectedProgramDataSha256,
    transactionSlot:tx.slot,programDataContextSlot:context.programDataContextSlot,accountContextSlot:after.slot,
    batch:{recipients:attempt.leaves.length,feeLamports:String(tx.meta.fee),slot:tx.slot}};
  }
  return proofs;
 }catch{return null;}
}
