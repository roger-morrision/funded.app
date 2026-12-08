import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {Keypair,PublicKey,TransactionMessage,VersionedTransaction} from '@solana/web3.js';import {TOKEN_PROGRAM_ID} from '@solana/spl-token';import bs58 from 'bs58';
import {communityLeaf} from '../community-merkle.js';import {allocationAuditHash} from '../server/allocation-audit-hash.mjs';
import {createCommunityClaimService} from '../server/community-claim-service.mjs';import {createCommunityAutoDelivery} from '../server/community-auto-delivery.mjs';
import {communityAddresses,buildCommunityClaimInstruction,buildCommunityInitializeInstruction} from '../server/community-claim-chain.mjs';import {DEVNET_GENESIS_HASH} from '../server/automatic-reward-chain.mjs';
const key=n=>Keypair.fromSeed(Buffer.alloc(32,n)).publicKey,hash='a'.repeat(64);
function fixture({paid=true}={}){
 const signer=Keypair.fromSeed(Buffer.alloc(32,1)),authority=signer.publicKey,mint=key(2),program=key(3),recipient=key(4),eligible=key(5),expiresAt=Math.floor(Date.now()/1000)-60;
 const {drop,payment}=communityAddresses({programId:program,authority,mint,recipient}),leaf={recipient:String(recipient),amount:'100',index:0,proof:[]};
 const manifest={drop:String(drop),launchMint:String(mint),eligibilityMint:String(eligible),migrationSignature:bs58.encode(Buffer.alloc(64,8)),migrationSlot:10,migrationBlockTime:expiresAt-300,
  totalAmount:'100',allocatedAmount:'100',remainderAmount:'0',root:communityLeaf({drop:String(drop),...leaf}).toString('hex'),snapshotHash:'b'.repeat(64),claimWindowSeconds:300,expiresAt,leaves:[leaf]};
 const record={cluster:'devnet',mint:String(mint),creator:String(authority),authority:String(authority),programId:String(program),eligibilityMint:String(eligible),tokenProgram:String(TOKEN_PROGRAM_ID),
  snapshotBasis:'pump-migration',automaticDeliveryVersion:2,reservedTokens:1,reservedBaseUnits:'100',fundingSignature:'original-funding',migrationSignature:'original-migration',openingSignature:'original-opening',snapshot:{slot:10,blockTime:expiresAt-300},manifest};
 const rewardState={communityDrops:{[String(mint)]:record}},store={read:async()=>structuredClone(rewardState),transaction:async fn=>fn(rewardState)};
 const paymentData=Buffer.alloc(92);createHash('sha256').update('account:CommunityPayment').digest().copy(paymentData,0,0,8);drop.toBuffer().copy(paymentData,8);recipient.toBuffer().copy(paymentData,40);paymentData.writeBigUInt64LE(100n,72);
 const paymentInfo={owner:program,data:paymentData,lamports:1000000,executable:false};const counters={signing:0,broadcast:0,blockhash:0,archiveRead:0};
 const connection={getGenesisHash:async()=>DEVNET_GENESIS_HASH,getAccountInfo:async address=>paid&&address.equals(payment)?paymentInfo:null,
  getMultipleAccountsInfoAndContext:async addresses=>({context:{slot:30},value:addresses.map(address=>paid&&address.equals(payment)?paymentInfo:null)}),
  getLatestBlockhash:async()=>{counters.blockhash++;assert.fail('Legacy recovery requested a new lifetime');},sendRawTransaction:async()=>{counters.broadcast++;assert.fail('Legacy recovery broadcast');}};
 const reserve=()=>({verified:true,status:'drop-active',drop:String(drop),merkleRoot:manifest.root,snapshotHash:manifest.snapshotHash,migrationSlot:10,totalBaseUnits:'100',expiresAt:Math.floor(Date.now()/1000)+600});
 const archive={identity:'c'.repeat(64),save:async()=>assert.fail('Legacy evidence cannot be synthesized'),read:async()=>{counters.archiveRead++;throw Error('Retained raw pointer is invalid');}};
 const service=(options={})=>createCommunityClaimService({connection,store,programId:program,authority,eligibilityMint:eligible,cluster:'devnet',expectedCommunityProgramDataSha256:hash,
  snapshotArchive:archive,reserveReader:async()=>reserve(),programEvidence:async()=>({account:{executable:true},sha256:hash}),...options});
 return{signer,authority,mint,program,recipient,record,leaf,payment,store,rewardState,connection,counters,service};
}
test('archive activation permits status reads only for genuinely absent evidence on expired Devnet legacy records',async()=>{
 const f=fixture(),before=structuredClone(f.record);assert.deepEqual(await f.service().prepared(f.mint),before);assert.deepEqual(f.record,before);assert.equal(f.counters.archiveRead,0);
 for(const value of [null,false,0,'',[],{}]){f.record.snapshotEvidence=value;await assert.rejects(f.service().prepared(f.mint));}delete f.record.snapshotEvidence;
 for(const mutate of [r=>r.manifest.expiresAt=Math.floor(Date.now()/1000)+600,r=>r.manifest.expiresAt=0,r=>r.manifest.expiresAt='1',r=>r.manifest.claimWindowSeconds=0,r=>r.snapshot.blockTime--]){
  Object.assign(f.record,structuredClone(before));mutate(f.record);await assert.rejects(f.service().prepared(f.mint));
 }
 Object.assign(f.record,structuredClone(before));f.record.cluster='mainnet-beta';await assert.rejects(f.service({cluster:'mainnet-beta'}).prepared(f.mint));
});
test('expired unarchived status cannot become claimable or expose new approval opening or payment instructions',async()=>{
 const f=fixture({paid:false}),service=f.service();assert.equal((await service.recipientProof({mint:f.mint,wallet:f.recipient})).status,'expired');
 const wave=await service.automaticRecipientProofWave({record:structuredClone(f.record),leaves:[f.leaf]});assert.equal(wave.get(String(f.recipient)).status,'expired');
 await assert.rejects(service.claimInstruction({mint:f.mint,wallet:f.recipient}));await assert.rejects(service.approvalInstruction({mint:f.mint,appOwner:String(f.authority)}),/expired|legacy/i);
 const state={communityExecutions:{}},delivery=createCommunityAutoDelivery({connection:f.connection,store:{read:async()=>structuredClone(state),update:async fn=>fn(state)},service,
  authority:{publicKey:f.authority,remoteSign:async()=>{f.counters.signing++;assert.fail('Fresh legacy signature');}},programId:String(f.program),approvedHash:hash});
 assert.equal((await delivery.pay(f.record,f.leaf)).status,'expired');assert.deepEqual(state.communityExecutions,{});
 f.record.openingSignature=null;await assert.rejects(service.openingInstruction(f.mint),/expired|legacy/i);assert.equal(f.counters.blockhash+f.counters.broadcast+f.counters.signing,0);
});
test('actual automatic payment recovery authenticates the existing legacy receipt after archive activation with zero signer hash or send calls',async()=>{
 const f=fixture(),built=buildCommunityClaimInstruction({programId:f.program,authority:f.authority,mint:f.mint,tokenProgram:TOKEN_PROGRAM_ID,manifest:f.record.manifest,recipient:f.recipient,payer:f.authority,allowProgramRecipient:true});
 const tx=new VersionedTransaction(new TransactionMessage({payerKey:f.authority,recentBlockhash:String(key(6)),instructions:[built.instruction]}).compileToV0Message());tx.sign([f.signer]);const signature=bs58.encode(tx.signatures[0]),message=tx.message;
 const index=address=>message.staticAccountKeys.findIndex(k=>String(k)===String(address)),token=(address,owner,amount)=>({accountIndex:index(address),mint:String(f.mint),owner:String(owner),programId:String(TOKEN_PROGRAM_ID),uiTokenAmount:{amount}});
 f.connection.getTransaction=async requested=>{assert.equal(requested,signature);return{slot:20,transaction:{message,signatures:[signature]},meta:{err:null,preBalances:message.staticAccountKeys.map(()=>0),
  preTokenBalances:[token(built.vaultToken,f.record.manifest.drop,'1000')],postTokenBalances:[token(built.vaultToken,f.record.manifest.drop,'900'),token(built.recipientToken,f.recipient,'100')]}};};
 const intent={cluster:'devnet',approvedHash:hash,programId:String(f.program),authority:String(f.authority),mint:String(f.mint),root:f.record.manifest.root,snapshotHash:f.record.manifest.snapshotHash,action:String(f.recipient)},keyName=`community:${f.mint}:${f.recipient}`;
 const state={communityExecutions:{[keyName]:{key:keyName,intent,intentHash:allocationAuditHash(intent),signature,status:'verification-pending',signedTransaction:Buffer.from(tx.serialize()).toString('base64')}}};
 const executionStore={read:async()=>structuredClone(state),update:async fn=>fn(state)},authority={publicKey:f.authority,remoteSign:async()=>{f.counters.signing++;assert.fail('Legacy recovery requested a signer');}};
 const restart=()=>createCommunityAutoDelivery({connection:f.connection,store:executionStore,service:f.service(),authority,programId:String(f.program),approvedHash:hash});
 const originalReceipt=f.connection.getTransaction;f.connection.getTransaction=async()=>null;f.connection.getSignatureStatuses=async()=>({value:[{confirmationStatus:'finalized',err:null,slot:20}]});
 const pendingBefore=structuredClone(state);assert.equal((await restart().pay(f.record,f.leaf)).status,'reconciliation-pending');assert.deepEqual(state,pendingBefore);
 f.connection.getTransaction=originalReceipt;
 assert.equal((await restart().pay(f.record,f.leaf)).status,'finalized');assert.equal(state.communityExecutions[keyName].proof.balanceDeltaVerified,true);
 assert.equal((await restart().pay(f.record,f.leaf)).status,'already-paid');assert.equal(state.communityExecutions[keyName].signature,signature);assert.equal(f.counters.blockhash+f.counters.broadcast+f.counters.signing,0);
});
test('an expired legacy opening reconciles only its retained original receipt after archive activation',async()=>{
 const f=fixture();f.record.openingSignature=null;const built=buildCommunityInitializeInstruction({programId:f.program,authority:f.authority,creator:f.record.creator,mint:f.mint,
  eligibilityMint:f.record.eligibilityMint,tokenProgram:TOKEN_PROGRAM_ID,manifest:f.record.manifest,sourceVaultBalance:'100',accountSetup:'program'});
 const tx=new VersionedTransaction(new TransactionMessage({payerKey:f.authority,recentBlockhash:String(key(7)),instructions:built.instructions}).compileToV0Message());tx.sign([f.signer]);const signature=bs58.encode(tx.signatures[0]);
 f.connection.getTransaction=async requested=>{assert.equal(requested,signature);return{slot:20,blockTime:f.record.manifest.expiresAt-1,meta:{err:null},transaction:{message:tx.message,signatures:[signature]}};};
 const intent={cluster:'devnet',approvedHash:hash,programId:String(f.program),authority:String(f.authority),mint:String(f.mint),root:f.record.manifest.root,snapshotHash:f.record.manifest.snapshotHash,action:'open'},keyName=`community:${f.mint}:open`;
 const state={communityExecutions:{[keyName]:{key:keyName,intent,intentHash:allocationAuditHash(intent),signature,status:'verification-pending',signedTransaction:Buffer.from(tx.serialize()).toString('base64')}}};
 const delivery=()=>createCommunityAutoDelivery({connection:f.connection,store:{read:async()=>structuredClone(state),update:async fn=>fn(state)},service:f.service(),
  authority:{publicKey:f.authority,remoteSign:async()=>{f.counters.signing++;assert.fail('Opening recovery requested a signer');}},programId:String(f.program),approvedHash:hash});
 assert.equal((await delivery().open(f.record)).status,'finalized');assert.equal(f.record.openingSignature,signature);assert.equal(state.communityExecutions[keyName].proof.signature,signature);
 assert.equal((await delivery().open(f.record)).status,'opened');assert.equal(f.counters.blockhash+f.counters.broadcast+f.counters.signing,0);
});
