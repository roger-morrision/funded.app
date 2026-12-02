import assert from 'node:assert/strict';
import test from 'node:test';
import {PublicKey} from '@solana/web3.js';
import {allocationAuditHash} from '../server/allocation-audit-hash.mjs';
import * as journal from '../server/community-execution-journal.mjs';
const key=n=>String(new PublicKey(new Uint8Array(32).fill(n)));
test('expired unsigned journal reconciliation is terminal, idempotent and preserves signed ambiguity and history',async()=>{
  assert.equal(typeof journal.retireExpiredUnsignedCommunityExecutions,'function');
  const record={mint:key(1),programId:key(2),authority:key(3),manifest:{root:'root',snapshotHash:'snapshot',expiresAt:300,leaves:[{recipient:key(4)}]}};
  const intent={cluster:'devnet',approvedHash:'a'.repeat(64),mint:record.mint,programId:record.programId,authority:record.authority,root:'root',snapshotHash:'snapshot',action:'open'};
  const name=`community:${record.mint}:open`;
  const unsigned={key:name,intent,intentHash:allocationAuditHash(intent),status:'preparing',leaseUntil:999999,createdAt:'original',token:'token'};
  const signed={...unsigned,key:`community:${record.mint}:${key(4)}`,signature:'ambiguous',signedTransaction:'immutable-bytes'};
  const state={communityExecutions:{[name]:unsigned,[signed.key]:signed}};
  const store={read:async()=>structuredClone(state),update:async fn=>fn(state)};
  await journal.retireExpiredUnsignedCommunityExecutions({store,record,now:()=>299999});assert.equal(unsigned.status,'preparing');
  await journal.retireExpiredUnsignedCommunityExecutions({store,record,now:()=>300000});
  assert.equal(unsigned.status,'expired-unsigned');assert.equal(unsigned.leaseUntil,0);assert.equal(unsigned.createdAt,'original');
  assert.deepEqual(unsigned.intent,intent);assert.equal(unsigned.expiredAt,'1970-01-01T00:05:00.000Z');assert.equal(signed.status,'preparing');
  const before=structuredClone(state);await journal.retireExpiredUnsignedCommunityExecutions({store,record,now:()=>301000});assert.deepEqual(state,before);
});

test('expiry cannot retire bytes lacking a signature or a row whose immutable manifest identity differs',async()=>{
  const record={mint:key(1),programId:key(2),authority:key(3),manifest:{root:'root',snapshotHash:'snapshot',expiresAt:300,leaves:[]}};
  const intent={cluster:'devnet',approvedHash:'a'.repeat(64),mint:record.mint,programId:record.programId,authority:record.authority,root:'root',snapshotHash:'snapshot',action:'open'};
  const name=`community:${record.mint}:open`,row={intent,intentHash:allocationAuditHash(intent),status:'preparing',signedTransaction:'unidentified-bytes'};
  const state={communityExecutions:{[name]:row}},store={update:async fn=>fn(state)};
  const before=structuredClone(state);await journal.retireExpiredUnsignedCommunityExecutions({store,record,now:()=>300000});assert.deepEqual(state,before);
  delete row.signedTransaction;record.manifest.root='changed';
  await assert.rejects(journal.retireExpiredUnsignedCommunityExecutions({store,record,now:()=>300000}),/immutable manifest/);
  assert.equal(row.status,'preparing');
});
