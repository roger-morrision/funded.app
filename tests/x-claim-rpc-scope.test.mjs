import test from 'node:test';
import assert from 'node:assert/strict';
import {createXClaimRpcScope} from '../server/x-claim-rpc-scope.mjs';
import {withFundingProofDeadline} from '../server/v3-funding-proof-deadline.mjs';
import {Message} from '@solana/web3.js';

test('X RPC scopes reuse one ordinary facade while keeping abortable proof configurations separate',()=>{
 const calls=[],factory=(...args)=>{calls.push(args);return{getTransaction:async()=>null,getSlot(){return this;}};};
 const scope=createXClaimRpcScope(factory,'offline'),a=scope(),b=scope('offline');assert.equal(a,b);assert.equal(calls.length,1);
 const fetch=()=>{},options={commitment:'finalized',fetch},proof=scope('offline',options),nextProof=scope('offline',options);
 assert.notEqual(proof,a);assert.notEqual(proof,nextProof);assert.equal(calls[1][1],options);assert.equal(calls[1][1].fetch,fetch);
 const other=createXClaimRpcScope(factory,'offline');assert.notEqual(other(),a);
 assert.throws(()=>scope('different'),/scope changed/);
});

test('X RPC scope keeps non-transaction methods on their actual fresh connection receiver',async()=>{
 const raw={reads:0,getTransaction:async()=>null,getSlot(){this.reads++;return this;}};
 const scope=createXClaimRpcScope(()=>raw,'offline'),connection=scope();
 assert.equal(await connection.getSlot(),raw);assert.equal(await connection.getSlot(),raw);assert.equal(raw.reads,2);
});

test('a finalized payload cache never outlives its abortable funding proof scope',async()=>{
 const key='11111111111111111111111111111111',message=new Message({header:{numRequiredSignatures:1,numReadonlySignedAccounts:0,numReadonlyUnsignedAccounts:0},accountKeys:[key],recentBlockhash:key,instructions:[]});
 let reads=0,disposedRead;
 const factory=createXClaimRpcScope(()=>({getTransaction:async()=>{reads++;return{slot:1,meta:{err:null,fee:5000,preBalances:[10000],postBalances:[5000]},transaction:{message,signatures:['receipt']}};}}),'offline');
 const options={connectionFactory:factory,url:'offline',store:{read:async()=>({})},timeoutMs:1000};
 await withFundingProofDeadline(options,async({connection})=>{
  disposedRead=()=>connection.getTransaction('receipt',{commitment:'finalized'});
  await disposedRead();await disposedRead();assert.equal(reads,1);
 });
 await assert.rejects(async()=>disposedRead(),error=>error.code==='V3_PROOF_TIMEOUT');assert.equal(reads,1);
 await withFundingProofDeadline(options,({connection})=>connection.getTransaction('receipt',{commitment:'finalized'}));assert.equal(reads,2);
});
