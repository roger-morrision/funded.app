import test from 'node:test';import assert from 'node:assert/strict';import {communityCloseFixture} from './fixtures/community-close-fixture.mjs';
import {bindCommunityMintMaximum} from '../server/community-mint-budget.mjs';import {allocationAuditHash} from '../server/allocation-audit-hash.mjs';
import {TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {Keypair,TransactionMessage,VersionedTransaction} from '@solana/web3.js';import bs58 from 'bs58';import {closeInstructions,requireCommunityCloseMessage,requireCommunityCloseWire,verifiedStoredCommunityClose,communityCloseRecordIdentity} from '../server/community-close-proof.mjs';
test('actual expired closer reserves the shared budget and persists exact original wire and signature before its only broadcast',async()=>{
 const f=communityCloseFixture();await f.run();assert.equal(f.counters.send,1);assert.equal(f.counters.signing,1);const row=f.state.communityExecutions[`community:${f.mint}:close`];assert.equal(row.status,'finalized');assert.equal(row.proof.unclaimedBaseUnits,'900');assert.equal(row.mintDebitProof.payerDebitLamports,'1005000');
 const before={...f.counters};await f.run();assert.deepEqual(f.counters,before);assert.equal(f.rewardState.communityDrops[String(f.mint)].closingSignature,row.signature);
});
test('lost acknowledgement and unavailable proof preserve one original; signer-free restart reconciles without replacement or rebroadcast',async()=>{
 const f=communityCloseFixture();f.lostAck(true);f.missing(true);await f.run();const row=f.state.communityExecutions[`community:${f.mint}:close`];assert(row.signature&&row.signedTransaction);const original=structuredClone(row),before={...f.counters};
 await f.run();assert.deepEqual(f.counters,before);assert.equal(f.state.communityExecutions[row.key].signature,original.signature);f.missing(false);await f.run();assert.deepEqual(f.counters,before);assert.equal(f.state.communityExecutions[row.key].status,'finalized');
});
test('malformed close maps and unsafe authority reserve fail closed before signing or transport',async()=>{
 for(const invalid of [[],null,false,0,'']){const f=communityCloseFixture();await f.store.update(s=>{s.communityExecutions=invalid;});await assert.rejects(f.run());assert.equal(f.counters.signing+f.counters.send,0);}
 const f=communityCloseFixture();f.balance(3000005000);await assert.rejects(f.run());assert.equal(f.counters.signing+f.counters.send,0);
});
test('an expired unknown original close is never retired or replaced even when its blockhash cannot land',async()=>{
 const f=communityCloseFixture();f.missing(true);await f.run();const key=`community:${f.mint}:close`,signature=f.state.communityExecutions[key].signature,before={...f.counters};
 f.connection.isBlockhashValid=async()=>({value:false});f.connection.getBlockHeight=async()=>4000;await f.run();assert.equal(f.state.communityExecutions[key].signature,signature);await f.run();assert.deepEqual(f.counters,before);
});
test('canonical source and mint corruption stop the actual closer before private signing',async()=>{
 for(const corrupt of [f=>f.accounts.get(String(f.source)).data[0]^=1,f=>f.accounts.get(String(f.source)).data[32]^=1,f=>f.accounts.get(String(f.mint)).data[45]=0]){
  const f=communityCloseFixture();corrupt(f);await assert.rejects(f.run());assert.equal(f.counters.signing+f.counters.send,0);
 }
});
test('historical finalized closes are explicitly adopted as receipt reconciliation without invented lifetime or presign evidence',async()=>{
 const f=communityCloseFixture();await f.run();const key=`community:${f.mint}:close`,original=f.state.communityExecutions[key].signature,before={...f.counters};
 await f.store.update(s=>{delete s.communityExecutions[key];});await f.run();const row=f.state.communityExecutions[key];assert.equal(row.signature,original);assert.equal(row.status,'finalized');assert.equal(row.reconciliationOrigin,'legacy-finalized-close-receipt');assert.equal(row.journaledBeforeBroadcast,false);assert.equal(row.lastValidBlockHeight,undefined);assert.equal(row.mintDebitQuote.origin,'finalized-receipt-reconciliation');assert.equal(row.mintDebitProof.payerDebitLamports,'1005000');assert.deepEqual(f.counters,before);
});
test('a legacy close with missing proof and an already closed account cannot request a fresh signature',async()=>{
 const f=communityCloseFixture();await f.run();await f.store.update(s=>{delete s.communityExecutions[`community:${f.mint}:close`];});const before={...f.counters};f.missing(true);await f.run();assert.deepEqual(f.counters,before);assert.equal(f.state.communityExecutions[`community:${f.mint}:close`],undefined);
 await f.ledger.transaction(s=>{delete s.communityDrops[String(f.mint)].closingSignature;});await f.run();assert.deepEqual(f.counters,before);
});
test('two independent close callers share one atomic preparation lease and one original broadcast',async()=>{
 const f=communityCloseFixture();await Promise.all([f.run(),f.run()]);assert.equal(f.counters.signing,1);assert.equal(f.counters.send,1);assert.equal(f.state.communityExecutions[`community:${f.mint}:close`].status,'finalized');
});
test('the immutable per-mint cap includes other genuine pending community liabilities before signing a close',async()=>{
 const f=communityCloseFixture();await f.store.update(s=>{for(let n=0;n<5;n++){const intent={cluster:'devnet',mint:String(f.mint),authority:String(f.authority),programId:String(f.program),approvedHash:f.approvedHash,action:'open'},row={intent,intentHash:allocationAuditHash(intent),status:'verification-pending'};bindCommunityMintMaximum(row,{kind:'fee-rent-v1',feeLamports:'5000',rentLamports:'9895000',totalLamports:'9900000',token:'existing'+n});row.signature='original'+n;s.communityExecutions[`community:${f.mint}:prior${n}`]=row;}});
 await assert.rejects(f.run(),/per-mint debit cap/);assert.equal(f.counters.signing+f.counters.send,0);
});
test('receipt mutation and frozen expiry owner or canonical remainder changes cannot be accepted or cause a replacement',async()=>{
 for(const mutate of [f=>f.receipts.values().next().value.meta.postTokenBalances[1].uiTokenAmount.amount='899',f=>f.receipts.values().next().value.transaction.signatures=['changed'],f=>f.receipts.values().next().value.meta.postBalances[0]--,f=>f.data[72]^=1,f=>f.data.writeBigInt64LE(BigInt(f.record.manifest.expiresAt-1),336),f=>f.receipts.values().next().value.blockTime=f.record.manifest.expiresAt-1]){
  const f=communityCloseFixture();await f.run();const before={...f.counters};mutate(f);await assert.rejects(f.direct());assert.deepEqual(f.counters,before);
 }
});
test('a matching finalized failed original records its exact authenticated fee and keeps the same signature without replacement',async()=>{
 const f=communityCloseFixture();f.missing(true);await f.run();const key=`community:${f.mint}:close`,before={...f.counters},receipt=f.receipts.values().next().value,signature=receipt.transaction.signatures[0];
 receipt.meta.err={InstructionError:[1,6000]};receipt.meta.postBalances=[...receipt.meta.preBalances];receipt.meta.postBalances[0]-=5000;receipt.meta.postTokenBalances=structuredClone(receipt.meta.preTokenBalances);f.data[348]=0;f.missing(false);
 await f.run();const row=f.state.communityExecutions[key];assert.equal(row.status,'failed-finalized');assert.equal(row.signature,signature);assert.equal(row.mintDebitProof.payerDebitLamports,'5000');assert.equal(row.debitReservation,undefined);await f.run();assert.deepEqual(f.counters,before);
});
test('canonical missing Token2022 ATA includes its immutable-owner extension in the real presign rent bound',async()=>{
 const f=communityCloseFixture({tokenProgram:TOKEN_2022_PROGRAM_ID});await f.run();const row=f.state.communityExecutions[`community:${f.mint}:close`];assert.equal(row.status,'finalized');assert.equal(row.mintDebitQuote.rentLamports,'1005000');assert.equal(row.mintDebitProof.payerDebitLamports,'1010000');
});
test('terminal batch history skips RPC only after exact durable proof matches the immutable record; changed records reenter verification',async()=>{
 const f=communityCloseFixture();await f.run();const before={...f.counters};f.connection.getAccountInfo=async()=>assert.fail('Terminal history should not repeat RPC');await f.run();assert.deepEqual(f.counters,before);
 await f.ledger.transaction(s=>{s.communityDrops[String(f.mint)].snapshot.slot++;});await assert.rejects(f.run(),/Terminal history/);assert.deepEqual(f.counters,before);
});
test('terminal history with corrupt retained token/native evidence falls back to strict verification and never signs',async()=>{
 for(const mutate of [row=>row.proof.receiptEvidence.meta.postTokenBalances[1].uiTokenAmount.amount='899',row=>row.proof.receiptEvidenceHash='d'.repeat(64),row=>row.mintDebitProof.payerDebitLamports='1']){
  const f=communityCloseFixture();await f.run();const before={...f.counters};await f.store.update(s=>mutate(s.communityExecutions[`community:${f.mint}:close`]));f.connection.getAccountInfo=async()=>assert.fail('Strict fallback RPC reached');await assert.rejects(f.run(),/Strict fallback/);assert.deepEqual(f.counters,before);
 }
});
test('an existing canonical remainder ATA costs only its actual transaction fee',async()=>{
 const f=communityCloseFixture({existingRemainder:true});await f.run();const row=f.state.communityExecutions[`community:${f.mint}:close`];assert.equal(row.status,'finalized');assert.equal(row.mintDebitQuote.rentLamports,'0');assert.equal(row.mintDebitProof.payerDebitLamports,'5000');
});
test('a genuine legacy signed close receipt is adopted after the fact with no fabricated signing lifetime',async()=>{
 const f=communityCloseFixture();await f.run();const key=`community:${f.mint}:close`,old=f.state.communityExecutions[key],original=f.receipts.get(old.signature),oldKeys=original.transaction.message.staticAccountKeys;
 const message=new TransactionMessage({payerKey:f.authority,recentBlockhash:original.transaction.message.recentBlockhash,instructions:closeInstructions(old.intent)}).compileToLegacyMessage(),tx=new VersionedTransaction(message);tx.sign([Keypair.fromSeed(Buffer.alloc(32,1))]);const signature=bs58.encode(tx.signatures[0]),newKeys=message.staticAccountKeys;
 const positions=newKeys.map(k=>oldKeys.findIndex(p=>p.equals(k))),mapTokens=rows=>rows.map(r=>({...r,accountIndex:newKeys.findIndex(k=>k.equals(oldKeys[r.accountIndex]))}));
 const receipt={...original,transaction:{message,signatures:[signature]},meta:{...original.meta,preBalances:positions.map(i=>original.meta.preBalances[i]),postBalances:positions.map(i=>original.meta.postBalances[i]),preTokenBalances:mapTokens(original.meta.preTokenBalances),postTokenBalances:mapTokens(original.meta.postTokenBalances)}};
 f.receipts.set(signature,receipt);await f.store.update(s=>{delete s.communityExecutions[key];});await f.ledger.transaction(s=>{s.communityDrops[String(f.mint)].closingSignature=signature;});const before={...f.counters};await f.run();
 const row=f.state.communityExecutions[key];assert.equal(row.status,'finalized');assert.equal(row.signature,signature);assert.equal(row.lastValidBlockHeight,undefined);assert.equal(row.journaledBeforeBroadcast,false);assert.equal(row.mintDebitProof.payerDebitLamports,'1005000');assert.deepEqual(f.counters,before);
});
test('correctly signed canonical close bytes reject any changed signer or writable header privileges',async()=>{
 const f=communityCloseFixture();f.missing(true);await f.run();const row=f.state.communityExecutions[`community:${f.mint}:close`],original=VersionedTransaction.deserialize(Buffer.from(row.signedTransaction,'base64'));
 for(const edit of [m=>m.header.numReadonlyUnsignedAccounts--,m=>m.header.numReadonlySignedAccounts=1]){
  const tx=VersionedTransaction.deserialize(original.serialize());edit(tx.message);tx.sign([Keypair.fromSeed(Buffer.alloc(32,1))]);const changed={...row,signature:bs58.encode(tx.signatures[0]),signedTransaction:Buffer.from(tx.serialize()).toString('base64')};
  assert.throws(()=>requireCommunityCloseMessage(tx.message,row.intent));assert.throws(()=>requireCommunityCloseWire(changed,row.intent));
 }
});
test('terminal receipt semantics cannot be moved to a different ordinary mint or relabeled root even after summary hashes are recomputed',async()=>{
 const f=communityCloseFixture();await f.store.update(s=>{delete s.communityExecutions.__mint_budgets_v1;});await f.run();const row=f.state.communityExecutions[`community:${f.mint}:close`],record=f.rewardState.communityDrops[String(f.mint)];
 for(const edit of [(r,c)=>{c.mint=String(Keypair.fromSeed(Buffer.alloc(32,91)).publicKey);r.key=`community:${c.mint}:close`;},r=>r.intent.root='d'.repeat(64),r=>r.intent.snapshotHash='e'.repeat(64),r=>r.intent.totalBaseUnits='999']){
  const r=structuredClone(row),c=structuredClone(record);edit(r,c);r.intent.recordIdentityHash=communityCloseRecordIdentity(c);r.intentHash=allocationAuditHash(r.intent);assert.equal(verifiedStoredCommunityClose({row:r,record:c,programId:String(f.program),approvedHash:f.approvedHash}),false);
 }
});
test('normal original lifetime metadata must match both retained wire and finalized receipt; historical adoption alone may lack it',async()=>{
 const f=communityCloseFixture();f.missing(true);await f.run();const key=`community:${f.mint}:close`,row=f.state.communityExecutions[key];
 for(const edit of [r=>r.blockhash=String(Keypair.fromSeed(Buffer.alloc(32,90)).publicKey),r=>r.lastValidBlockHeight=0,r=>delete r.blockhash,r=>delete r.lastValidBlockHeight]){const changed=structuredClone(row);edit(changed);assert.throws(()=>requireCommunityCloseWire(changed,row.intent));}
 f.missing(false);await f.run();await f.store.update(s=>{s.communityExecutions[key].blockhash=String(Keypair.fromSeed(Buffer.alloc(32,89)).publicKey);});const before={...f.counters};await assert.rejects(f.direct());assert.deepEqual(f.counters,before);
});
test('an authenticated fee-only failure before chain expiry is reconciled without relaxing successful-close expiry',async()=>{
 const f=communityCloseFixture();f.missing(true);await f.run();const key=`community:${f.mint}:close`,before={...f.counters},receipt=f.receipts.values().next().value;
 receipt.blockTime=f.record.manifest.expiresAt-1;receipt.meta.err={InstructionError:[1,6000]};receipt.meta.postBalances=[...receipt.meta.preBalances];receipt.meta.postBalances[0]-=5000;receipt.meta.postTokenBalances=structuredClone(receipt.meta.preTokenBalances);f.data[348]=0;f.missing(false);
 await f.run();assert.equal(f.state.communityExecutions[key].status,'failed-finalized');assert.equal(f.state.communityExecutions[key].mintDebitProof.payerDebitLamports,'5000');assert.deepEqual(f.counters,before);
});
