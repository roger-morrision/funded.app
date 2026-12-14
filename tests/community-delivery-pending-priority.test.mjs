import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {PublicKey} from '@solana/web3.js';
import {createCommunityDeliveryRuntime} from '../server/community-delivery-runtime.mjs';
import {executeCommunityJournal} from '../server/community-execution-journal.mjs';
import {allocationAuditHash} from '../server/allocation-audit-hash.mjs';
import {DEVNET_GENESIS_HASH} from '../server/automatic-reward-chain.mjs';

const key=n=>{const bytes=Buffer.alloc(32,n%256);bytes.writeUInt32LE(n);return new PublicKey(bytes).toBase58();};
const signature=n=>{const bytes=Buffer.alloc(64,n%256);bytes.writeUInt32LE(n);return bs58.encode(bytes);};
function runtimeFixture({missing=true,expired=false,cursor=8,count=26,pendingCount=8,statusRead,clock}={}){
  const mint=key(1),programId=key(2),authority={publicKey:new PublicKey(key(3))},calls=[],batches=[];
  const record={mint,programId,authority:String(authority.publicKey),eligibilityMint:key(4),snapshotBasis:'pump-migration',openingSignature:signature(30),
    manifest:{root:'root',expiresAt:300,leaves:Array.from({length:count},(_,index)=>({index,recipient:key(index+20),amount:'100'}))}};
  const app={launches:{[mint]:{mint,cluster:'devnet',onchainVerified:true,communityAirdrop:{reservedTokens:1},
    pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId,initialAuthority:String(authority.publicKey)}}},communityExecutions:{}};
  for(let i=0;i<pendingCount;i++)app.communityExecutions[`community:${mint}:${record.manifest.leaves[i].recipient}`]={
    key:`community:${mint}:${record.manifest.leaves[i].recipient}`,status:'verification-pending',signature:signature(i+1),
    signedTransaction:`same-saved-bytes-${i}`,lastValidBlockHeight:1000,preparedAt:new Date(90000).toISOString()};
  const ledger={communityDrops:{[mint]:record},communityDeliveryCursors:{[mint]:cursor}};
  const connection={getSignatureStatuses:async(signatures,options)=>{batches.push({signatures,options});
    if(statusRead)return statusRead(signatures,options);
    return{value:signatures.map(sig=>sig===signature(7)&&missing?null:{confirmationStatus:'finalized',err:null})};}};
  const runtime=createCommunityDeliveryRuntime({store:{read:async()=>structuredClone(app)},
    automaticRewardStore:{read:async()=>structuredClone(ledger),transaction:async change=>change(ledger)},connection,solanaCluster:'devnet',
    env:{FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64)},
    v3AuthorityKeypair:()=>authority,now:clock||(()=>expired?301000:100000),logger:{error:()=>{}},
    serviceFactory:()=>({prepared:async()=>record}),deliveryFactory:()=>({open:async()=>({status:'opened'}),
      pay:async(_record,leaf)=>{calls.push(leaf.index);return{status:leaf.index<8?'reconciliation-pending':'verification-pending',signature:signature(leaf.index+1)};}})});
  return{runtime,calls,batches,app,ledger,mint};
}

test('a missing signed attempt is served before the next fresh page within the eight-leaf cap',async()=>{
  const f=runtimeFixture(),before=structuredClone(f.app.communityExecutions);await f.runtime.tick();
  assert.equal(f.calls[0],6,'a dropped early payment must not wait through another26-recipient rotation');
  assert.deepEqual(f.calls,[6,8,9,10,11,12,13,14]);
  assert.equal(f.ledger.communityDeliveryCursors[f.mint],15,'the recovery slot cannot skip a fresh recipient');
  assert.deepEqual(f.app.communityExecutions,before,'selection never replaces a saved signed attempt');
});

test('one bounded signature-status read avoids re-proving every already-landed pending row ahead of fresh leaves',async()=>{
  const f=runtimeFixture({missing:false});await f.runtime.tick();
  assert.equal(f.batches.length,1);assert.equal(f.batches[0].signatures.length,8);
  assert.deepEqual(f.batches[0].options,{searchTransactionHistory:true});
  assert.deepEqual(f.calls,[8,9,10,11,12,13,14,15]);
  assert.equal(f.ledger.communityDeliveryStatus.paid,0,'status is only a scheduling hint, not payment proof');
});

test('pending status reads are capped at256 and rotate through larger pending sets',async()=>{
  const f=runtimeFixture({missing:false,count:300,pendingCount:300});
  await f.runtime.tick();await f.runtime.tick();
  assert.equal(f.batches.length,2);assert.ok(f.batches.every(batch=>batch.signatures.length<=256));
  assert.equal(new Set(f.batches.flatMap(batch=>batch.signatures)).size,300);
  assert.equal(f.calls.length,16);
});

test('failed or malformed pending status reads authorize no fresh or recovery payment',async()=>{
  for(const statusRead of [async()=>{throw Error('upstream is unavailable');},async()=>({value:[]}),async signatures=>({value:signatures.map(()=>({}))})]){
    const f=runtimeFixture({statusRead});await f.runtime.tick();
    assert.deepEqual(f.calls,[]);assert.equal(f.ledger.communityDeliveryStatus.status,'degraded');
  }
});

test('a repeatedly missing saved attempt remains revisitable without starving fresh leaves',async()=>{
  const f=runtimeFixture();await f.runtime.tick();await f.runtime.tick();
  assert.equal(f.calls[0],6);assert.equal(f.calls[8],6);
  assert.equal(f.calls.length,16);assert.deepEqual(f.calls.slice(9),[15,16,17,18,19,20,21]);
});

test('multiple missing attempts rotate recovery fairly while seven fresh slots remain available',async()=>{
  const f=runtimeFixture({statusRead:async signatures=>({value:signatures.map(sig=>[signature(7),signature(8)].includes(sig)?null:{confirmationStatus:'finalized',err:null})})});
  await f.runtime.tick();await f.runtime.tick();
  assert.equal(f.calls[0],6);assert.equal(f.calls[8],7);assert.equal(f.calls.length,16);
  assert.deepEqual(f.calls.slice(9),[15,16,17,18,19,20,21]);
});

test('expiry during the status read prevents every unsigned fresh payment',async()=>{
  let at=100000;
  const f=runtimeFixture({clock:()=>at,statusRead:async signatures=>{at=301000;return{value:signatures.map(sig=>sig===signature(7)?null:{confirmationStatus:'finalized',err:null})};}});
  await f.runtime.tick();assert.deepEqual(f.calls,[6],'only the pre-existing signed attempt may enter reconciliation');
});

test('expired unsigned leaves never enter payment while saved signed attempts remain reconcilable',async()=>{
  const f=runtimeFixture({expired:true,cursor:0});await f.runtime.tick();
  assert.ok(f.calls.length>0);assert.ok(f.calls.every(index=>index<8));assert.ok(f.calls.length<=8);
});

for(const expired of [false,true])test(`ordinary journal recovery ${expired?'after expiry never rebroadcasts':'rebroadcasts identical valid bytes without quoting or signing'}`,async()=>{
  const mint=key(1),recipient=key(2),authority={publicKey:new PublicKey(key(3))},keyName=`community:${mint}:${recipient}`;
  const intent={cluster:'devnet',approvedHash:'a'.repeat(64),mint,action:recipient},sig=signature(40),bytes=Buffer.from('exact durable original bytes');
  const row={key:keyName,intent,intentHash:allocationAuditHash(intent),status:'verification-pending',signature:sig,
    signedTransaction:bytes.toString('base64'),blockhash:key(4),lastValidBlockHeight:1000};
  const state={communityExecutions:{[keyName]:row}};let sends=0;
  const connection={getGenesisHash:async()=>DEVNET_GENESIS_HASH,getSignatureStatuses:async()=>({value:[null]}),
    isBlockhashValid:async()=>({value:true}),sendRawTransaction:async raw=>{sends++;assert.deepEqual(raw,bytes);return sig;},
    getFeeForMessage:async()=>assert.fail('Recovery requoted'),getBalanceAndContext:async()=>({context:{slot:1000},value:9000000000})};
  const result=await executeCommunityJournal({store:{read:async()=>structuredClone(state),update:async change=>change(state)},
    connection,key:keyName,intent,authority,expiresAt:300,now:()=>expired?301000:100000,
    prepare:async()=>assert.fail('Recovery prepared a replacement'),prove:async()=>null});
  assert.equal(result.signature,sig);assert.equal(sends,expired?0:1);
  assert.equal(state.communityExecutions[keyName].signedTransaction,bytes.toString('base64'));
});
