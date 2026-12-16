import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {Keypair,SystemProgram,Transaction,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {submitCreatorSettlement} from '../server/creator-settlement-transaction.mjs';
import {submitV3BuybackTransaction} from '../server/v3-buyback-transaction.mjs';
import {sendJournaledCollection} from '../server/collection-transaction.mjs';

const selectors=['FUNDED_DEVNET_GENERATION_POLICY_FILE','FUNDED_DEVNET_GENERATION_RESIDENT','FUNDED_DEVNET_GENERATION_PRICE_RESIDENT','FUNDED_DEVNET_GENERATION_CUSTODY_API','FUNDED_DEVNET_GENERATION_OPERATOR'];
async function selected(name,work){const prior=process.env[name];try{process.env[name]='true';await work();}finally{if(prior===undefined)delete process.env[name];else process.env[name]=prior;}}
const denied=error=>error?.code==='DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE';
function fixture(){
 const authority=Keypair.fromSeed(new Uint8Array(32).fill(81)),recipient=Keypair.fromSeed(new Uint8Array(32).fill(82)).publicKey,instruction=SystemProgram.transfer({fromPubkey:authority.publicKey,toPubkey:recipient,lamports:1}),blockhash=String(recipient);
 const legacy=new Transaction({feePayer:authority.publicKey,recentBlockhash:blockhash}).add(instruction);legacy.lastValidBlockHeight=100;legacy.sign(authority);
 const versioned=new VersionedTransaction(new TransactionMessage({payerKey:authority.publicKey,recentBlockhash:blockhash,instructions:[instruction]}).compileToV0Message());versioned.sign([authority]);
 return{authority,legacy,versioned};
}
test('selected legacy physical writers refuse before option getters, callbacks, RPC or signed wire access',async()=>{
 for(const name of selectors)await selected(name,async()=>{
  let reads=0;const options={};for(const field of ['connection','transaction','authority','waitForFinalization'])Object.defineProperty(options,field,{get(){reads++;throw Error('Legacy dependency touched');}});
  await assert.rejects(submitCreatorSettlement(options),denied);await assert.rejects(submitV3BuybackTransaction(options),denied);
  const callbacks={};for(const field of ['onSigned','beforeSign','beforeSend'])Object.defineProperty(callbacks,field,{get(){reads++;throw Error('Callback touched');}});
  await assert.rejects(sendJournaledCollection(null,null,null,callbacks),denied);assert.equal(reads,0);
 });
});
test('inactive creator journaled transport preserves an already signed original byte for byte',async()=>{
 const {legacy}=fixture(),wire=legacy.serialize(),signature=bs58.encode(legacy.signature);let sends=0;
 const result=await submitCreatorSettlement({transaction:legacy,waitForFinalization:false,connection:{async isBlockhashValid(){return{value:true};},async sendRawTransaction(raw){sends++;assert.deepEqual(raw,wire);return signature;}}});
 assert.equal(result,signature);assert.equal(sends,1);
});
test('inactive buyback transport preserves its valid existing authority signature',async()=>{
 const {authority,versioned}=fixture(),wire=versioned.serialize(),signature=bs58.encode(versioned.signatures[0]);let sends=0;
 const result=await submitV3BuybackTransaction({transaction:versioned,authority,connection:{async isBlockhashValid(){return{value:true};},async sendRawTransaction(raw){sends++;assert.deepEqual(raw,wire);return signature;},async getSignatureStatuses(){return{value:[{confirmationStatus:'finalized',err:null}]};}}});
 assert.equal(result,signature);assert.equal(sends,1);
});
test('inactive collection preserves durable callback ordering before a single submission',async()=>{
 const {authority,legacy}=fixture(),order=[],signature=bs58.encode(legacy.signature);
 const result=await sendJournaledCollection({async sendRawTransaction(){order.push('send');return signature;},async getSignatureStatuses(){return{value:[{confirmationStatus:'finalized',err:null}]};}},legacy,[authority],{beforeSign:async()=>{order.push('beforeSign');},onSigned:async()=>{order.push('archive');},beforeSend:async()=>{order.push('beforeSend');}});
 assert.equal(result,signature);assert.deepEqual(order,['beforeSign','archive','beforeSend','send']);
});
test('ordinary collection journals the exact signed wire before a lost acknowledgement and polls only that original',async()=>{
 const {authority,legacy}=fixture(),signature=bs58.encode(legacy.signature);
 let archived,sends=0;
 const result=await sendJournaledCollection({
  async sendRawTransaction(raw){sends++;assert.equal(archived.signature,signature);assert.equal(archived.signedTransaction,raw.toString('base64'));throw Error('acknowledgement lost');},
  async getSignatureStatuses(ids){assert.deepEqual(ids,[signature]);return{value:[{confirmationStatus:'finalized',err:null}]};},
 },legacy,[authority],{onSigned:async row=>{archived=structuredClone(row);},maxPolls:1});
 assert.equal(result,signature);assert.equal(sends,1);
 assert.equal(archived.signedTransaction,legacy.serialize().toString('base64'));
 assert.match(archived.messageHash,/^[a-f0-9]{64}$/);assert.match(archived.wireHash,/^[a-f0-9]{64}$/);
});
test('legacy transport rechecks selection after lifetime RPC and retained archive awaits',async()=>{
 const name='FUNDED_DEVNET_GENERATION_POLICY_FILE',prior=process.env[name];try{
  const {legacy,versioned,authority}=fixture();let sends=0,archived=0,beforeSend=0;
  const connection={async isBlockhashValid(){process.env[name]='late-selection';return{value:true};},async sendRawTransaction(){sends++;throw Error('Must not transport');}};
  await assert.rejects(submitCreatorSettlement({transaction:legacy,connection,waitForFinalization:false}),denied);delete process.env[name];
  await assert.rejects(submitV3BuybackTransaction({transaction:versioned,authority,connection}),denied);delete process.env[name];
  await assert.rejects(sendJournaledCollection(connection,legacy,[authority],{async onSigned(){archived++;process.env[name]='late-selection';},async beforeSend(){beforeSend++;}}),denied);
  assert.equal(sends,0);assert.equal(archived,1);assert.equal(beforeSend,0);
 }finally{if(prior===undefined)delete process.env[name];else process.env[name]=prior;}
});
