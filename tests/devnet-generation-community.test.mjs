import test from 'node:test';import assert from 'node:assert/strict';
import {generationBoundaryFixture} from './helpers/devnet-generation-boundary-fixture.mjs';
import {executeCommunityJournal} from '../server/community-execution-journal.mjs';
import {createCommunityAutoDelivery} from '../server/community-auto-delivery.mjs';
import {createCommunityClaimService} from '../server/community-claim-service.mjs';
import {createCommunityDeliveryRuntime} from '../server/community-delivery-runtime.mjs';
import {journalSnapshotApproval} from '../server/community-approval-journal.mjs';
import {journalCommunityClose} from '../server/community-close-journal.mjs';
import {communityAddresses} from '../server/community-claim-chain.mjs';
import {generationBoundaryHash} from '../server/devnet-generation-financial-boundary.mjs';
import {deferredBoundarySigningFixture,selectUnavailableGeneration,archivalExpiryBoundaryFixture,nativeCryptoBoundaryOriginal} from './helpers/devnet-generation-boundary-fixture.mjs';
test('direct fresh community journal refuses copied source admission before acquisition preparation signing or send',async()=>{
 const f=generationBoundaryFixture(),intent={cluster:'devnet',mint:f.mint,programId:f.programId,approvedHash:f.approvedHash,authority:String(f.authority.publicKey),action:'open'};
 await assert.rejects(executeCommunityJournal({...f,key:`community:${f.mint}:open`,intent}),/generation|admission/i);
 assert.deepEqual(f.effects,{writes:0,prepare:0,sign:0,send:0,post:0});assert.deepEqual(f.state,{});
});
test('community runtime refuses old launch preparation before capture configuration or custody loading',async()=>{
 const f=generationBoundaryFixture();f.state.launches={[f.mint]:{mint:f.mint,onchainVerified:true,cluster:'devnet',creatorWallet:String(f.keys.wallet.publicKey),pumpFeeRoute:{scope:'per-mint-v3'},communityAirdrop:{reservedTokens:1}}};f.state.communityReserveReceipts={[f.mint]:{signature:'legacy-funding'}};let custody=0;
 const runtime=createCommunityDeliveryRuntime({...f,automaticRewardStore:f.store,solanaCluster:'devnet',env:{FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED:'true'},v3AuthorityKeypair:()=>{custody++;return f.authority;},serviceFactory:f.prepare,deliveryFactory:f.prepare,scanPools:async()=>new Map([[f.mint,{}]]),logger:{error(){}}});
 await runtime.tick({preparationOnly:true});assert.equal(custody,0);assert.equal(f.effects.prepare,0);assert.equal(f.state.communityDrops,undefined);assert.equal(f.state.communityPreparationStatus.status,'degraded');runtime.stop();await runtime.drain();
});
test('uncertain community signing cannot expire its custody reservation and acquire another signer',async()=>{
 const f=deferredBoundarySigningFixture(),intent={cluster:'devnet',mint:f.mint,programId:f.programId,approvedHash:f.approvedHash,authority:String(f.authority.publicKey),action:'open'},key=`community:${f.mint}:open`;
 const first=executeCommunityJournal({...f,intent,key});await f.started;f.advance();
 const second=executeCommunityJournal({...f,intent,key});await new Promise(r=>setImmediate(r));const signed=f.effects.sign;
 f.release();await Promise.allSettled([first,second]);assert.equal(signed,1,'Unknown signing cannot expire or lose its payer commitment.');
 assert(f.state.communityExecutions[key].signedTransaction,'A late complete original must survive its expired preparation lease.');
});
test('late community full original archives before newly required generation admission refuses transport',async t=>{
 const f=deferredBoundarySigningFixture(),intent={cluster:'devnet',mint:f.mint,programId:f.programId,approvedHash:f.approvedHash,authority:String(f.authority.publicKey),action:'open'},key=`community:${f.mint}:open`;
 const pending=executeCommunityJournal({...f,intent,key});await f.started;selectUnavailableGeneration(t);f.advance();f.release();
 await assert.rejects(pending,/generation|policy|admission/i);assert(f.state.communityExecutions[key].signedTransaction);assert.equal(f.effects.sign,1);assert.equal(f.effects.send,0);
});
test('historical community proof-only reconciliation retains full originals without source authority',async()=>{
 const f=generationBoundaryFixture(),intent={cluster:'devnet',mint:f.mint,programId:f.programId,approvedHash:f.approvedHash,authority:String(f.authority.publicKey),action:'open'},key=`community:${f.mint}:open`,wire='synthetic-retained-original';
 f.state.communityExecutions={[key]:{key,intent,intentHash:generationBoundaryHash(intent),signature:'synthetic-signature',signedTransaction:wire,status:'verification-pending'}};
 const result=await executeCommunityJournal({...f,key,intent,reconcileOnly:true,prove:async()=>({signature:'synthetic-signature',finalized:true,balanceDeltaVerified:true,slot:100})});
 assert.equal(result.status,'finalized');assert.equal(f.state.communityExecutions[key].signedTransaction,wire);assert.equal(f.effects.sign+f.effects.send+f.effects.prepare,0);
});
test('community expiry permanently preserves the cryptographic original evidence and lifetime across reopen without replacement or send',async()=>{
 const f=archivalExpiryBoundaryFixture(),intent={cluster:'devnet',mint:f.mint,programId:f.programId,approvedHash:f.approvedHash,authority:String(f.authority.publicKey),action:'open'},key=`community:${f.mint}:open`;
 await executeCommunityJournal({...f,intent,key});const original=structuredClone(f.state.communityExecutions[key]),wireHash=nativeCryptoBoundaryOriginal(original);assert.equal(f.effects.sign,1);assert.equal(f.effects.send,1);
 f.expire();f.connection.getTransaction=async()=>({meta:{err:null}});assert.equal((await executeCommunityJournal({...f,intent,key})).status,'verification-pending');assert.deepEqual(f.state.communityExecutions[key],original,'Unresolved native evidence must retain the full original and held quote.');
 f.connection.getTransaction=async()=>null;const expired=await executeCommunityJournal({...f,intent,key});assert.equal(expired.status,'expired-unlanded');let row=f.state.communityExecutions[key];
 assert.deepEqual(row.retiredOriginal,original);assert.equal(nativeCryptoBoundaryOriginal(row.retiredOriginal),wireHash);assert.equal(row.retiredOriginalHash,generationBoundaryHash(original));assert.equal(row.signingStartedAt,original.signingStartedAt);
 assert.equal(row.signature,undefined);assert.equal(row.debitReservation,undefined);assert.deepEqual(row.expiredAttempts.at(-1).original,original);assert.equal(row.expiredAttempts.at(-1).originalHash,row.retiredOriginalHash);
 const persisted=JSON.parse(JSON.stringify(f.state)),store={read:async()=>structuredClone(persisted),update:async work=>work(persisted)},before=structuredClone(persisted);
 f.connection.isBlockhashValid=async()=>({context:{slot:2000},value:true});
 for(let n=0;n<3;n++){const result=await executeCommunityJournal({...f,store,intent,key,prepare:()=>assert.fail('Retired original cannot prepare again.')});assert.equal(result.status,'expired-unlanded');assert.equal(result.signature,original.signature);assert.equal(result.replacementAllowed,false);assert.equal(result.originalRetained,true);}
 assert.deepEqual(persisted,before);assert.equal(f.effects.sign,1);assert.equal(f.effects.send,1);assert.equal(nativeCryptoBoundaryOriginal(persisted.communityExecutions[key].retiredOriginal),wireHash);
});
test('direct snapshot-owner approval and expired-drop close cannot turn retained records into source authority',async()=>{
 for(const action of ['approve','close']){
  const f=generationBoundaryFixture(),expiresAt=Math.floor(Date.now()/1000)-1,record={mint:f.mint,programId:f.programId,authority:String(f.authority.publicKey),creator:String(f.keys.wallet.publicKey),eligibilityMint:String(f.keys.eligible.publicKey),snapshotBasis:'pump-migration',automaticDeliveryVersion:2,manifest:{expiresAt}};
  const approval=communityAddresses({programId:f.programId,authority:f.authority.publicKey,mint:f.mint}).approval;
  const args={...f,record,expiresAt,approval,appOwner:f.authority,ledger:f.store,service:{approvalInstruction:f.prepare},programEvidence:f.prepare};
  await assert.rejects((action==='approve'?journalSnapshotApproval:journalCommunityClose)(args),/generation|admission/i);assert.equal(f.effects.writes,0);assert.equal(f.effects.prepare,0);assert.equal(f.effects.sign,0);assert.equal(f.effects.send,0);
 }
});
test('community preparation and unsigned mutation instructions require managed launch admission, not eligibility asset labels',async()=>{
 for(const method of ['prepare','openingInstruction','approvalInstruction','claimInstruction']){
  const f=generationBoundaryFixture(),service=createCommunityClaimService({...f,programId:f.programId,authority:String(f.authority.publicKey),eligibilityMint:String(f.keys.eligible.publicKey),expectedCommunityProgramDataSha256:f.approvedHash,programEvidence:f.prepare});
  const input={mint:f.mint,creator:String(f.keys.wallet.publicKey),wallet:String(f.keys.wallet.publicKey),appOwner:String(f.authority.publicKey),reservedTokens:1,fundingSignature:'1'.repeat(88),migrationSignature:'2'.repeat(88)};
  await assert.rejects(service[method](method==='openingInstruction'?f.mint:input),/generation|admission/i);assert.equal(f.effects.prepare,0);assert.equal(f.effects.writes,0);
 }
});
test('direct community open and delivery cannot bypass source filtering with a forged generation',async()=>{
 for(const method of ['open','pay']){
  const f=generationBoundaryFixture(),record={mint:f.mint,programId:f.programId,authority:String(f.authority.publicKey),snapshotBasis:'pump-migration',manifest:{expiresAt:Math.floor(Date.now()/1000)+1000}};
  const delivery=createCommunityAutoDelivery({...f,service:{recipientProof:f.prepare},execute:f.prepare});
  await assert.rejects(delivery[method](record,{recipient:String(f.keys.wallet.publicKey)}),/generation|admission/i);assert.equal(f.effects.prepare,0);
 }
});
