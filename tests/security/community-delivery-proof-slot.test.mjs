import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey,Transaction,TransactionInstruction} from '@solana/web3.js';
import {TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {verifyCommunityDelivery} from '../../server/community-delivery-proof.mjs';
const key=n=>new PublicKey(new Uint8Array(32).fill(n));
function fixture(){
 const payer=key(1),drop=key(2),mint=key(3),vault=key(4),recipientToken=key(5),payment=key(6),recipient=key(7),program=key(8);
 const instruction=new TransactionInstruction({programId:program,data:Buffer.from('0102030405060708','hex'),
  keys:[payer,drop,payer,mint,key(9),vault,recipientToken,TOKEN_2022_PROGRAM_ID,payment].map((pubkey,index)=>({pubkey,isSigner:index===0,isWritable:index!==7}))});
 const message=new Transaction({feePayer:payer,recentBlockhash:String(key(10))}).add(instruction).compileMessage(),keys=message.accountKeys.map(String);
 const token=(address,owner,amount)=>({accountIndex:keys.indexOf(String(address)),mint:String(mint),owner:String(owner),programId:String(TOKEN_2022_PROGRAM_ID),uiTokenAmount:{amount:String(amount)}});
 const signature='fixture-signature',tx={slot:12345,transaction:{message,signatures:[signature]},meta:{err:null,
  preBalances:keys.map(()=>0),preTokenBalances:[token(vault,drop,12)],postTokenBalances:[token(vault,drop,0),token(recipientToken,recipient,12)]}};
 const data=Buffer.alloc(92);createHash('sha256').update('account:CommunityPayment').digest().copy(data,0,0,8);
 drop.toBuffer().copy(data,8);recipient.toBuffer().copy(data,40);data.writeBigUInt64LE(12n,72);data.writeUInt32LE(2,80);
 const args={connection:{getTransaction:async()=>tx,getAccountInfo:async()=>({owner:program,data})},signature,
  built:{instruction,amount:'12',recipientToken:String(recipientToken),vaultToken:String(vault),payment:String(payment)},programId:String(program),recipient:String(recipient),index:2};
 return{tx,args};
}

test('community full delivery proof carries the exact authoritative finalized transaction slot',async()=>{
 const f=fixture(),proof=await verifyCommunityDelivery(f.args);
 assert.equal(proof.finalized,true);assert.equal(proof.balanceDeltaVerified,true);assert.equal(proof.slot,12345);
});

test('community delivery proof rejects missing zero negative or unsafe finalized transaction slots',async()=>{
 for(const slot of [undefined,0,-1,Number.MAX_SAFE_INTEGER+1,NaN,Infinity]){
  const f=fixture();f.tx.slot=slot;
  await assert.rejects(verifyCommunityDelivery(f.args),/safe finalized community delivery slot/);
 }
});
