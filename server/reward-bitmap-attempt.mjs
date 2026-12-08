import assert from 'node:assert/strict';
import {PublicKey,SystemProgram,Transaction,TransactionInstruction} from '@solana/web3.js';
import {createAssociatedTokenAccountIdempotentInstruction,getAssociatedTokenAddressSync,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import bs58 from 'bs58';
import {SOLANA_GENESIS} from '../solana-network.js';
import {SOL_ASSET_MINT,verifyRewardProof} from '../reward-merkle.js';
import {rewardDiscriminator,bitmapPaid} from './reward-rent.mjs';
import {parseCycleFields,parseReserve} from './reward-account-codec.mjs';
import {expiryDigest,expiryObjectHash} from './reward-expiry-attempt.mjs';
import {payoutIntentFields} from './reward-payout-intent-fields.mjs';
import {financialRecordNetwork} from './financial-network.mjs';
import {rewardBatchTransaction} from './reward-batch.mjs';

const key=value=>new PublicKey(value),pda=(program,...seeds)=>PublicKey.findProgramAddressSync(seeds,key(program));
export const bitmapIntentHash=(plan,leaves)=>expiryObjectHash(leaves.map(leaf=>payoutIntentFields(plan,leaf)));
export const bitmapAccountSnapshot=a=>({owner:String(a.owner),executable:a.executable,dataBase64:Buffer.from(a.data).toString('base64')});
const restore=a=>{assert(typeof a?.dataBase64==='string'&&a.dataBase64.length<=12000,'Bounded bitmap snapshot required.');
 const data=Buffer.from(a.dataBase64,'base64');assert(data.toString('base64')===a.dataBase64);return{...a,owner:key(a.owner),data};};
export function bitmapCanonicalRows({plan,leaves,programId,currentAuthority,before}){
 const sol=plan.manifest.asset==='SOL',operator=key(currentAuthority),program=key(programId),vault=key(before.vault),cycle=key(plan.cycle),reserve=key(before.reserve);
 const token=sol?null:key(before.tokenProgram),asset=sol?null:key(plan.manifest.asset);
 if(token)assert(token.equals(TOKEN_PROGRAM_ID)||token.equals(TOKEN_2022_PROGRAM_ID));
 return leaves.map(leaf=>{const recipient=key(leaf.recipient),transaction=new Transaction();
  const keys=[operator,vault,reserve,cycle,recipient].map((pubkey,i)=>({pubkey,isSigner:i===0,isWritable:i===0||i===2||i===3||sol}));
  if(sol)keys.push({pubkey:SystemProgram.programId,isSigner:false,isWritable:false});
  else{const source=getAssociatedTokenAddressSync(asset,vault,true,token),destination=getAssociatedTokenAddressSync(asset,recipient,true,token);
   transaction.add(createAssociatedTokenAccountIdempotentInstruction(operator,destination,recipient,asset,token));
   keys.push(...[asset,source,destination,token,SystemProgram.programId].map((pubkey,i)=>({pubkey,isSigner:false,isWritable:i===1||i===2})));}
  const head=Buffer.alloc(24);rewardDiscriminator('global',sol?'payout_bitmap_sol':'payout_bitmap_token').copy(head);
  head.writeBigUInt64LE(BigInt(leaf.amount),8);head.writeUInt32LE(leaf.index,16);head.writeUInt32LE(leaf.proof.length,20);
  transaction.add(new TransactionInstruction({programId:program,keys,data:Buffer.concat([head,...leaf.proof.map(hex=>Buffer.from(hex,'hex'))])}));
  return{leaf,transaction};});
}
export function requireBitmapPayoutAttempt(attempt,{plan,programId,currentAuthority,cluster,expectedProgramDataSha256}){
 assert(cluster==='devnet'&&financialRecordNetwork(plan,cluster,{legacyDevnet:true}),'Bitmap attempt requires its original Devnet network.');
 assert(attempt?.version===1&&attempt.mode==='bitmap'&&['prepared','verified'].includes(attempt.state)
  &&attempt.cluster===cluster&&attempt.genesisHash===SOLANA_GENESIS[cluster]&&attempt.programId===String(programId)
  &&attempt.programDataSha256===expectedProgramDataSha256&&/^[a-f0-9]{64}$/.test(expectedProgramDataSha256||''),'Bitmap attempt deployment differs.');
 const leaves=attempt.leaves,before=attempt.before;
 assert(Array.isArray(leaves)&&leaves.length>0&&leaves.length<=4&&new Set(leaves.map(l=>l.recipient)).size===leaves.length
  &&new Set(leaves.map(l=>l.index)).size===leaves.length,'Bounded distinct bitmap leaves required.');
 for(const leaf of leaves)assert(expiryObjectHash(leaf)===expiryObjectHash(plan.manifest.leaves[leaf.index])
  &&leaf.recipient!==String(currentAuthority)&&leaf.proof.length<=32&&verifyRewardProof({cycleId:plan.manifest.cycleId,asset:plan.manifest.asset,...leaf,root:plan.manifest.root}),'Bitmap frozen leaf differs.');
 assert(attempt.intentHash===bitmapIntentHash(plan,leaves)&&attempt.snapshotHash===expiryObjectHash(before),'Bitmap immutable intent differs.');
 const cycle=restore(before.cycleInfo),reserve=restore(before.reserveInfo),vault=restore(before.vaultInfo),program=key(programId);
 assert([cycle,reserve,vault].every(a=>a.owner.equals(program)&&a.executable===false));
 const record=parseCycleFields(cycle),liability=parseReserve(reserve),asset=key(plan.manifest.asset==='SOL'?SOL_ASSET_MINT:plan.manifest.asset);
 const [expectedVault,vb]=pda(program,Buffer.from('reward-vault-v1'),key(before.originalAuthority).toBuffer(),key(plan.mint).toBuffer());
 const [expectedCycle,cb]=pda(program,Buffer.from('reward-cycle-v1'),expectedVault.toBuffer(),Buffer.from(plan.manifest.cycleId,'hex'));
 const [expectedReserve,rb]=pda(program,Buffer.from('reward-reserve-v1'),expectedVault.toBuffer(),asset.toBuffer());
 assert(String(expectedVault)===before.vault&&String(expectedCycle)===plan.cycle&&String(expectedReserve)===before.reserve
  &&vault.data.length===73&&vault.data.subarray(0,8).equals(rewardDiscriminator('account','RewardVault'))
  &&vault.data.subarray(8,40).equals(key(before.originalAuthority).toBuffer())&&vault.data.subarray(40,72).equals(key(plan.mint).toBuffer())&&vault.data[72]===vb
  &&cycle.data[172]===cb&&liability?.bump===rb&&liability.vault===before.vault&&liability.asset===String(asset),'Bitmap namespace differs.');
 if(plan.originalAuthority!==undefined)assert.equal(plan.originalAuthority,before.originalAuthority);
 assert(record?.bitmap&&record.reserved&&leaves.every(l=>!bitmapPaid(record.bitmap,l.index)),'Bitmap original leaves were not unpaid.');
 for(const [name,value]of Object.entries({vault:before.vault,cycleId:plan.manifest.cycleId,root:plan.manifest.root,asset:plan.manifest.asset,
  totalAmount:plan.manifest.totalAmount,leafCount:plan.manifest.leaves.length,cutoffAt:plan.cutoffAt,payoutAt:plan.payoutAt}))assert.equal(record[name],value);
 const total=leaves.reduce((sum,l)=>sum+BigInt(l.amount),0n);
 assert(BigInt(record.distributedAmount)+total<=BigInt(record.totalAmount)&&BigInt(liability.outstanding)>=total
  &&Number.isSafeInteger(before.slot)&&before.slot>0&&Number.isSafeInteger(before.feeLamports)&&before.feeLamports>0
  &&Number.isSafeInteger(before.tokenRentLamports)&&before.tokenRentLamports>=0,'Bitmap original accounting differs.');
 assert(typeof attempt.transactionBase64==='string'&&attempt.transactionBase64.length<=1600);
 const wire=Buffer.from(attempt.transactionBase64,'base64');assert(wire.length<=1200&&wire.toString('base64')===attempt.transactionBase64);
 const tx=Transaction.from(wire),message=tx.serializeMessage();
 assert(tx.verifySignatures()&&tx.signatures.length===1&&String(tx.signatures[0].publicKey)===String(currentAuthority)
  &&bs58.encode(tx.signature)===attempt.signature&&tx.recentBlockhash===attempt.blockhash&&expiryDigest(message)===attempt.messageHash
  &&Number.isSafeInteger(attempt.lastValidBlockHeight)&&attempt.lastValidBlockHeight>0,'Bitmap original signature differs.');
 const rows=bitmapCanonicalRows({plan,leaves,programId,currentAuthority,before});
 assert(rewardBatchTransaction(rows,key(currentAuthority),attempt.blockhash,attempt.computeUnits).serializeMessage().equals(message),'Bitmap original message differs.');
 return{transaction:tx,message,record,liability};
}
