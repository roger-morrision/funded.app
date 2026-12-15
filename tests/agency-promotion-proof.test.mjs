import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {buildAgencyPromotionV3Instruction,agencyDiscriminator} from '../agency-mint-router-v3.js';
import {agencyDeliveryHash,loadFinalizedAgencyPromotion} from '../server/agency-promotion-proof.mjs';

// Synthetic receipts exercise the real transaction codec and local signatures.
// They do not establish X publication or live native acceptance.
function fixture({payerIsRecipient=false}={}){
  const keys=Object.fromEntries(['authority','mint','program','recipient','creator'].map((name,n)=>[name,Keypair.fromSeed(new Uint8Array(32).fill(n+81))]));
  const authority=keys.authority.publicKey,recipient=payerIsRecipient?authority:keys.recipient.publicKey;
  const post={id:'12345',authorId:'67890',text:'Exact funded promotion',createdAt:'2026-12-15T01:00:00Z',verified:true};
  const postedAt=Date.parse(post.createdAt)/1000,blockTime=postedAt+10,amount='10000000',rent=2000000,fee=5000;
  const input={programId:keys.program.publicKey,mint:keys.mint.publicKey,authority,promotionRecipient:recipient,postId:post.id,sequence:0,amount,postedAt,deliveryHash:agencyDeliveryHash(post)};
  const built=buildAgencyPromotionV3Instruction(input),message=new TransactionMessage({payerKey:authority,recentBlockhash:String(keys.creator.publicKey),instructions:[built.instruction]}).compileToV0Message();
  const wire=new VersionedTransaction(message);wire.sign([keys.authority]);
  const signature=bs58.encode(wire.signatures[0]),accounts=message.staticAccountKeys.map(String),pre=accounts.map(()=>100000000),after=[...pre];
  const ai=accounts.indexOf(String(authority)),vi=accounts.indexOf(String(built.vault)),ri=accounts.indexOf(String(recipient)),pi=accounts.indexOf(String(built.receipt));
  pre[pi]=0;after[pi]=rent;after[ai]-=fee+rent;after[vi]-=Number(amount);after[ri]+=Number(amount);
  const data=Buffer.alloc(140);agencyDiscriminator('AgencyPromotionV3').copy(data);keys.mint.publicKey.toBuffer().copy(data,8);data.writeBigUInt64LE(BigInt(post.id),40);agencyDeliveryHash(post).copy(data,48);data.writeUInt32LE(0,80);recipient.toBuffer().copy(data,84);data.writeBigUInt64LE(BigInt(amount),116);data.writeBigInt64LE(BigInt(postedAt),124);data.writeBigInt64LE(BigInt(blockTime),132);
  const tx={slot:1000,blockTime,transaction:{message,signatures:[signature]},meta:{err:null,fee,preBalances:pre,postBalances:after,preTokenBalances:[],postTokenBalances:[]}};
  const receipt={owner:keys.program.publicKey,executable:false,lamports:rent,data};
  const policy={verified:true,agencyPolicy:true,selectedMask:1,promotionRecipient:String(recipient),promotionSequence:1,lastPromotionAt:BigInt(postedAt),agentSpent:[BigInt(amount)]};
  const args={...input,signature,creator:keys.creator.publicKey,initialAuthority:authority,text:post.text,split:{agencyPercent:10},verifyDelivery:async()=>structuredClone(post),verifyPolicy:async()=>policy,connection:{getTransaction:async()=>tx,getAccountInfo:async()=>receipt}};
  return{args,tx,accounts,ai,vi,ri,pi,fee,rent,post,keys};
}

test('promotion billing verifies exact locally signed native conservation for separate and payer recipients',async()=>{
  for(const payerIsRecipient of [false,true]){
    const f=fixture({payerIsRecipient}),proof=await loadFinalizedAgencyPromotion(f.args);
    assert(proof?.finalized);assert.equal(proof.balanceDeltaVerified,true);
    assert.equal(proof.actualReceivedLamports,String(10000000-(payerIsRecipient?f.fee+f.rent:0)));
  }
});

test('promotion billing rejects a forged or surplus native signature',async()=>{
  const f=fixture();f.args.signature=bs58.encode(new Uint8Array(64).fill(9));f.tx.transaction.signatures=[f.args.signature];
  assert.equal(await loadFinalizedAgencyPromotion(f.args),null);
  const extra=fixture();extra.tx.transaction.signatures.push(extra.args.signature);
  assert.equal(await loadFinalizedAgencyPromotion(extra.args),null);
});

test('promotion billing rejects unexplained payer and unrelated native movements',async()=>{
  for(const role of ['payer','unrelated']){
    const f=fixture(),index=role==='payer'?f.ai:f.accounts.indexOf(String(f.keys.mint.publicKey));
    f.tx.meta.postBalances[index]-=1;
    assert.equal(await loadFinalizedAgencyPromotion(f.args),null,role);
  }
});

test('promotion billing rejects negative balances and unrelated token changes',async()=>{
  const negative=fixture();negative.tx.meta.preBalances[negative.ai]=-1;
  assert.equal(await loadFinalizedAgencyPromotion(negative.args),null);
  const token=fixture();token.tx.meta.postTokenBalances=[{accountIndex:token.vi,mint:String(token.keys.mint.publicKey),uiTokenAmount:{amount:'1',decimals:6}}];
  assert.equal(await loadFinalizedAgencyPromotion(token.args),null);
});
