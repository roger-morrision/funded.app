import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {reconcileFinalizedAccountHistory} from '../server/financial-account-reconciliation.mjs';
import * as accountEvidence from '../server/financial-account-reconciliation.mjs';
const address=new PublicKey(new Uint8Array(32).fill(4)).toBase58();
const first='1'.repeat(64),second='2'.repeat(64);
function fixture(){
 const refs=[{signature:second,slot:12,confirmationStatus:'finalized',err:null},{signature:first,slot:11,confirmationStatus:'finalized',err:null}];
 const transactions={
  [first]:{slot:11,meta:{err:null,preBalances:[0],postBalances:[5000]},transaction:{signatures:[first],message:{accountKeys:[address]}}},
  [second]:{slot:12,meta:{err:null,preBalances:[5000],postBalances:[4000]},transaction:{signatures:[second],message:{accountKeys:[address]}}}};
 const connection={getGenesisHash:async()=> 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',getFirstAvailableBlock:async()=>1,
  getSignaturesForAddress:async()=>refs,getTransaction:async s=>transactions[s],getBalanceAndContext:async()=>({context:{slot:13},value:4000})};
 return{connection,refs,transactions,coverageStartSlot:11};
}
test('complete finalized launch window proves opening plus inflows less outflows equals closing',async()=>{
 const {connection,coverageStartSlot}=fixture();const r=await reconcileFinalizedAccountHistory({connection,address,cluster:'devnet',coverageStartSlot});
 assert.equal(r.status,'verified');assert.equal(r.openingLamports,'0');assert.equal(r.inflowLamports,'5000');assert.equal(r.outflowLamports,'1000');assert.equal(r.closingLamports,'4000');assert.equal(r.transactions.length,2);
});

test('empty archival history proves zero only for an absent finalized account with an unchanged history head',async()=>{
 const f=fixture();f.connection.getSignaturesForAddress=async()=>[];
 f.connection.getAccountInfoAndContext=async()=>({context:{slot:13},value:null});
 const r=await reconcileFinalizedAccountHistory({...f,address,cluster:'devnet'});
 assert.equal(r.status,'verified');assert.equal(r.accountAbsent,true);assert.equal(r.firstSlot,null);assert.equal(r.openingLamports,'0');assert.equal(r.closingLamports,'0');
 assert.deepEqual(r.transactions,[]);
 for(const bad of [{context:{slot:13},value:{lamports:10}},{context:{slot:13}},{context:{slot:10},value:null}]){
  f.connection.getAccountInfoAndContext=async()=>bad;assert.equal((await reconcileFinalizedAccountHistory({...f,address,cluster:'devnet'})).status,'unavailable');
 }
 f.connection.getAccountInfoAndContext=async()=>({context:{slot:13},value:null});let calls=0;
 f.connection.getSignaturesForAddress=async()=>++calls===1?[]:[{signature:'new',slot:13,confirmationStatus:'finalized'}];
 assert.equal((await reconcileFinalizedAccountHistory({...f,address,cluster:'devnet'})).status,'unavailable');
});

test('run-scoped network and archive metadata is reusable only by its original connection and cluster',async()=>{
 assert.equal(typeof accountEvidence.createFinalizedAccountReconciliationContext,'function');
 const f=fixture();let genesis=0,archive=0;
 f.connection.getGenesisHash=async()=>{genesis++;return'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';};
 f.connection.getFirstAvailableBlock=async()=>{archive++;return 1;};
 const context=await accountEvidence.createFinalizedAccountReconciliationContext({connection:f.connection,cluster:'devnet'});
 for(let i=0;i<2;i++)assert.equal((await reconcileFinalizedAccountHistory({...f,address,cluster:'devnet',context})).status,'verified');
 assert.equal(genesis,1);assert.equal(archive,1);
 assert.equal((await reconcileFinalizedAccountHistory({...fixture(),address,cluster:'devnet',context})).status,'unavailable');
});
test('balance gap and missing transaction never produce a reconciled witness',async()=>{
 const f=fixture();f.connection.getBalanceAndContext=async()=>({context:{slot:13},value:3999});
 assert.equal((await reconcileFinalizedAccountHistory({...f,address,cluster:'devnet'})).status,'unavailable');
 const g=fixture();g.transactions[first]=null;assert.equal((await reconcileFinalizedAccountHistory({...g,address,cluster:'devnet'})).status,'unavailable');
});
test('pruned or truncated history, repeated signatures and wrong network fail closed',async()=>{
 for(const change of [f=>{f.connection.getFirstAvailableBlock=async()=>20;},f=>{f.refs.push(f.refs[0]);},f=>{f.connection.getGenesisHash=async()=> 'wrong';},f=>{f.transactions[second].meta.preBalances=[100];}]){
  const f=fixture();change(f);assert.equal((await reconcileFinalizedAccountHistory({...f,address,cluster:'devnet'})).status,'unavailable');
 }
});

test('an exact nonzero opening is proved by transaction metadata within the launch window',async()=>{
 const f=fixture();f.transactions[first].meta.preBalances=[100];f.transactions[first].meta.postBalances=[5100];f.transactions[second].meta.preBalances=[5100];
 const r=await reconcileFinalizedAccountHistory({...f,address,cluster:'devnet'});assert.equal(r.status,'verified');assert.equal(r.openingLamports,'100');
 assert.equal(r.scope,'complete-finalized-account-history-since-launch');assert.equal(r.coverageStartSlot,11);
});
test('missing independent launch floor and changed account-history head cannot establish complete closing coverage',async()=>{
 const f=fixture();delete f.coverageStartSlot;assert.equal((await reconcileFinalizedAccountHistory({...f,address,cluster:'devnet'})).status,'unavailable');
 const g=fixture();let calls=0;g.connection.getSignaturesForAddress=async()=>++calls===1?g.refs:[{signature:'new-head',slot:13,confirmationStatus:'finalized'}];
 assert.equal((await reconcileFinalizedAccountHistory({...g,address,cluster:'devnet'})).status,'unavailable');
});
