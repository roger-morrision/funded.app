import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,Transaction,TransactionInstruction,PublicKey} from '@solana/web3.js';
import {createAssociatedTokenAccountIdempotentInstruction,createTransferCheckedInstruction,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {walletClaimSigner} from '../src/features/shared/wallet-claim.js';

function fixture(){
 const recipient=Keypair.generate(),vault=Keypair.generate(),mint=Keypair.generate().publicKey,wallet=String(recipient.publicKey);
 const old=String(Keypair.generate().publicKey),fresh=String(Keypair.generate().publicKey);
 const quoteId='b6627d8c-cae1-459c-a5cc-a470b83517e3',custodyPreparationId='a'.repeat(64);
 const key='funded.trade-claim.v1:'+wallet+':'+custodyPreparationId,storage=new Map(),reads=[];
 let prompts=0,height=501,valid=false,afterRead=()=>{};
 function claim(create,blockhash=fresh,{level=1,amount=5000n,payer=recipient,authority=vault}={}){
  const destination=getAssociatedTokenAddressSync(mint,payer.publicKey);
  const tx=new Transaction({feePayer:payer.publicKey,recentBlockhash:blockhash});
  if(create)tx.add(createAssociatedTokenAccountIdempotentInstruction(payer.publicKey,destination,payer.publicKey,mint));
  tx.add(createTransferCheckedInstruction(getAssociatedTokenAddressSync(mint,authority.publicKey),mint,destination,authority.publicKey,amount,6));
  tx.add(new TransactionInstruction({programId:new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
   keys:[{pubkey:payer.publicKey,isSigner:true,isWritable:false}],data:Buffer.from('app-trade-referral-claim:'+quoteId+':'+level)}));
  return {tx,data:{source:'app-trade-fee',status:'awaiting-wallet-signature',cluster:'devnet',wallet,recipient:wallet,quoteId,level,custodyPreparationId,
   transaction:tx.serialize({requireAllSignatures:false}).toString('base64'),lastValidBlockHeight:blockhash===old?500:620,
   custodyMessageHash:createHash('sha256').update(tx.serializeMessage()).digest('hex')}};
 }
 function seed(create,changes={}){
  const {tx}=claim(create,old,changes);tx.partialSign(changes.payer||recipient);
  if(changes.cosigned)tx.partialSign(vault);
  const bytes=tx.serialize({requireAllSignatures:false});
  if(changes.invalid)bytes[1]^=1;
  const saved={transaction:bytes.toString('base64'),lastValidBlockHeight:500,...changes.extra};
  storage.set(key,JSON.stringify(saved));return saved;
 }
 const app={EXPLORE_CLUSTER:'devnet',getSolana:async()=>({Transaction}),assertWalletSessionCurrent:()=>{},
  tradeClaimApprovalStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
  base64ToBytes:s=>Buffer.from(s,'base64'),bytesToBase64:b=>Buffer.from(b).toString('base64'),
  getTradePreviewConnection:async()=>({
   async getBlockHeight(commitment){reads.push(commitment);return height;},
   async isBlockhashValid(hash,{commitment}){
    if(hash===old){assert.equal(commitment,'finalized');afterRead();return {value:valid};}
    assert.equal(hash,fresh);assert.equal(commitment,'confirmed');return {value:true};
   }
  })};
 const session={address:wallet,provider:{signTransaction:async tx=>{prompts++;tx.partialSign(recipient);return tx;}}};
 return {seed,claim,reads,sign:data=>walletClaimSigner(app,session)([data]),get prompts(){return prompts;},get saved(){return JSON.parse(storage.get(key));},
  bank:(h,v,callback=()=>{})=>{height=h;valid=v;afterRead=callback;}};
}

test('Expired trade wallet partial retires after finalized invalidity when the recipient ATA appears or disappears',async()=>{
 for(const create of [true,false]){
  const f=fixture(),old=f.seed(create),next=f.claim(!create);
  const [result]=await f.sign(next.data);
  assert.deepEqual(f.reads,['finalized','confirmed']);assert.equal(f.prompts,1);
  assert.notEqual(result.walletSignedTransaction,old.transaction);assert.equal(result.walletSignedTransaction,f.saved.transaction);
  assert.deepEqual(Transaction.from(Buffer.from(f.saved.transaction,'base64')).serializeMessage(),next.tx.serializeMessage());
 }
});

test('Trade approval reuse requires an unchanged live message and uncertain expiry never prompts again',async()=>{
 const f=fixture(),old=f.seed(true);f.bank(500,true);
 const [same]=await f.sign(f.claim(true).data);assert.equal(same.walletSignedTransaction,old.transaction);assert.equal(f.prompts,0);
 for(const [height,valid] of [[500,true],[501,true],[500,false],[501,null],[null,false]]){
  f.bank(height,valid);await assert.rejects(f.sign(f.claim(false).data));
  assert.deepEqual(f.saved,old);assert.equal(f.prompts,0);
 }
});

test('A changed claim scope, invalid signature, sent original or concurrent outbox replacement cannot be retired',async()=>{
 for(const change of [{level:2},{amount:5001n},{payer:Keypair.generate()},{authority:Keypair.generate()},{invalid:true},{cosigned:true},{extra:{sent:true}}]){
  const f=fixture(),old=f.seed(true,change);
  await assert.rejects(f.sign(f.claim(false).data));assert.deepEqual(f.saved,old);assert.equal(f.prompts,0);
 }
 const reserved=fixture(),saved=reserved.seed(true);
 await assert.rejects(reserved.sign({...reserved.claim(false).data,status:'verification-pending'}));
 assert.deepEqual(reserved.saved,saved);assert.equal(reserved.prompts,0);assert.deepEqual(reserved.reads,[]);
 const f=fixture();f.seed(true);let newer;
 f.bank(501,false,()=>{newer=f.seed(false,{level:2});});
 await assert.rejects(f.sign(f.claim(false).data));assert.deepEqual(f.saved,newer);assert.equal(f.prompts,0);
});
