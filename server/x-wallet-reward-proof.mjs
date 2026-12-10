import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey,SystemProgram,Transaction,TransactionInstruction} from '@solana/web3.js';
import bs58 from 'bs58';
import {SOLANA_GENESIS} from '../solana-network.js';
import {SOL_ASSET_MINT,verifyRewardProof} from '../reward-merkle.js';
import {inspectClaimWalletMessage} from '../launch-wallet-message.js';
import {expiryObjectHash,finalizedRewardProgramContext} from './reward-expiry-attempt.mjs';
import {parseCycleFields,parseReserve,parsePayment} from './reward-account-codec.mjs';

export const X_WALLET_FEE_MODE='recipient-wallet-v1';
export const X_WALLET_MAX_PRIORITY=5000000;
const key=v=>new PublicKey(v),hash=v=>createHash('sha256').update(v).digest('hex');
const disc=(kind,name)=>createHash('sha256').update(kind+':'+name).digest().subarray(0,8);
const integer=(n,signed=false,size=8)=>{const b=Buffer.alloc(size);if(size===4)b.writeUInt32LE(n);else if(signed)b.writeBigInt64LE(BigInt(n));else b.writeBigUInt64LE(BigInt(n));return b;};
const pda=(program,...seeds)=>PublicKey.findProgramAddressSync(seeds,key(program));
const exactKey=v=>{assert(typeof v==='string'&&String(key(v))===v);return v;};
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const intent=plan=>({id:plan.id,kind:plan.kind,cluster:plan.cluster,genesisHash:plan.genesisHash,mint:plan.mint,asset:plan.asset,sourceId:plan.sourceId,
 fundingSignature:plan.fundingSignature,batch:plan.batch,cutoffAt:plan.cutoffAt,payoutAt:plan.payoutAt,manifest:plan.manifest,feePayerMode:plan.feePayerMode,xClaim:plan.xClaim});
export function xWalletContext(plan,{programId,authority,programDataSha256}){
 assert(plan?.kind==='x'&&plan.cluster==='devnet'&&(!plan.genesisHash||plan.genesisHash===SOLANA_GENESIS.devnet)&&plan.asset==='SOL'
  &&plan.manifest?.asset==='SOL'&&plan.feePayerMode===X_WALLET_FEE_MODE,'Explicit Devnet X wallet-fee intent required.');
 assert(typeof plan.id==='string'&&plan.id.startsWith('direct:x:')&&typeof plan.sourceId==='string'&&plan.sourceId.length>0
  &&typeof plan.fundingSignature==='string'&&plan.fundingSignature.length>0&&hex(programDataSha256));
 assert(plan.manifest.leaves?.length===1&&plan.manifest.totalAmount===plan.manifest.leaves[0].amount&&BigInt(plan.manifest.totalAmount)>0n
  &&hex(plan.manifest.cycleId)&&hex(plan.manifest.root)&&Number.isSafeInteger(plan.cutoffAt)&&Number.isSafeInteger(plan.payoutAt));
 const leaf=plan.manifest.leaves[0],wallet=exactKey(plan.xClaim?.wallet);assert(wallet===leaf.recipient&&typeof plan.xClaim.userId==='string'&&plan.xClaim.userId.length>0&&hex(plan.xClaim.sourceHash));
 assert(verifyRewardProof({cycleId:plan.manifest.cycleId,asset:'SOL',...leaf,root:plan.manifest.root}));
 programId=exactKey(programId);authority=exactKey(authority);exactKey(plan.mint);
 assert(new Set([wallet,authority,programId]).size===3&&PublicKey.isOnCurve(key(wallet).toBytes())&&PublicKey.isOnCurve(key(authority).toBytes()));
 const value={version:1,cluster:'devnet',genesisHash:SOLANA_GENESIS.devnet,programId,authority,wallet,programDataSha256,planHash:expiryObjectHash(intent(plan))};
 return{...value,hash:expiryObjectHash(value)};
}
export function xWalletAddresses(plan,context){
 const program=key(context.programId),operator=key(context.authority),mint=key(plan.mint),[vault,vaultBump]=pda(program,Buffer.from('reward-vault-v1'),operator.toBuffer(),mint.toBuffer());
 const [reserve]=pda(program,Buffer.from('reward-reserve-v1'),vault.toBuffer(),key(SOL_ASSET_MINT).toBuffer()),[cycle]=pda(program,Buffer.from('reward-cycle-v1'),vault.toBuffer(),Buffer.from(plan.manifest.cycleId,'hex'));
 const [payment]=pda(program,Buffer.from('reward-payment-v1'),cycle.toBuffer(),key(context.wallet).toBuffer()),[router]=pda(program,Buffer.from('funded-fee-router-v1'));
 return{program,operator,mint,vault,vaultBump,reserve,cycle,payment,router};
}
export function xWalletStageTransaction({plan,context,phase,blockhash}){
 assert.deepEqual(xWalletContext(plan,context),context,'X claim immutable source changed.');
 const a=xWalletAddresses(plan,context),leaf=plan.manifest.leaves[0],meta=(pubkey,isWritable=false,isSigner=false)=>({pubkey,isSigner,isWritable});let keys,data;
 if(phase==='vault'){
  keys=[meta(a.operator,true,true),meta(a.mint),meta(a.vault,true),meta(a.router),meta(SystemProgram.programId)];data=disc('global','initialize_reward_vault');
 }else if(phase==='reserve'){
  keys=[meta(a.operator,true,true),meta(a.vault),meta(a.reserve,true),meta(a.router),meta(SystemProgram.programId)];data=Buffer.concat([disc('global','initialize_reward_reserve'),key(SOL_ASSET_MINT).toBuffer()]);
 }else if(phase==='cycle'){
  keys=[meta(a.operator,true,true),meta(a.vault),meta(a.reserve,true),meta(a.cycle,true),meta(a.router),meta(SystemProgram.programId)];
  data=Buffer.concat([disc('global','create_reward_cycle'),Buffer.from(plan.manifest.cycleId,'hex'),Buffer.from(plan.manifest.root,'hex'),key(SOL_ASSET_MINT).toBuffer(),integer(plan.manifest.totalAmount),integer(plan.cutoffAt,true),integer(plan.payoutAt,true),integer(1,false,4)]);
 }else{
  assert(phase==='payout');keys=[meta(a.operator,true,true),meta(a.vault,true),meta(a.reserve,true),meta(a.cycle,true),meta(key(context.wallet),true),meta(a.payment,true),meta(SystemProgram.programId)];
  data=Buffer.concat([disc('global','payout_reward_sol'),integer(leaf.amount),integer(leaf.index,false,4),integer(leaf.proof.length,false,4),...leaf.proof.map(v=>Buffer.from(v,'hex'))]);
 }
 return new Transaction({feePayer:key(context.wallet),recentBlockhash:blockhash||context.programId}).add(new TransactionInstruction({programId:a.program,keys,data}));
}
export function inspectXWalletStage(transaction,{plan,context}){
 assert(!transaction.feePayer||String(transaction.feePayer)===context.wallet,'X fee payer must be the bound receiving wallet.');
 const tx=new Transaction({feePayer:key(context.wallet),recentBlockhash:transaction.recentBlockhash||context.programId}).add(...transaction.instructions);
 for(const phase of ['vault','reserve','cycle','payout']){
  const expected=xWalletStageTransaction({plan,context,phase,blockhash:tx.recentBlockhash}),inspection=inspectClaimWalletMessage(expected.serializeMessage(),tx.serializeMessage());
  if(inspection.ok)return{phase,expected,inspection,rentSize:{vault:73,reserve:81,cycle:174,payout:100}[phase]};
 }
 throw Error('X claim transaction differs from its exact fixed setup/payout intent.');
}
export function requireXWalletOriginal(attempt,{plan,context}){
 assert(attempt?.version===1&&attempt.schema==='x-recipient-wallet-original-v1'&&attempt.contextHash===context.hash
  &&typeof attempt.transactionBase64==='string'&&attempt.transactionBase64.length<=1644&&Number.isSafeInteger(attempt.lastValidBlockHeight)&&attempt.lastValidBlockHeight>0);
 assert(Number.isSafeInteger(attempt.feeLamports)&&attempt.feeLamports>=10000&&attempt.feeLamports<=10000+X_WALLET_MAX_PRIORITY
  &&Number.isSafeInteger(attempt.rentLamports)&&attempt.rentLamports>0);
 const bytes=Buffer.from(attempt.transactionBase64,'base64');assert(bytes.length<=1232&&bytes.toString('base64')===attempt.transactionBase64);
 const transaction=Transaction.from(bytes),stage=inspectXWalletStage(transaction,{plan,context});
 assert(stage.phase===attempt.phase&&transaction.recentBlockhash===attempt.blockhash&&transaction.verifySignatures()
  &&transaction.signatures.length===2&&String(transaction.signatures[0].publicKey)===context.wallet&&String(transaction.signatures[1].publicKey)===context.authority);
 const signature=bs58.encode(transaction.signature),message=transaction.serializeMessage();
 if(attempt.signature!==undefined)assert(signature===attempt.signature);
 if(attempt.messageHash!==undefined)assert(hash(message)===attempt.messageHash);
 return{...stage,transaction,signature,message};
}

// A separate schema: old authority-paid original validators/hashes are untouched.
export async function verifyXWalletReceipt({connection,plan,context,attempt}){
 const original=requireXWalletOriginal(attempt,{plan,context}),status=await connection.getSignatureStatuses([original.signature],{searchTransactionHistory:true}),observed=status?.value?.[0];
 if(!observed||observed.confirmationStatus!=='finalized')return null;
 const tx=await connection.getTransaction(original.signature,{commitment:'finalized',maxSupportedTransactionVersion:0});if(!tx)return null;
 assert(Number.isSafeInteger(tx.slot)&&tx.slot>0&&observed.slot===tx.slot&&Number.isSafeInteger(status.context?.slot)&&status.context.slot>=tx.slot);
 const message=tx.transaction?.message,keys=message?.accountKeys;assert(Array.isArray(keys)&&Buffer.from(message.serialize()).equals(original.message)
  &&tx.transaction.signatures.length===2&&tx.transaction.signatures[0]===original.signature
  &&tx.transaction.signatures.every((s,i)=>s===bs58.encode(original.transaction.signatures[i].signature)));
 const m=tx.meta;assert(m&&expiryObjectHash(observed.err)===expiryObjectHash(m.err)&&m.preBalances?.length===keys.length&&m.postBalances?.length===keys.length
  &&[...m.preBalances,...m.postBalances].every(v=>Number.isSafeInteger(v)&&v>=0)&&m.fee===attempt.feeLamports);
 const expected=new Map(keys.map(k=>[String(k),0n])),add=(address,n)=>{const k=String(address);assert(expected.has(k));expected.set(k,expected.get(k)+n);};
 add(context.wallet,-BigInt(m.fee));const failed=m.err!==null,a=xWalletAddresses(plan,context),target={vault:a.vault,reserve:a.reserve,cycle:a.cycle,payout:a.payment}[attempt.phase];
 if(!failed){
  add(context.authority,-BigInt(attempt.rentLamports));add(target,BigInt(attempt.rentLamports));
  const targetIndex=keys.findIndex(k=>k.equals(target));assert(targetIndex>=0&&m.preBalances[targetIndex]===0&&m.postBalances[targetIndex]===attempt.rentLamports);
  if(attempt.phase==='payout'){add(a.vault,-BigInt(plan.manifest.totalAmount));add(context.wallet,BigInt(plan.manifest.totalAmount));}
 }
 assert(keys.every((k,i)=>BigInt(m.postBalances[i])-BigInt(m.preBalances[i])===expected.get(String(k))), 'X original native fee/rent/principal accounting differs.');
 assert(m.preBalances.reduce((s,n,i)=>s+BigInt(n)-BigInt(m.postBalances[i]),0n)===BigInt(m.fee));
 const code=await finalizedRewardProgramContext({connection,cluster:'devnet',programId:context.programId,expectedProgramDataSha256:context.programDataSha256,transactionSlot:tx.slot});
 const proof={version:1,schema:'x-recipient-wallet-proof-v1',phase:attempt.phase,contextHash:context.hash,signature:original.signature,messageHash:hash(original.message),
  finalized:true,transactionSlot:tx.slot,programDataContextSlot:code.programDataContextSlot,programId:context.programId,programDataSha256:context.programDataSha256,genesisHash:context.genesisHash,
  feePayer:context.wallet,networkFeeLamports:String(m.fee),feeLamports:m.fee,authorityAccountRentLamports:failed?'0':String(attempt.rentLamports),
  grossRewardLamports:!failed&&attempt.phase==='payout'?plan.manifest.totalAmount:'0',netRecipientCreditLamports:String((!failed&&attempt.phase==='payout'?BigInt(plan.manifest.totalAmount):0n)-BigInt(m.fee)),
  failed,error:structuredClone(m.err),balanceDeltaVerified:true,originalOnly:true};
 if(failed)return proof;
 const read=await connection.getAccountInfoAndContext(target,{commitment:'finalized',minContextSlot:code.programDataContextSlot}),account=read.value;
 assert(Number.isSafeInteger(read.context?.slot)&&read.context.slot>=code.programDataContextSlot&&account?.owner.equals(a.program)&&account.executable===false&&account.data.length==={vault:73,reserve:81,cycle:174,payout:100}[attempt.phase]);
 if(attempt.phase==='vault')assert(account.data.subarray(0,8).equals(disc('account','RewardVault'))&&account.data.subarray(8,40).equals(a.operator.toBuffer())&&account.data.subarray(40,72).equals(a.mint.toBuffer())&&account.data[72]===a.vaultBump);
 else if(attempt.phase==='reserve'){const reserve=parseReserve(account);assert(reserve?.vault===String(a.vault)&&reserve.asset===SOL_ASSET_MINT);}
 else if(attempt.phase==='cycle'){const cycle=parseCycleFields(account);assert(cycle?.reserved&&cycle.receiptMode==='legacy'&&cycle.vault===String(a.vault)&&cycle.cycleId===plan.manifest.cycleId&&cycle.root===plan.manifest.root&&cycle.asset==='SOL'&&cycle.totalAmount===plan.manifest.totalAmount&&cycle.cutoffAt===plan.cutoffAt&&cycle.payoutAt===plan.payoutAt&&cycle.leafCount===1);}
 else{const payment=parsePayment(account),leaf=plan.manifest.leaves[0];assert(payment?.cycle===String(a.cycle)&&payment.recipient===context.wallet&&payment.amount===leaf.amount&&payment.receivedAmount===leaf.amount&&payment.leafIndex===leaf.index);
  Object.assign(proof,{amount:leaf.amount,amountReceived:leaf.amount,payment:String(a.payment),vaultBalanceDeltaVerified:true,xWalletTransactionVerified:true});}
 return{...proof,accountContextSlot:read.context.slot};
}
