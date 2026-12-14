import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {Keypair,PublicKey,VersionedTransaction} from '@solana/web3.js';
import {buildCommunitySnapshotApprovalInstruction,communityAddresses} from '../server/community-claim-chain.mjs';
import {ensureSnapshotApproval} from '../server/community-app-owner.mjs';
import {DEVNET_GENESIS_HASH} from '../server/automatic-reward-chain.mjs';
import {createHash} from 'node:crypto';
const fixture=()=>{
 const appOwner=Keypair.generate(),programId=String(Keypair.generate().publicKey),authority=String(Keypair.generate().publicKey),mint=String(Keypair.generate().publicKey);
 const record={mint,authority,programId,creator:String(Keypair.generate().publicKey),eligibilityMint:String(Keypair.generate().publicKey),snapshotBasis:'pump-migration',automaticDeliveryVersion:2,
  manifest:{root:'a'.repeat(64),snapshotHash:'b'.repeat(64),migrationSignature:bs58.encode(Buffer.alloc(64,1)),migrationSlot:123,migrationBlockTime:100,totalAmount:'100',leaves:[{}],expiresAt:10000}};
 const {approval}=communityAddresses({programId,authority,mint}),state={communityExecutions:{}},sent=[];let account=null,receipt=null,status=null,signs=0,lost=false;
 const store={read:async()=>structuredClone(state),update:async f=>f(state)};
 const ix=()=>buildCommunitySnapshotApprovalInstruction({programId,appOwner:appOwner.publicKey,programData:Keypair.generate().publicKey,authority,creator:record.creator,mint,eligibilityMint:record.eligibilityMint,manifest:record.manifest});
 const instruction=ix();
 const bytes=Buffer.alloc(325);createHash('sha256').update('account:CommunitySnapshotApproval').digest().subarray(0,8).copy(bytes);
 for(const [offset,value] of [[8,authority],[40,record.creator],[72,mint],[104,record.eligibilityMint]])new (appOwner.publicKey.constructor)(value).toBuffer().copy(bytes,offset);
 Buffer.from(record.manifest.root,'hex').copy(bytes,136);Buffer.from(record.manifest.snapshotHash,'hex').copy(bytes,168);Buffer.from(bs58.decode(record.manifest.migrationSignature)).copy(bytes,200);
 bytes.writeBigUInt64LE(123n,264);bytes.writeBigInt64LE(100n,272);bytes.writeBigUInt64LE(100n,280);bytes.writeUInt32LE(1,288);
 bytes[292]=PublicKey.findProgramAddressSync([Buffer.from('snapshot-approval-v1'),new PublicKey(authority).toBuffer(),new PublicKey(mint).toBuffer()],new PublicKey(programId))[1];appOwner.publicKey.toBuffer().copy(bytes,293);
 const connection={getGenesisHash:async()=>DEVNET_GENESIS_HASH,getAccountInfo:async()=>account,getLatestBlockhash:async()=>({blockhash:'11111111111111111111111111111111',lastValidBlockHeight:500}),
  getMinimumBalanceForRentExemption:async()=>1166475,getFeeForMessage:async()=>({value:5000}),isBlockhashValid:async()=>({value:true}),
  getBalanceAndContext:async()=>({context:{slot:555},value:525707611}),getSignatureStatuses:async()=>({value:[status]}),getTransaction:async()=>receipt,
  sendRawTransaction:async wire=>{const tx=VersionedTransaction.deserialize(wire),signature=bs58.encode(tx.signatures[0]);
   const saved=Object.values(state.communityExecutions).find(row=>row.signature===signature);assert(saved?.signedTransaction,'Exact wire must be durable before send');assert.equal(saved.signedTransaction,Buffer.from(wire).toString('base64'));
   sent.push(signature);if(lost)throw Error('Lost acknowledgement');
   account={owner:instruction.programId,executable:false,data:bytes};status={confirmationStatus:'finalized',slot:555,err:null};
   const pre=tx.message.staticAccountKeys.map(()=>0);pre[0]=525707611;const post=[...pre];post[0]-=1171475;post[tx.message.staticAccountKeys.findIndex(k=>k.equals(approval))]=1166475;
   receipt={slot:555,transaction:{message:tx.message,signatures:[signature]},meta:{err:null,fee:5000,preBalances:pre,postBalances:post}};return signature;}};
 const signer={publicKey:appOwner.publicKey,get secretKey(){signs++;return appOwner.secretKey;}};
 const args={connection,store,service:{approvalInstruction:async()=>instruction},appOwner:signer,mint,approval,record,programId,approvedHash:'c'.repeat(64),expiresAt:10000,now:()=>1000000,pollMs:1};
 return {args,state,sent,bytes,get signs(){return signs;},get receipt(){return receipt;},set lost(v){lost=v;},set account(v){account=v;},set status(v){status=v;}};
};
test('approval persists exact wire, validates proof and restart never signs or pays twice',async()=>{
 const f=fixture();assert.equal(await ensureSnapshotApproval(f.args),'approved');assert.equal(f.signs,1);assert.equal(f.sent.length,1);
 assert.equal(await ensureSnapshotApproval(f.args),'approved');assert.equal(f.signs,1);assert.equal(f.sent.length,1);
});
test('lost acknowledgement retains only original signed wire across restart',async()=>{
 const f=fixture();f.lost=true;await assert.rejects(ensureSnapshotApproval(f.args),/pending|reconciliation/i);
 const original=Object.values(f.state.communityExecutions).find(x=>x.signature);assert(original?.signedTransaction);f.lost=false;
 assert.equal(await ensureSnapshotApproval(f.args),'approved');assert.equal(f.signs,1);assert.equal(f.sent[0],f.sent[1]);
});
test('corrupt saved wire, changed scope and unrelated existing approval reject before signing or replacement',async()=>{
 for(const mutate of [f=>{const r=Object.values(f.state.communityExecutions).find(x=>x.signature);r.signedTransaction=Buffer.from('corrupt').toString('base64');},
  f=>{f.args.record.manifest.root='d'.repeat(64);},f=>{f.args.approval=Keypair.generate().publicKey;}]){
  const f=fixture();f.lost=true;await assert.rejects(ensureSnapshotApproval(f.args));mutate(f);const before=f.sent.length;await assert.rejects(ensureSnapshotApproval(f.args));assert.equal(f.signs,1);assert.equal(f.sent.length,before);
 }
 const f=fixture();f.account={owner:f.args.appOwner.publicKey,executable:false,data:f.bytes};await assert.rejects(ensureSnapshotApproval(f.args));assert.equal(f.signs,0);
});
test('preexisting approval must bind the full frozen snapshot, program and owner without another debit',async()=>{
 const f=fixture();await ensureSnapshotApproval(f.args);f.state.communityExecutions={};
 assert.equal(await ensureSnapshotApproval(f.args),'existing');assert.equal(f.signs,1);assert.equal(f.sent.length,1);
 for(const offset of [0,8,40,72,104,136,168,200,264,272,280,288,292,293]){
  f.bytes[offset]^=1;await assert.rejects(ensureSnapshotApproval(f.args));f.bytes[offset]^=1;
 }
 assert.equal(f.signs,1);assert.equal(f.sent.length,1);
});
test('owner reserve, exact quote cap, wrong network and persistence failure prevent broadcast',async()=>{
 for(const mutate of [f=>{f.args.connection.getBalanceAndContext=async()=>({context:{slot:555},value:501000000});},
  f=>{f.args.connection.getMinimumBalanceForRentExemption=async()=>2000000;},f=>{f.args.connection.getGenesisHash=async()=> 'mainnet';},
  f=>{f.args.store.update=async()=>{throw Error('Durability failure');};}]){
  const f=fixture();mutate(f);await assert.rejects(ensureSnapshotApproval(f.args));assert.equal(f.signs,0);assert.equal(f.sent.length,0);
 }
});
test('ambiguous original expiry never authorizes an automatic replacement',async()=>{
 const f=fixture();f.lost=true;await assert.rejects(ensureSnapshotApproval(f.args));f.lost=false;
 f.args.connection.isBlockhashValid=async()=>({value:false});f.args.connection.getBlockHeight=async()=>1000;
 await assert.rejects(ensureSnapshotApproval(f.args),/pending/);
 await assert.rejects(ensureSnapshotApproval(f.args),/expired original/);assert.equal(f.signs,1);assert.equal(f.sent.length,1);
});
test('receipt signatures, matching finalized slot, complete metadata and exact debit are mandatory on restart',async()=>{
 for(const mutate of [f=>{f.receipt.transaction.signatures=['wrong'];},f=>{f.status={confirmationStatus:'finalized',slot:556,err:null};},
  f=>{delete f.receipt.meta.err;},f=>{delete f.receipt.meta.fee;},f=>{f.receipt.meta.preBalances[0]=-1;},
  f=>{f.receipt.meta.postBalances[0]-=2000000;},f=>{f.receipt.meta.postBalances.pop();},
  f=>{f.receipt.meta.postBalances[f.receipt.transaction.message.staticAccountKeys.findIndex(k=>k.equals(f.args.approval))]++;}]){
  const f=fixture();await ensureSnapshotApproval(f.args);mutate(f);await assert.rejects(ensureSnapshotApproval(f.args));assert.equal(f.signs,1);assert.equal(f.sent.length,1);
 }
});
test('two concurrent attempts cannot sign two approvals for the same snapshot',async()=>{
 const f=fixture();await Promise.allSettled([ensureSnapshotApproval(f.args),ensureSnapshotApproval(f.args)]);
 assert.equal(f.signs,1);assert.equal(f.sent.length,1);assert.equal(await ensureSnapshotApproval(f.args),'approved');
});
test('keyed corrupt approval containers and reservation metadata reject before signer access',async()=>{
 for(const invalid of [null,false,0,'']){
  for(const mutate of [f=>{f.state.communityExecutions[`community:${f.args.mint}:approve`]=invalid;},f=>{f.state.communityExecutions=invalid;},
   f=>{f.state.communityExecutions.__payer_reservations_v1=invalid;}]){
   const f=fixture();mutate(f);await assert.rejects(ensureSnapshotApproval(f.args));assert.equal(f.signs,0);assert.equal(f.sent.length,0);
  }
 }
});
test('a fee increase in the final confirmed journal quote cannot exceed the 2m approval cap before signing',async()=>{
 const f=fixture();let quotes=0;
 f.args.connection.getMinimumBalanceForRentExemption=async()=>1995000;
 f.args.connection.getFeeForMessage=async()=>({value:++quotes===1?5000:100000});
 await assert.rejects(ensureSnapshotApproval(f.args));assert.equal(f.signs,0);assert.equal(f.sent.length,0);
});
