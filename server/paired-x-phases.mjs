// Exact dedicated X ABI. No signer, send callback, store mutation or generic X admission.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey,SystemProgram,TransactionInstruction} from '@solana/web3.js';
import {createAssociatedTokenAccountIdempotentInstruction} from '@solana/spl-token';
import {parseCycleFields,parseReserve} from './reward-account-codec.mjs';
import {requirePairedXContext} from './paired-x-context.mjs';
import {pairedClaimExact,pairedClaimDigest,requirePairedClaimOriginal,requirePairedTokenAccount,requirePairedRewardVault} from './paired-claim-intent.mjs';
import {verifyPairedClaimPhase} from './paired-claim-native-proof.mjs';
import {quotePairedClaimCosts} from './paired-claim-costs.mjs';
import {requirePayoutAttempt,finalizedPayoutAttempt,payoutIntentHash} from './reward-payout-journal.mjs';
import {expiryObjectHash} from './reward-expiry-attempt.mjs';

const key=v=>new PublicKey(v),disc=v=>createHash('sha256').update(v).digest().subarray(0,8);
const number=(n,size,signed=false)=>{const b=Buffer.alloc(size);if(size===4)b.writeUInt32LE(n);else if(signed)b.writeBigInt64LE(BigInt(n));else b.writeBigUInt64LE(BigInt(n));return b;};
const owned=(a,i,size)=>a?.owner.equals(key(i.programId))&&a.executable===false&&a.data.length===size;
export const pairedXPhase=phase=>['reserve','cycle','payout'].includes(phase);
export function requirePairedXReserve(account,intent,context){
 const r=parseReserve(account),[,bump]=PublicKey.findProgramAddressSync([Buffer.from('reward-reserve-v1'),key(context.addresses.vault).toBuffer(),key(intent.quoteMint).toBuffer()],key(intent.programId));
 assert(owned(account,intent,81)&&r?.vault===context.addresses.vault&&r.asset===intent.quoteMint&&r.bump===bump,'Paired X reserve differs.');return r;
}
export function requirePairedXCycle(account,intent,context){
 const r=parseCycleFields(account),[,bump]=PublicKey.findProgramAddressSync([Buffer.from('reward-cycle-v1'),key(context.addresses.vault).toBuffer(),Buffer.from(context.cycleId,'hex')],key(intent.programId));
 assert(owned(account,intent,174)&&r?.receiptMode==='legacy'&&r.vault===context.addresses.vault&&r.cycleId===context.cycleId&&r.root===context.root&&r.asset===intent.quoteMint&&r.totalAmount===intent.amountUnits&&r.cutoffAt===context.cutoffAt&&r.payoutAt===context.payoutAt&&r.leafCount===1&&account.data[172]===bump&&[0,1].includes(account.data[173]),'Paired X cycle differs.');
 assert(r.distributedAmount==='0'||r.distributedAmount===intent.amountUnits,'A single-leaf paired cycle has only unpaid/fully paid states.');return r;
}
export function requirePairedXPreparation({intent,phase,before,get}){
 assert(pairedXPhase(phase)&&intent.kind==='x');pairedClaimExact(before.pairedX,['context','contextHash','fundingBefore','fundingOriginal']);
 const x=before.pairedX,c=x.context,{contextHash,plan}=requirePairedXContext(c,{intent});assert.equal(x.contextHash,contextHash);
 assert(before.slot>=c.fundingSlot);assert.deepEqual(before.priority,{units:0,microLamports:'0'},'Downstream X priority prefix is not supported by retained payout ABI.');
 const funding=requirePairedClaimOriginal({intent,phase:'funding',before:x.fundingBefore,original:x.fundingOriginal});
 assert(funding.cryptographicallyComplete&&funding.signature===c.fundingSignature&&funding.messageHash===c.fundingMessageHash&&funding.wireHash===c.fundingWireHash,'Paired X funding original differs.');
 requirePairedRewardVault(get(c.addresses.vault),intent);
 const source=requirePairedTokenAccount(get(c.addresses.vaultToken),intent,c.addresses.vaultToken,c.addresses.vault);
 if(phase==='reserve')assert(!get(c.addresses.reserve),'Existing reserve must be authenticated without a new setup original.');
 else{
  const reserve=requirePairedXReserve(get(c.addresses.reserve),intent,c);
  if(phase==='cycle'){assert(!get(c.addresses.cycle));assert(source.amount>=BigInt(reserve.outstanding)+BigInt(intent.amountUnits),'Paired X unreserved funds unavailable.');}
  else{
   const cycle=requirePairedXCycle(get(c.addresses.cycle),intent,c);assert(cycle.reserved&&cycle.distributedAmount==='0'&&BigInt(reserve.outstanding)>=BigInt(intent.amountUnits)&&source.amount>=BigInt(intent.amountUnits));
   assert(!get(c.addresses.payment),'Paired X payment already exists.');const dest=get(c.addresses.destination);if(dest)requirePairedTokenAccount(dest,intent,c.addresses.destination,intent.wallet);
  }
 }
 return{context:c,plan};
}
export function pairedXInstructions({intent,phase,before}){
 const c=before.pairedX.context,a=c.addresses,meta=(v,sign=false,write=false)=>({pubkey:key(v),isSigner:sign,isWritable:write}),base=[meta(intent.authority,true,true),meta(a.vault)];
 if(phase==='reserve')return[new TransactionInstruction({programId:key(intent.programId),keys:[...base,meta(a.reserve,false,true),meta(intent.addresses.global),meta(String(SystemProgram.programId))],data:Buffer.concat([disc('global:initialize_reward_reserve'),key(intent.quoteMint).toBuffer()])})];
 if(phase==='cycle')return[new TransactionInstruction({programId:key(intent.programId),keys:[...base,meta(a.reserve,false,true),meta(a.cycle,false,true),meta(intent.quoteMint),meta(a.vaultToken),meta(intent.addresses.global),meta(String(SystemProgram.programId))],data:Buffer.concat([disc('global:create_reward_cycle_token'),Buffer.from(c.cycleId,'hex'),Buffer.from(c.root,'hex'),key(intent.quoteMint).toBuffer(),number(intent.amountUnits,8),number(c.cutoffAt,8,true),number(c.payoutAt,8,true),number(1,4)])})];
 assert.equal(phase,'payout');return[createAssociatedTokenAccountIdempotentInstruction(key(intent.authority),key(a.destination),key(intent.wallet),key(intent.quoteMint),key(intent.tokenProgram)),new TransactionInstruction({programId:key(intent.programId),keys:[...base,meta(a.reserve,false,true),meta(a.cycle,false,true),meta(intent.wallet),meta(intent.quoteMint),meta(a.vaultToken,false,true),meta(a.destination,false,true),meta(a.payment,false,true),meta(intent.tokenProgram),meta(String(SystemProgram.programId))],data:Buffer.concat([disc('global:payout_reward_token'),number(intent.amountUnits,8),number(0,4),number(0,4)])})];
}
function payoutAttempt({intent,before,original}){
 const {plan}=requirePairedXContext(before.pairedX.context,{intent}),c=before.pairedX.context,quote=quotePairedClaimCosts({intent,phase:'payout',before}),saved=requirePairedClaimOriginal({intent,phase:'payout',before,original}),leaf=plan.manifest.leaves[0];
 const account=a=>{const r=before.accounts[a];return{owner:r.owner,executable:r.executable,dataBase64:r.dataBase64};};
 const snapshot={vault:c.addresses.vault,reserve:c.addresses.reserve,payment:c.addresses.payment,originalAuthority:intent.authority,slot:before.slot,
  feeLamports:Number(quote.networkFeeLamports),receiptRentLamports:Number(quote.rentItems.find(r=>r.kind==='payment').lamports),tokenRentLamports:Number(quote.rentItems.find(r=>r.kind==='destination-ata')?.lamports||'0'),
  cycleInfo:account(c.addresses.cycle),reserveInfo:account(c.addresses.reserve),tokenProgram:intent.tokenProgram};
 assert([snapshot.feeLamports,snapshot.receiptRentLamports,snapshot.tokenRentLamports].every(Number.isSafeInteger));
 const attempt={version:1,state:'prepared',cluster:'devnet',genesisHash:intent.genesisHash,programId:intent.programId,programDataSha256:intent.programDataSha256,intentHash:payoutIntentHash(plan,leaf),before:snapshot,snapshotHash:expiryObjectHash(snapshot),transactionBase64:original.transactionBase64,signature:saved.signature,messageHash:saved.messageHash,blockhash:before.blockhash,lastValidBlockHeight:before.lastValidBlockHeight};
 return{plan,leaf,attempt};
}
export async function verifyPairedXNativeState({connection,intent,phase,before,original,expectedContext,tx,get}){
 const x=before.pairedX,c=x.context;let paymentPaidAt;
 const fundingProof=await verifyPairedClaimPhase({connection,intent,phase:'funding',before:x.fundingBefore,original:x.fundingOriginal,expectedContext});assert(fundingProof,'Paired X archived funding no longer natively verifiable.');
 requirePairedXContext(c,{intent,fundingProof});requirePairedRewardVault(get(c.addresses.vault),intent);
 const reserve=requirePairedXReserve(get(c.addresses.reserve),intent,c);
 requirePairedTokenAccount(get(c.addresses.vaultToken),intent,c.addresses.vaultToken,c.addresses.vault);
 if(phase!=='reserve'){
  const cycle=requirePairedXCycle(get(c.addresses.cycle),intent,c);assert(cycle.reserved,'Paired X cycle was retired.');
  const previous=requirePairedXReserve({owner:key(before.accounts[c.addresses.reserve].owner),executable:false,data:Buffer.from(before.accounts[c.addresses.reserve].dataBase64,'base64')},intent,c);
  if(phase==='cycle')assert(BigInt(reserve.outstanding)+BigInt(cycle.distributedAmount)>=BigInt(previous.outstanding)+BigInt(intent.amountUnits),'Paired X cycle commitment not established.');
  else{
   const {plan,leaf,attempt}=payoutAttempt({intent,before,original}),options={connection,plan,leaf,programId:intent.programId,currentAuthority:intent.authority,cluster:'devnet',expectedProgramDataSha256:intent.programDataSha256};
   requirePayoutAttempt(attempt,options);assert(await finalizedPayoutAttempt({...options,attempt}),'Exact native paired X payout evidence unavailable.');
   const payment=get(c.addresses.payment),b=payment?.data;
   assert(owned(payment,intent,100)&&b.subarray(0,8).equals(disc('account:RewardPayment'))&&b.subarray(8,40).equals(key(c.addresses.cycle).toBuffer())&&b.subarray(40,72).equals(key(intent.wallet).toBuffer())&&b.readBigUInt64LE(72)===BigInt(intent.amountUnits)&&b.readUInt32LE(80)===0&&b.readBigInt64LE(84)>0n&&b.readBigUInt64LE(92)===BigInt(intent.amountUnits));
   assert(tx.blockTime>=c.payoutAt&&b.readBigInt64LE(84)>=BigInt(c.payoutAt),'Native paired X payment precedes its policy time.');paymentPaidAt=String(b.readBigInt64LE(84));
   requirePairedTokenAccount(get(c.addresses.destination),intent,c.addresses.destination,intent.wallet);
  }
 }
 return{pairedXContextHash:x.contextHash,fundingProofHash:c.fundingProofHash,...(paymentPaidAt?{paymentPaidAt}:{})};
}
