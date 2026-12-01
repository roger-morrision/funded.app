import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommunityDeliveryRuntime} from '../server/community-delivery-runtime.mjs';
import {PublicKey} from '@solana/web3.js';
import {createCommunityReceiptCache} from '../server/community-receipt-cache.mjs';
const receipt=signature=>({slot:1,meta:{err:null},transaction:{signatures:[signature]}});
test('one page coalesces identical successful finalized receipts and a new page reads again',async()=>{
  for(const method of ['getTransaction','getParsedTransaction']){
    let reads=0;const raw={[method]:async signature=>{reads++;await new Promise(r=>setImmediate(r));return receipt(signature);}};
    const scoped=createCommunityReceiptCache(raw),options={commitment:'finalized',maxSupportedTransactionVersion:0};
    const [a,b]=await Promise.all([scoped[method]('signature',options),scoped[method]('signature',options)]);
    assert.deepEqual(a,b);await scoped[method]('signature',options);assert.equal(reads,1);
    await createCommunityReceiptCache(raw)[method]('signature',options);assert.equal(reads,2);
  }
});
test('null failed malformed mismatched receipts and RPC errors are not retained',async()=>{
  for(const response of [null,{...receipt('signature'),meta:{err:{InstructionError:[0,1]}}},
    {...receipt('signature'),meta:{}},{...receipt('signature'),slot:0},receipt('different')]){
    let reads=0;const raw={getParsedTransaction:async()=>{reads++;return response;}},scoped=createCommunityReceiptCache(raw);
    await scoped.getParsedTransaction('signature',{commitment:'finalized'});await scoped.getParsedTransaction('signature',{commitment:'finalized'});
    assert.equal(reads,2);
  }
  let reads=0;const scoped=createCommunityReceiptCache({getTransaction:async()=>{reads++;throw Error('RPC unavailable');}});
  await assert.rejects(scoped.getTransaction('signature',{commitment:'finalized'}),/RPC unavailable/);
  await assert.rejects(scoped.getTransaction('signature',{commitment:'finalized'}),/RPC unavailable/);assert.equal(reads,2);
});
test('confirmed implicit and mutable account reads stay fresh with original receiver',async()=>{
  const raw={reads:0,getTransaction:async function(s){this.reads++;return receipt(s);},
    getAccountInfo:async function(){this.reads++;return{amount:this.reads};}};
  const scoped=createCommunityReceiptCache(raw);
  for(const options of [undefined,{commitment:'confirmed'}]){await scoped.getTransaction('s',options);await scoped.getTransaction('s',options);}
  const a=await scoped.getAccountInfo('account','finalized'),b=await scoped.getAccountInfo('account','finalized');
  assert.notEqual(a.amount,b.amount);assert.equal(raw.reads,6);
});
test('the runtime shares historical receipts within one page but not across ticks',async()=>{
  const key=n=>new PublicKey(new Uint8Array(32).fill(n)).toBase58(),programId=key(1),mint=key(2),authority={publicKey:new PublicKey(key(3))};
  const record={mint,snapshotBasis:'pump-migration',eligibilityMint:key(4),openingSignature:'opening',manifest:{root:'root',expiresAt:200,leaves:[0,1].map(index=>({index,recipient:key(index+10),amount:'1'}))}};
  const app={launches:{[mint]:{mint,onchainVerified:true,cluster:'devnet',communityAirdrop:{reservedTokens:1},pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId,initialAuthority:String(authority.publicKey)}}}},ledger={communityDrops:{[mint]:record}};
  let txReads=0,accountReads=0;const raw={getTransaction:async s=>{txReads++;return receipt(s);},getAccountInfo:async()=>{accountReads++;return{};}};
  const worker=createCommunityDeliveryRuntime({store:{read:async()=>app},automaticRewardStore:{read:async()=>ledger,transaction:async change=>change(ledger)},
    solanaCluster:'devnet',connection:raw,v3AuthorityKeypair:()=>authority,now:()=>100000,
    env:{FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64)},
    serviceFactory:({connection})=>({check:async()=>{await connection.getTransaction('funding',{commitment:'finalized'});await connection.getAccountInfo('payment','finalized');throw Error('proof rejected');}}),
    deliveryFactory:({service,connection})=>{assert.equal(connection,raw,'signing connection must remain ordinary');return{open:async()=>({status:'opened'}),pay:()=>service.check()};},logger:{error:()=>{}}});
  await worker.tick();assert.equal(txReads,1);assert.equal(accountReads,2);assert.equal(ledger.communityDeliveryStatus.failures.length,2);
  await worker.tick();assert.equal(txReads,2);assert.equal(accountReads,4);assert.equal(ledger.communityDeliveryStatus.failures.length,2);
});
