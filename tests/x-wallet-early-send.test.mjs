import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction,TransactionInstruction,ComputeBudgetProgram,PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {createXWalletPhaseTransport} from '../server/x-wallet-reward-transport.mjs';
import {sendApprovedXEarly} from '../server/x-wallet-early-send.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';

const wallet=Keypair.generate(),authority=Keypair.generate(),programId='9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',mint='m1';
const context={cluster:'devnet',genesisHash:SOLANA_GENESIS.devnet,hash:'b'.repeat(64),wallet:wallet.publicKey.toBase58(),authority:authority.publicKey.toBase58(),programId};
const instructions=[ComputeBudgetProgram.setComputeUnitLimit({units:60000}),
 new TransactionInstruction({programId:new PublicKey(programId),keys:[{pubkey:authority.publicKey,isSigner:true,isWritable:true},{pubkey:wallet.publicKey,isSigner:false,isWritable:true}],data:Buffer.from([7])})];
const stageTx=new Transaction({feePayer:wallet.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()}).add(...instructions);

function harness(){
 const attempts={},sent=new Set(),raw=[];let valid=true;
 const connection={
  async getGenesisHash(){return SOLANA_GENESIS.devnet;},
  async getLatestBlockhash(){return{blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:1150};},
  async getSlot(){return 500;},async getMinimumBalanceForRentExemption(){return 1000000;},
  async getFeeForMessage(){return{context:{slot:500},value:10000};},async getBalance(){return 5000000000;},
  async simulateTransaction(){return{context:{slot:500},value:{err:null}};},async getBlockHeight(){return 1000;},
  async isBlockhashValid(){return{context:{slot:500},value:valid};},
  async sendRawTransaction(bytes){const tx=Transaction.from(bytes);assert.ok(tx.verifySignatures());raw.push(bs58.encode(tx.signature));sent.add(bs58.encode(tx.signature));return bs58.encode(tx.signature);},
  async getSignatureStatuses([sig]){return{value:[sent.has(sig)?{confirmationStatus:'finalized',err:null}:null]};},
 };
 const policy={phases:['payout'],presign:true,approvalDetails:{mint,amountLamports:'5',grossRewardLamports:'5',principalPayer:'reward-vault'},validateContext(){},inspectStage:()=>({phase:'payout',expected:{instructions},rentSize:100}),
  requireOriginal(a){const transaction=Transaction.from(Buffer.from(a.transactionBase64,'base64'));return{transaction,signature:bs58.encode(transaction.signature),message:transaction.serializeMessage()};},
  async verifyReceipt(a){return sent.has(a.signature)?{contextHash:context.hash,phase:'payout',signature:a.signature,finalized:true,balanceDeltaVerified:true,feePayer:context.wallet,feeLamports:a.feeLamports,failed:false}:null;}};
 const storage={async assertContext(){},async readStage(phase){return attempts[phase];},async changeStage(phase,mutate){return mutate(attempts,attempts[phase]);}};
 const transport=createXWalletPhaseTransport({connection,storage,policy,context,authority,assertCurrent:async()=>{},requestApproval:async()=>undefined});
 const rewardStore={read:async()=>({schedules:{s:{kind:'x',mint,xWalletAttempts:attempts}}})},store={read:async()=>({})};
 const sign=(request,signer=wallet)=>{const tx=Transaction.from(Buffer.from(request.transaction,'base64'));tx.partialSign(signer);return tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');};
 return{transport,attempts,sent,raw,connection,rewardStore,store,sign,expire(){valid=false;}};
}
const askApproval=async h=>{try{await h.transport.send(stageTx);}catch(error){assert.equal(error.code,'X_WALLET_APPROVAL_REQUIRED');return error.data;}assert.fail('expected an approval request');};
const early=(h,input,who=context.wallet)=>sendApprovedXEarly({store:h.store,rewardStore:h.rewardStore,connection:h.connection,mint,wallet:who,input,log:()=>{}});

test('an exact co-signed approval is broadcast on arrival, then archived without the request body',async()=>{
 const h=harness(),request=await askApproval(h);
 const input={walletApprovalId:request.walletApprovalId,walletSignedTransaction:h.sign(request)};
 const signature=await early(h,input);
 assert.ok(signature&&h.sent.has(signature));
 assert.equal(h.attempts.payout.state,'awaiting-wallet','nothing is recorded by the early send');
 // The blockhash has expired by the time the slow checks finish; the landed original is still archived.
 h.expire();
 assert.equal(await h.transport.sendApprovedPresigned(null),signature);
 assert.equal(h.attempts.payout.state,'verified');assert.equal(h.attempts.payout.signature,signature);
 assert.equal(await h.transport.send(stageTx),signature,'the regular path reports the same original');
});

test('the early send refuses a changed message, another wallet, a foreign signer or an unknown approval',async()=>{
 const h=harness(),request=await askApproval(h),id=request.walletApprovalId;
 const changed=Transaction.from(Buffer.from(request.transaction,'base64'));changed.recentBlockhash=Keypair.generate().publicKey.toBase58();
 changed.signatures.forEach(s=>{s.signature=null;});changed.partialSign(wallet);
 assert.equal(await early(h,{walletApprovalId:id,walletSignedTransaction:changed.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')}),null);
 assert.equal(await early(h,{walletApprovalId:id,walletSignedTransaction:h.sign(request)},Keypair.generate().publicKey.toBase58()),null);
 assert.equal(await early(h,{walletApprovalId:'c'.repeat(64),walletSignedTransaction:h.sign(request)}),null);
 const unsigned=JSON.parse(JSON.stringify(request.transaction));
 assert.equal(await early(h,{walletApprovalId:id,walletSignedTransaction:unsigned}),null,'no wallet signature');
 assert.equal(h.raw.length,0);assert.equal(h.attempts.payout.state,'awaiting-wallet');
});
