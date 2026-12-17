import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,Transaction,TransactionInstruction,ComputeBudgetProgram,PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {createXWalletPhaseTransport} from '../server/x-wallet-reward-transport.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';

const wallet=Keypair.generate(),authority=Keypair.generate(),programId='9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf';
const context={cluster:'devnet',genesisHash:SOLANA_GENESIS.devnet,hash:'a'.repeat(64),wallet:wallet.publicKey.toBase58(),authority:authority.publicKey.toBase58(),programId};
const instructions=[ComputeBudgetProgram.setComputeUnitLimit({units:60000}),
 new TransactionInstruction({programId:new PublicKey(programId),keys:[{pubkey:authority.publicKey,isSigner:true,isWritable:true},{pubkey:wallet.publicKey,isSigner:false,isWritable:true}],data:Buffer.from([9])})];
const stageTx=new Transaction({feePayer:wallet.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()}).add(...instructions);

function harness({height=1000}={}){
 const state={},calls=[],sent=new Set();let blockHeight=height,blockhashes=0,valid=true;
 const log=name=>calls.push(name);
 const connection={
  async getGenesisHash(){log('getGenesisHash');return SOLANA_GENESIS.devnet;},
  async getLatestBlockhash(){log('getLatestBlockhash');return{blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:blockHeight+150+(blockhashes++)};},
  async getSlot(){log('getSlot');return 500;},
  async getMinimumBalanceForRentExemption(){log('getMinimumBalanceForRentExemption');return 1000000;},
  async getFeeForMessage(){log('getFeeForMessage');return{context:{slot:500},value:10000};},
  async getBalance(){log('getBalance');return 5000000000;},
  async simulateTransaction(){log('simulateTransaction');return{context:{slot:500},value:{err:null}};},
  async getBlockHeight(){log('getBlockHeight');return blockHeight;},
  async isBlockhashValid(){log('isBlockhashValid');return{context:{slot:500},value:valid};},
  async sendRawTransaction(bytes){log('sendRawTransaction');const tx=Transaction.from(bytes);assert.ok(tx.verifySignatures());sent.add(bs58.encode(tx.signature));return bs58.encode(tx.signature);},
  async getSignatureStatuses([sig]){log('getSignatureStatuses');return{value:[sent.has(sig)?{confirmationStatus:'finalized',err:null}:null]};},
 };
 let input;
 const policy={phases:['payout'],presign:true,approvalDetails:{mint:'m',amountLamports:'444445',grossRewardLamports:'444445',principalPayer:'reward-vault'},validateContext(){},inspectStage:()=>({phase:'payout',expected:{instructions},rentSize:100}),
  requireOriginal(a){const transaction=Transaction.from(Buffer.from(a.transactionBase64,'base64'));return{transaction,signature:bs58.encode(transaction.signature),message:transaction.serializeMessage()};},
  async verifyReceipt(a){return sent.has(a.signature)?{contextHash:context.hash,phase:'payout',signature:a.signature,finalized:true,balanceDeltaVerified:true,feePayer:context.wallet,feeLamports:a.feeLamports,failed:false}:null;}};
 const storage={async assertContext(){},async readStage(phase){return state[phase];},async changeStage(phase,mutate){return mutate(state,state[phase]);}};
 const transport=createXWalletPhaseTransport({connection,storage,policy,context,authority,assertCurrent:async()=>{},requestApproval:async request=>input?.walletApprovalId===request.walletApprovalId?input:undefined});
 return{transport,state,calls,sent,approve(request){const tx=Transaction.from(Buffer.from(request.transaction,'base64'));tx.partialSign(wallet);
  input={walletApprovalId:request.walletApprovalId,walletSignedTransaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')};},
  setHeight(h){blockHeight=h;},expire(){valid=false;}};
}
const askApproval=async h=>{try{await h.transport.send(stageTx);}catch(error){assert.equal(error.code,'X_WALLET_APPROVAL_REQUIRED');return error.data;}assert.fail('expected an approval request');};

test('approval is co-signed by the app; after the wallet signs the server only archives and sends',async()=>{
 const h=harness(),request=await askApproval(h);
 assert.equal(request.authorityPresigned,true);
 assert.ok(Transaction.from(Buffer.from(request.transaction,'base64')).signatures[1].signature,'app signature already present');
 assert.equal(h.state.payout.state,'awaiting-wallet');
 h.approve(request);h.calls.length=0;
 const signature=await h.transport.send(stageTx);
 assert.equal(h.sent.size,1);assert.ok(h.sent.has(signature));
 assert.equal(h.state.payout.state,'verified');assert.equal(h.state.payout.transportIntent,true);
 // No re-check, simulation or second signing after the approval arrives.
 for(const name of ['simulateTransaction','getGenesisHash','getFeeForMessage','getLatestBlockhash'])assert.ok(!h.calls.includes(name),name+' ran after approval');
 assert.equal(h.calls.filter(n=>n==='sendRawTransaction').length,1);
});

test('a co-signed approval near expiry is renewed before it is shown again',async()=>{
 const h=harness(),first=await askApproval(h);
 h.setHeight(first.lastValidBlockHeight??h.state.payout.lastValidBlockHeight-10);
 const second=await askApproval(h);
 assert.notEqual(second.walletApprovalId,first.walletApprovalId);
 assert.equal(h.sent.size,0);
});

test('an approval that expired before it was sent is replaced by a new approval request',async()=>{
 const h=harness(),request=await askApproval(h);h.approve(request);
 h.expire();
 const next=await askApproval(h);
 assert.notEqual(next.walletApprovalId,request.walletApprovalId);
 assert.equal(h.sent.size,0,'the expired original was never sent');
 assert.equal(h.state.payout.walletApprovalId,next.walletApprovalId);
});
