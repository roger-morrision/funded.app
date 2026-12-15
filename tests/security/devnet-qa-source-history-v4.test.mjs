import test from'node:test';import assert from'node:assert/strict';import{fixture}from'./devnet-qa-source-fixture-v4.mjs';import{verifyQaSourceHistory}from'../../server/devnet-qa-source-history-v4.mjs';
import {ComputeBudgetProgram, Keypair, PublicKey, Transaction} from '@solana/web3.js';
import {creatorVaultPda, getPumpProgram} from '@pump-fun/pump-sdk';
import {NATIVE_MINT, TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {deriveMintRouterV3} from '../../mint-router-v3.js';
import {paymentHistoryV3Fixture} from '../helpers/payment-history-v3-fixture.mjs';
import * as sourceHistory from '../../server/devnet-qa-source-history-v4.mjs';
test('history proof rejects unsupported selected actors and unknown original states before a native observation can be treated as clearance',async()=>{for(const bucket of['v3AgencyExecutions','v3CommunityFunding','v3HolderRewardFunding','v3OperationsPayout','v3ReferralPayouts']){const f=fixture();f.state[bucket]={one:{mint:f.descriptor.mint,status:'finalized',signature:'s'.repeat(88)}};let rpc=0;await assert.rejects(verifyQaSourceHistory({state:f.state,deployment:f.descriptor.deployment,mint:f.descriptor.mint,connection:{getGenesisHash:async()=>{rpc++;return f.descriptor.deployment.genesisHash;}},now:()=>1000}),/unsupported|original/i);assert.equal(rpc,0);}});
test('history keeps an empty original set distinct from verified historical financial rows',async()=>{const f=fixture(),proof=await verifyQaSourceHistory({state:f.state,deployment:f.descriptor.deployment,mint:f.descriptor.mint,connection:{getGenesisHash:async()=>f.descriptor.deployment.genesisHash},now:()=>1000});assert.deepEqual(proof.signatures,[]);f.state.collections.one={mint:f.descriptor.mint,signature:'s'.repeat(88),status:'collected',onchainVerified:true};await assert.rejects(verifyQaSourceHistory({state:f.state,deployment:f.descriptor.deployment,mint:f.descriptor.mint,connection:{getGenesisHash:async()=>f.descriptor.deployment.genesisHash},now:()=>1000}));});

async function noFeeFixture() {
  const {state, descriptor:{deployment, mint}}=fixture();
  const keeper=Keypair.fromSeed(Buffer.alloc(32,7));
  deployment.keeper=String(keeper.publicKey);
  const router=deriveMintRouterV3(deployment.programId,mint).address;
  const instruction=await getPumpProgram(null).methods.collectCreatorFeeV2().accountsPartial({creator:router,
    quoteMint:NATIVE_MINT,quoteTokenProgram:TOKEN_PROGRAM_ID,creatorVault:creatorVaultPda(router)}).instruction();
  const transaction=new Transaction({feePayer:keeper.publicKey,recentBlockhash:deployment.programId}).add(instruction);
  transaction.sign(keeper);
  const signature=bs58.encode(transaction.signature),slot=321;
  const launch=state.launches[mint];
  launch.creator=launch.pumpFeeRoute.router=String(router);
  const collection={id:signature,signature,mint,requestedMint:mint,cluster:'devnet',scope:'per-mint-v3',
    programId:deployment.programId,router:String(router),collectedLamports:0,attribution:'unverified',
    status:'no-fees',onchainVerified:false,slot};
  state.collections[signature]=collection;
  state.alerts[`fee-collect:${mint}`]={status:'no-fees',mint,signature};
  const message=transaction.compileMessage(),preBalances=message.accountKeys.map(()=>20000),postBalances=[15000,...preBalances.slice(1)];
  const receipt={slot,transaction:{message,signatures:[signature]},meta:{err:null,fee:5000,preBalances,postBalances,
    preTokenBalances:[],postTokenBalances:[],
    logMessages:['Program log: Instruction: CollectCreatorFeeV2','Program log: No creator fee to collect']}};
  const requested=[];
  const connection={getGenesisHash:async()=>deployment.genesisHash,getTransaction:async (signature,options)=>{
    requested.push({signature,...options});return receipt;
  }};
  const verify=now=>verifyQaSourceHistory({state,connection,deployment,mint,now:now??(()=>1000)});
  return {state,collection,signature,transaction,receipt,requested,verify};
}

test('history proves an exact finalized zero-fee collection with no settlement or allocation',async()=>{
  const f=await noFeeFixture(),before=structuredClone(f.state);
  assert.deepEqual((await f.verify()).signatures,[f.signature]);
  assert.deepEqual(f.requested,[{signature:f.signature,commitment:'finalized',maxSupportedTransactionVersion:1}]);
  assert.deepEqual(f.state,before);
});

test('zero-fee history rejects a canonical message with a changed blockhash under the retained keeper signature',async()=>{
  const f=await noFeeFixture();
  f.transaction.recentBlockhash=f.collection.router;
  f.receipt.transaction.message=f.transaction.compileMessage();
  await assert.rejects(f.verify(),/no-fee collection signature differs/);
});

test('zero-fee history verifies retained message and wire bytes against the finalized receipt',async()=>{
  const f=await noFeeFixture(),{message}=f.receipt.transaction;
  const wire=Transaction.populate(message,[f.signature]).serialize({verifySignatures:false});
  const sha256=value=>createHash('sha256').update(value).digest('hex');
  Object.assign(f.collection,{blockhash:message.recentBlockhash,messageHash:sha256(message.serialize()),
    signedTransaction:wire.toString('base64'),wireHash:sha256(wire)});
  assert.deepEqual((await f.verify()).signatures,[f.signature]);
  f.collection.signedTransaction=Buffer.from('different original').toString('base64');
  await assert.rejects(f.verify(),/Retained no-fee collection wire differs/);
});

test('zero-fee history refuses mismatched retained identities, native instructions and debits',async()=>{
  for(const mutate of [
    f=>{f.collection.genesisHash='unknown-network';},
    f=>{f.collection.collectedLamports='0';},
    f=>{f.collection.claimId='a'.repeat(64);},
    f=>{f.collection.requestedMint=f.collection.router;},
    f=>{f.state.v3Settlements={[f.signature]:null};},
    f=>{f.receipt.slot++;},
    f=>{f.receipt.transaction.signatures=[bs58.encode(Buffer.alloc(64,8))];},
    f=>{f.receipt.meta.logMessages.pop();},
    f=>{f.receipt.meta.postBalances[1]++;},
    f=>{f.receipt.meta.postTokenBalances.push({accountIndex:1});},
    f=>{delete f.receipt.meta.postTokenBalances;},
    f=>{f.transaction.add(ComputeBudgetProgram.setComputeUnitLimit({units:200000}));
      f.receipt.transaction.message=f.transaction.compileMessage();},
    f=>{f.transaction.feePayer=new PublicKey(f.collection.router);f.transaction.signatures=[];
      f.receipt.transaction.message=f.transaction.compileMessage();},
  ]){
    const f=await noFeeFixture();mutate(f);
    await assert.rejects(f.verify(),/no-fee collection/i,mutate.toString());
  }
});

test('zero-fee originals count toward the same history row bound and proof lifetime',async()=>{
  const f=await noFeeFixture();
  for(let i=0;i<128;i++){
    const signature=bs58.encode(Buffer.alloc(64,i+8));f.state.collections[signature]={...f.collection,id:signature,signature};
  }
  await assert.rejects(f.verify(),/Historical original proof bound exhausted/);
  assert.deepEqual(f.requested,[]);
  const bounded=await noFeeFixture(),times=[1000,31000];
  await assert.rejects(bounded.verify(()=>times.shift()),/Source history proof is stale\/ahead/);
});

function creatorHistoryFixture(walletPaid){
  const pair=n=>Keypair.fromSeed(Buffer.alloc(32,n)),keyFor=n=>String(pair(n).publicKey);
  const f=paymentHistoryV3Fixture('creator',{keyFor}),{row,source,state,transaction:receipt,built}=f;
  const payer=walletPaid?pair(3):pair(4),authority=pair(4),fee=walletPaid?10000:5000;
  const tx=new Transaction({feePayer:payer.publicKey,recentBlockhash:keyFor(9)}).add(built.instruction);
  tx.sign(...(walletPaid?[payer,authority]:[authority]));
  const message=tx.compileMessage(),keys=message.accountKeys.map(String),rent=1733040;
  receipt.transaction={message,signatures:tx.signatures.map(s=>bs58.encode(s.signature))};
  const pre=keys.map(k=>k===String(built.withdrawal)?0:10000000),post=[...pre];
  post[0]-=fee;post[keys.indexOf(keyFor(4))]-=rent;post[keys.indexOf(String(built.withdrawal))]+=rent;
  post[keys.indexOf(String(built.vault))]-=12;post[keys.indexOf(row.recipient)]+=12;
  receipt.meta={err:null,preBalances:pre,postBalances:post,fee,preTokenBalances:[],postTokenBalances:[]};
  Object.assign(row,{signature:receipt.transaction.signatures[0],slot:receipt.slot,beneficiary:0,holderAmount:'0',
    vault:String(built.vault),withdrawal:String(built.withdrawal),feePayer:keys[0],feeLamports:fee,
    authorization:'immutable-mint-automation',signedTransaction:tx.serialize().toString('base64')});
  const launch=state.launches[row.mint],deployment={programId:row.programId,authority:keyFor(4),cluster:'devnet'};
  const settlementSlots=new Map([[source,99]]),projection={...state,launch};
  const verify=()=>sourceHistory.verifyQaCreatorWalletHistory({projection,connection:f.connection,deployment,mint:row.mint,settlementSlots});
  return {...f,verify,settlementSlots,projection,receipt};
}

for(const walletPaid of [false,true])test(`selected history verifies the original protected creator payout with ${walletPaid?'creator':'authority'} fees`,async()=>{
  const f=creatorHistoryFixture(walletPaid),before=structuredClone(f.state);
  assert.deepEqual(await f.verify(),[f.row.signature]);assert.deepEqual(f.state,before);
  for(const mutate of [
    f=>f.row.recipient=f.row.feePayer===f.row.recipient?f.row.vault:f.row.feePayer,
    f=>f.row.signedTransaction='other-original',
    f=>f.receipt.transaction.message.recentBlockhash=f.row.recipient,
    f=>f.receipt.meta.postBalances[0]++,
    f=>f.row.feeLamports++,
    f=>f.settlementSlots.set(f.source,101),
    f=>f.settlementSlots.clear(),
    f=>f.state.v3Settlements[f.source].allocationPlan.creatorDirected.walletLamports='13',
    f=>f.accounts.delete(f.row.withdrawal),
    f=>f.state.v3CreatorWalletPayout.duplicate={...f.row},
  ]){
    const changed=creatorHistoryFixture(walletPaid);mutate(changed);
    await assert.rejects(changed.verify(),undefined,mutate.toString());
  }
});
