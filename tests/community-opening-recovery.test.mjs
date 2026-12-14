import assert from 'node:assert/strict';
import test from 'node:test';
import {PublicKey} from '@solana/web3.js';
import {allocationAuditHash} from '../server/allocation-audit-hash.mjs';
import {DEVNET_GENESIS_HASH} from '../server/automatic-reward-chain.mjs';
import {createCommunityAutoDelivery} from '../server/community-auto-delivery.mjs';
import {createCommunityDeliveryRuntime} from '../server/community-delivery-runtime.mjs';

const address=byte=>new PublicKey(new Uint8Array(32).fill(byte));
const authority={publicKey:address(1)};
const mint=address(2).toBase58(),programId=address(3).toBase58();
const approvedHash='a'.repeat(64),signature='s'.repeat(88),blockhash=address(4).toBase58();
const migrationAt=1_800_000_000,expiresAt=migrationAt+300;
const executionKey=`community:${mint}:open`;

function fixture(t,{outcome='finalized',alreadyRecorded=false,ignoreProof=false}={}){
  const manifest={root:'fixture-root',snapshotHash:'fixture-snapshot',expiresAt};
  const record={mint,programId,authority:authority.publicKey.toBase58(),snapshotBasis:'pump-migration',
    manifest,openingSignature:alreadyRecorded?signature:null};
  const intent={cluster:'devnet',approvedHash,programId,authority:record.authority,mint,
    root:manifest.root,snapshotHash:manifest.snapshotHash,action:'open'};
  const state={communityExecutions:{[executionKey]:{key:executionKey,intent,intentHash:allocationAuditHash(intent),
    status:'verification-pending',signature,blockhash,lastValidBlockHeight:1000,signedTransaction:'saved-bytes'}}};
  const store={read:async()=>structuredClone(state),update:async update=>update(state)};
  const receipt={slot:1234,blockTime:migrationAt+299,meta:{err:null}};
  const connection={
    getGenesisHash:async()=>DEVNET_GENESIS_HASH,
    getTransaction:t.mock.fn(async()=>outcome==='finalized'?receipt:null),
    getSignatureStatuses:async()=>({value:[outcome==='unlanded'||outcome==='uncertain'?null:{confirmationStatus:'finalized',err:null}]}),
    isBlockhashValid:async()=>({value:outcome==='uncertain'}),
    getBlockHeight:async()=>1151,
    sendRawTransaction:t.mock.fn(async()=>assert.fail('Expired opening attempted a broadcast')),
  };
  const service={
    recordOpening:t.mock.fn(async input=>{
      assert.deepEqual(input,{mint,signature});
      assert.ok(receipt.blockTime<expiresAt);
      record.openingSignature=signature;
    }),
    approvalInstruction:async()=>assert.fail('Expired opening prepared approval'),
    openingInstruction:async()=>assert.fail('Expired opening prepared a transaction'),
  };
  if(ignoreProof)service.recordOpening=async()=>assert.fail('Signature status is not an opening receipt');
  const restart=()=>createCommunityAutoDelivery({connection,store,service,authority,programId,approvedHash,
    now:()=>expiresAt*1000});
  return {record,state,service,connection,restart,receipt};
}

test('recovers a finalized opening saved before the 300-second deadline after worker restart',async t=>{
  const {record,state,service,connection,restart}=fixture(t);
  assert.equal(record.openingSignature,null);
  assert.equal((await restart().open(record)).status,'finalized');
  assert.equal(record.openingSignature,signature);
  assert.deepEqual(state.communityExecutions[executionKey].proof,{signature,finalized:true,balanceDeltaVerified:true,slot:1234});
  assert.equal(state.communityExecutions[executionKey].signedTransaction,'saved-bytes');
  assert.equal((await restart().open(record)).status,'opened');
  assert.equal(service.recordOpening.mock.callCount(),1);
  assert.equal(connection.sendRawTransaction.mock.callCount(),0);
});

test('keeps an expired opening original for reconciliation without creating another attempt',async t=>{
  const {record,state,connection,restart}=fixture(t,{outcome:'unlanded'});
  const before=structuredClone(state);
  assert.equal((await restart().open(record)).status,'expired');
  const saved=state.communityExecutions[executionKey];
  assert.equal(saved.status,'verification-pending');
  assert.equal(saved.signature,signature);
  assert.equal(saved.signedTransaction,'saved-bytes');
  assert.deepEqual(state,before);
  assert.equal((await restart().open(record)).status,'expired');
  assert.equal(connection.getTransaction.mock.callCount(),2);
  assert.equal(connection.sendRawTransaction.mock.callCount(),0);
});

test('keeps an uncertain opening untouched after the deadline while the blockhash remains valid',async t=>{
  const {record,state,connection,restart}=fixture(t,{outcome:'uncertain'});
  const before=structuredClone(state);
  assert.equal((await restart().open(record)).status,'expired');
  assert.deepEqual(state,before);
  assert.equal(connection.getTransaction.mock.callCount(),1);
  assert.equal(connection.sendRawTransaction.mock.callCount(),0);
});

test('keeps a journal pending when a saved opening has status but lacks its receipt',async t=>{
  const {record,state,restart}=fixture(t,{outcome:'missing-receipt',alreadyRecorded:true,ignoreProof:true});
  const before=structuredClone(state);
  assert.equal((await restart().open(record)).status,'opened');
  assert.deepEqual(state,before);
});

test('a recovered opening does not rescan 28 never-signed recipients after expiry',async t=>{
  const {record,state,service,connection}=fixture(t);
  const leaves=Array.from({length:28},(_,index)=>({index,recipient:address(index+10).toBase58(),amount:'100'}));
  record.manifest.leaves=leaves;
  const rewardState={communityDrops:{[mint]:record}};
  const store={read:async()=>structuredClone(state),update:async update=>update(state)};
  const rewardStore={read:async()=>structuredClone(rewardState),transaction:async update=>update(rewardState)};
  state.launches={[mint]:{mint,cluster:'devnet',onchainVerified:true,communityAirdrop:{reservedTokens:2800},
    pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId,initialAuthority:record.authority}}};
  service.prepared=async()=>structuredClone(record);
  service.recipientProof=t.mock.fn(async({wallet})=>{
    const leaf=leaves.find(candidate=>candidate.recipient===wallet);
    return leaf.index<3?{status:'claimed',payment:address(leaf.index+60).toBase58()}:{status:'expired'};
  });

  const restart=()=>createCommunityDeliveryRuntime({store,automaticRewardStore:rewardStore,solanaCluster:'devnet',
    connection,serviceFactory:()=>service,v3AuthorityKeypair:()=>authority,now:()=>expiresAt*1000,
    env:{FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,
      FUNDED_V3_PROGRAM_DATA_SHA256:approvedHash},
    deliveryFactory:options=>createCommunityAutoDelivery({...options,now:()=>expiresAt*1000})});
  await restart().tick();
  assert.equal(rewardState.communityDeliveryStatus.examined,0);
  assert.equal(rewardState.communityDeliveryCursors[mint],8);
  await restart().tick();
  assert.equal(rewardState.communityDeliveryStatus.examined,0);
  assert.equal(service.recipientProof.mock.callCount(),0);
  assert.equal(service.recordOpening.mock.callCount(),1);
  assert.equal(connection.sendRawTransaction.mock.callCount(),0);
});

test('wrong genesis rejects opening reconciliation without changing state or broadcasting',async t=>{
  const f=fixture(t);f.connection.getGenesisHash=async()=>'wrong-genesis';const before=structuredClone(f.state);
  await assert.rejects(f.restart().open(f.record),/requires Devnet/);
  assert.deepEqual(f.state,before);assert.equal(f.connection.sendRawTransaction.mock.callCount(),0);
});
test('changed immutable root rejects opening reconciliation without changing state or broadcasting',async t=>{
  const f=fixture(t);f.record.manifest.root='changed-root';const before=structuredClone(f.state);
  await assert.rejects(f.restart().open(f.record),/immutable community execution intent changed/);
  assert.deepEqual(f.state,before);assert.equal(f.connection.sendRawTransaction.mock.callCount(),0);
});
test('rejected opening proof cannot finalize a journal or broadcast',async t=>{
  const f=fixture(t);f.service.recordOpening=async()=>{throw Error('immutable receipt mismatch');};const before=structuredClone(f.state);
  await assert.rejects(f.restart().open(f.record),/immutable receipt mismatch/);
  assert.deepEqual(f.state,before);assert.equal(f.connection.sendRawTransaction.mock.callCount(),0);
});
test('expired opening with an empty journal cannot prepare or broadcast',async t=>{
  const f=fixture(t);delete f.state.communityExecutions[executionKey];const before=structuredClone(f.state);
  assert.equal((await f.restart().open(f.record)).status,'expired');assert.deepEqual(f.state,before);
  assert.equal(f.connection.getTransaction.mock.callCount(),0);assert.equal(f.connection.sendRawTransaction.mock.callCount(),0);
});

test('community opening proof rejects missing or unsafe finalized slots before recording or releasing a reservation',async t=>{
  for(const slot of [undefined,0,-1,Number.MAX_SAFE_INTEGER+1,NaN,Infinity]){
    const f=fixture(t);f.receipt.slot=slot;const before=structuredClone(f.state);
    await assert.rejects(f.restart().open(f.record),/Finalized community opening slot is unavailable/);
    assert.equal(f.service.recordOpening.mock.callCount(),0);assert.deepEqual(f.state,before);assert.equal(f.connection.sendRawTransaction.mock.callCount(),0);
  }
});

test('worker restart closes expired unsigned preparation before skipping historical manifests without proof or payout RPC',async t=>{
  const f=fixture(t);const row=f.state.communityExecutions[executionKey];
  delete row.signature;delete row.signedTransaction;delete row.blockhash;delete row.lastValidBlockHeight;
  row.status='preparing';row.createdAt='original';row.leaseUntil=expiresAt*1000+60000;
  f.record.manifest.leaves=[];
  f.state.launches={[mint]:{mint,cluster:'devnet',onchainVerified:true,communityAirdrop:{reservedTokens:2800},
    pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId,initialAuthority:f.record.authority}}};
  const store={read:async()=>structuredClone(f.state),update:async update=>update(f.state)};
  const ledger={communityDrops:{[mint]:f.record}};
  const runtime=createCommunityDeliveryRuntime({store,automaticRewardStore:{read:async()=>structuredClone(ledger),transaction:async update=>update(ledger)},
    solanaCluster:'devnet',connection:f.connection,v3AuthorityKeypair:()=>authority,now:()=>expiresAt*1000,
    serviceFactory:()=>assert.fail('Unsigned expired manifests need no chain proof service'),
    env:{FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:approvedHash}});
  await runtime.tick();assert.equal(row.status,'expired-unsigned');assert.equal(row.createdAt,'original');
  assert.equal(row.leaseUntil,0);assert.equal(f.connection.sendRawTransaction.mock.callCount(),0);assert.equal(f.connection.getTransaction.mock.callCount(),0);
});
