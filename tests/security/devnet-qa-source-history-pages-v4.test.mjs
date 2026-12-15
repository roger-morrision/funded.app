import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair, PublicKey, Transaction} from '@solana/web3.js';
import {creatorVaultPda, getPumpProgram} from '@pump-fun/pump-sdk';
import {NATIVE_MINT, TOKEN_PROGRAM_ID} from '@solana/spl-token';
import bs58 from 'bs58';
import {fixture} from './devnet-qa-source-fixture-v4.mjs';
import {deriveMintRouterV3} from '../../mint-router-v3.js';
import {verifyQaSourceHistory} from '../../server/devnet-qa-source-history-v4.mjs';
import * as inventory from '../../server/devnet-qa-source-history-pages-v4.mjs';

async function historyFixture(count=129) {
 const {state,descriptor:{deployment,mint}}=fixture(),keeper=Keypair.fromSeed(Buffer.alloc(32,7));
 deployment.keeper=String(keeper.publicKey);
 const router=deriveMintRouterV3(deployment.programId,mint).address;
 state.launches[mint].creator=state.launches[mint].pumpFeeRoute.router=String(router);
 const instruction=await getPumpProgram(null).methods.collectCreatorFeeV2().accountsPartial({creator:router,
  quoteMint:NATIVE_MINT,quoteTokenProgram:TOKEN_PROGRAM_ID,creatorVault:creatorVaultPda(router)}).instruction();
 const receipts=new Map(),requested=[];
 for(let index=0;index<count;index++) {
  const blockhash=Buffer.alloc(32);blockhash.writeUInt32LE(index+1);
  const tx=new Transaction({feePayer:keeper.publicKey,recentBlockhash:new PublicKey(blockhash).toBase58()}).add(instruction);
  tx.sign(keeper);const signature=bs58.encode(tx.signature),slot=1000+index,message=tx.compileMessage();
  state.collections[signature]={signature,mint,cluster:'devnet',scope:'per-mint-v3',programId:deployment.programId,
   router:String(router),collectedLamports:0,attribution:'unverified',status:'no-fees',onchainVerified:false,slot};
  const preBalances=message.accountKeys.map(()=>20000),postBalances=[15000,...preBalances.slice(1)];
  receipts.set(signature,{slot,transaction:{message,signatures:[signature]},meta:{err:null,fee:5000,
   preBalances,postBalances,preTokenBalances:[],postTokenBalances:[],
   logMessages:['Program log: Instruction: CollectCreatorFeeV2','Program log: No creator fee to collect']}});
 }
 let time=1000;
 const connection={getGenesisHash:async()=>deployment.genesisHash,getTransaction:async(signature,options)=>{
  assert.deepEqual(options,{commitment:'finalized',maxSupportedTransactionVersion:1});requested.push(signature);return receipts.get(signature);
 }};
 const args={readState:async()=>state,connection,deployment,mint,now:()=>time};
 return {state,deployment,mint,connection,receipts,requested,args,setTime:value=>{time=value;}};
}

test('read-only history inventory verifies 129 originals in bounded pages without widening fresh admission',async()=>{
 const f=await historyFixture();
 const signature=[...f.receipts.keys()].sort().at(-1);
 f.state.alerts[`fee-collect:${f.mint}`]={status:'no-fees',mint:f.mint,signature};
 const before=structuredClone(f.state);
 await assert.rejects(verifyQaSourceHistory({state:f.state,connection:f.connection,deployment:f.deployment,mint:f.mint,now:()=>1000}),/bound exhausted/);
 const scan=await inventory.beginQaSourceHistoryInventory(f.args),first=await scan.readPage(scan.checkpoint);
 assert.equal(first.status,'partial');assert.equal(first.coveredRecords,128);assert.equal(first.totalRecords,129);
 assert.equal(first.scope,'read-only-historical-original-inventory');assert.equal(first.version,undefined);
 assert.equal(f.requested.length,128);
 const last=await scan.readPage(first.checkpoint);
 assert.equal(last.status,'complete');assert.equal(last.coveredRecords,129);assert.equal(last.checkpoint,null);
 assert.deepEqual(last.signatures,[...f.receipts.keys()].sort());assert.equal(new Set(f.requested).size,129);
 assert.equal(f.requested.length,129);
 assert.deepEqual(f.state,before);
});

test('history inventory refuses forged, replayed and cross-snapshot page checkpoints',async()=>{
 const f=await historyFixture(),scan=await inventory.beginQaSourceHistoryInventory(f.args);
 await assert.rejects(scan.readPage({}),/checkpoint/i);
 const first=await scan.readPage(scan.checkpoint);
 await assert.rejects(scan.readPage(scan.checkpoint),/checkpoint/i);
 const other=await inventory.beginQaSourceHistoryInventory(f.args);
 await assert.rejects(other.readPage(first.checkpoint),/checkpoint/i);
 f.state.collections[Object.keys(f.state.collections)[0]].slot++;
 await assert.rejects(scan.readPage(first.checkpoint),/snapshot/i);
});

test('history inventory rejects state changes during native observation without publishing partial clearance',async()=>{
 const f=await historyFixture(1),read=f.connection.getTransaction;
 f.connection.getTransaction=async(...args)=>{const tx=await read(...args);f.state.launches[f.mint].creatorWallet='changed';return tx;};
 const scan=await inventory.beginQaSourceHistoryInventory(f.args);
 await assert.rejects(scan.readPage(scan.checkpoint),/snapshot/i);
 await assert.rejects(scan.readPage(scan.checkpoint),/checkpoint/i);
});

test('history inventory rejects stale checkpoints, changed deployment and changed RPC genesis',async()=>{
 for(const fault of ['stale','deployment','genesis']) {
  const f=await historyFixture(1),scan=await inventory.beginQaSourceHistoryInventory(f.args);
  if(fault==='stale')f.setTime(31000);
  if(fault==='deployment')f.deployment.programDataSha256='f'.repeat(64);
  if(fault==='genesis')f.connection.getGenesisHash=async()=> 'wrong-network';
  await assert.rejects(scan.readPage(scan.checkpoint),/stale|deployment|genesis/i);
  assert.equal(f.requested.length,0);
 }
});

test('history inventory refuses duplicate native originals, orphan joins and unsupported families',async()=>{
 for(const fault of ['duplicate','orphan','unsupported']) {
  const f=await historyFixture(1),signature=Object.keys(f.state.collections)[0];
  if(fault==='duplicate')f.state.v3Settlements={[signature]:{mint:f.mint,settlementSignature:signature}};
  if(fault==='orphan')f.state.v3Settlements={missing:{mint:f.mint,settlementSignature:bs58.encode(Buffer.alloc(64,9))}};
  if(fault==='unsupported')f.state.v3HolderRewardFunding={one:{mint:f.mint,status:'finalized'}};
  await assert.rejects(inventory.beginQaSourceHistoryInventory(f.args),/duplicate|join|unsupported/i);
  assert.equal(f.requested.length,0);
 }
});

test('history inventory never splits a joined source component to evade the 128 record bound',async()=>{
 const f=await historyFixture(128),sources=Object.keys(f.state.collections);
 f.state.v3BuybackOrders={aggregate:{mint:f.mint,signature:bs58.encode(Buffer.alloc(64,9)),sourceKind:'aggregate-collections',
  sourceBudgets:sources.map(source=>({source,amountLamports:'1'}))}};
 await assert.rejects(inventory.beginQaSourceHistoryInventory(f.args),/joined.*bound/i);
 assert.equal(f.requested.length,0);
});

test('history inventory refuses a page that exhausts its original 30 second proof window',async()=>{
 const f=await historyFixture(1),read=f.connection.getTransaction;
 f.connection.getTransaction=async(...args)=>{const tx=await read(...args);f.setTime(31000);return tx;};
 const scan=await inventory.beginQaSourceHistoryInventory(f.args);
 await assert.rejects(scan.readPage(scan.checkpoint),/stale|window/i);
});

test('history inventory rejects a deployment and RPC that agree on a non-Devnet genesis',async()=>{
 const f=await historyFixture(1);f.deployment.genesisHash='other-network';
 await assert.rejects(inventory.beginQaSourceHistoryInventory(f.args),/genesis/i);
 assert.equal(f.requested.length,0);
});

test('read-only pages retain complete coverage across separate observation windows without a fresh admission proof',async()=>{
 const f=await historyFixture(),read=f.connection.getTransaction;
 let pageTime=20000;
 f.connection.getTransaction=async(...args)=>{const tx=await read(...args);f.setTime(pageTime);return tx;};
 const scan=await inventory.beginQaSourceHistoryInventory(f.args),first=await scan.readPage(scan.checkpoint);
 f.setTime(40000);pageTime=60000;
 const last=await scan.readPage(first.checkpoint);
 assert.equal(last.status,'complete');assert.equal(last.coveredRecords,129);
 assert.equal(last.observationStartedAt,1000);assert.equal(last.lastPageCheckedAt,60000);
 assert.equal(last.startedAt,undefined);assert.equal(last.stateHash,undefined);
 await assert.rejects(verifyQaSourceHistory({state:f.state,connection:f.connection,deployment:f.deployment,mint:f.mint,now:f.args.now}),/bound exhausted/);
});
