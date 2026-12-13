import test from'node:test';import assert from'node:assert/strict';import{createHash}from'node:crypto';import pg from'pg';
import{migrate,createLedgerRepository}from'../../server/postgres/ledger.mjs';
import{qaXConfiguration,at}from'../helpers/qa-x-configuration.mjs';
import{qaSourceDigest,qaSourceFenceConfiguration}from'../../server/devnet-qa-source-fence.mjs';
import{createQaSourceFencePostgres}from'../../server/devnet-qa-source-postgres.mjs';
import{createQaSourceActorFacade}from'../../server/devnet-qa-source-actors-v4.mjs';
import{requireQaActorReservation,readQaActorSnapshot}from'../../server/devnet-qa-source-actor-state-v4.mjs';
import{prepareQaCaseReservation,readQaCaseSnapshot,qaSourceFinancialProjectionV4}from'../../server/devnet-qa-source-contract-v4.mjs';
import{mkdtemp,rm}from'node:fs/promises';import{join}from'node:path';import{tmpdir}from'node:os';
import{createAutomaticRewardStore,drainAutomaticRewardTransactions}from'../../server/automatic-reward-store.mjs';
import{createQaRewardFileGuard}from'../../server/devnet-qa-reward-file-guard-v4.mjs';
import{verifyXPrefundingReceipt}from'../../server/x-wallet-prefund-proof.mjs';import{loadFinalizedV3RewardFunding}from'../../server/v3-reward-funding-proof.mjs';import{expiryObjectHash}from'../../server/reward-expiry-attempt.mjs';import{allocationAuditHash}from'../../server/allocation-audit-hash.mjs';
import{qaXNativeFixture}from'../helpers/qa-x-native-fixture.mjs';import*as api from'../../server/devnet-qa-x-quiescence.mjs';
import{createRewardScheduler}from'../../server/reward-scheduler.mjs';import{xBatchId,xClaimPayoutExpectation}from'../../server/v3-x-claim-batch.mjs';
import{createAutomaticRewardChain}from'../../server/automatic-reward-chain.mjs';import{xClaimSourceHash}from'../../server/x-wallet-claim-source.mjs';import{qaXFundedFixture}from'../helpers/qa-x-funded-fixture.mjs';
import{createXWalletPhaseTransport}from'../../server/x-wallet-reward-transport.mjs';
import{assertXPrefundingContext,inspectXPrefundingStage,requireXPrefundingOriginal,xPrefundingStageTransaction}from'../../server/x-wallet-prefund-proof.mjs';
import{finalizedRewardProgramContext}from'../../server/reward-expiry-attempt.mjs';import{verifyMintPolicyV3Account}from'../../mint-router-v3.js';
assert.equal(process.platform,'linux');assert.equal(process.env.QA_SOURCE_TEST_DB_GO,'disposable-network-none-unix');
const url='postgresql://postgres@localhost/funded_qa_x_test?host=%2Ftmp%2Fpgsocket',control=new pg.Pool({connectionString:url,max:2}),ledger=createLedgerRepository({pool:control,ensureReady:async()=>{}});
test.before(()=>migrate(control));test.after(()=>control.end());
async function setup(t,{count=1}={}){t.mock.method(globalThis,'fetch',async()=>assert.fail('No external network'));const native=qaXNativeFixture({count}),f=qaXConfiguration(native);Object.assign(f.env,{FUNDED_V3_FEE_ROUTER_PROGRAM_ID:native.context.programId,FUNDED_V3_PROGRAM_DATA_SHA256:native.context.programDataSha256,FUNDED_DEVNET_QA_SOURCE_AUTHORITY:native.context.authority,FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_SHA256:qaSourceDigest(f.manifest),DATABASE_URL:url,FUNDED_DEVNET_QA_SOURCE_FENCE_DATABASE_SHA256:qaSourceDigest(url)});f.configuration=qaSourceFenceConfiguration({env:f.env,manifest:f.manifest});await control.query('TRUNCATE state_entities');await ledger.update(s=>Object.assign(s,native.state));const store=createQaSourceFencePostgres({env:f.env,manifest:f.manifest}),facade=createQaSourceActorFacade({store,configuration:f.configuration,now:()=>at});t.after(()=>store.close());return{...f,...native,store,facade};}
async function archived(f,phase,options){const nativeIntent=api.createQaXActorIntent({context:f.context,phase}),actor=await f.facade.reserveActor({nativeIntent}),prepared=f.prepare(phase,options),signIntent=api.createQaXActorIntent({context:f.context,phase,...prepared}),observed=await f.facade.observeActor(actor),guard=await f.facade.beforeSign(actor,{nativeIntent:signIntent,observed});guard();const attempt=prepared.sign();await ledger.update(s=>{s.v3CreatorRewardFunding[f.source].xWalletPreFunding.attempts[phase]=attempt;if(phase==='funding')Object.assign(s.v3CreatorRewardFunding[f.source],{status:'verification-pending',signature:attempt.signature,signedTransaction:attempt.transactionBase64});});await f.facade.bindArchived(actor,{signature:attempt.signature,messageHash:attempt.messageHash,wireHash:createHash('sha256').update(Buffer.from(attempt.transactionBase64,'base64')).digest('hex')});return{actor,attempt};}
test('actual PG actor is completed only by the same three maintained native prefund originals, not status labels',async t=>{
 assert.equal(typeof api.proveQaXOriginal,'function');const f=await setup(t);
 for(const phase of['automation','vault','funding']){const{actor,attempt}=await archived(f,phase),token=await api.proveQaXOriginal({actor,context:f.context,phase,attempt,connection:f.connection,now:()=>at}),proof=api.requireQaXOriginalProof(token,{actor});assert.equal(proof.signature,attempt.signature);assert.equal(proof.finalized,true);assert.equal(proof.failed,false);await f.facade.completeOriginal(actor,token);assert.equal(requireQaActorReservation(actor,{state:await readQaActorSnapshot(actor)}).status,'finalized');}
});
test('native original proof owns context and optional attempt snapshots across benign caller disposal',async t=>{
 const f=await setup(t),{actor,attempt}=await archived(f,'automation'),context=structuredClone(f.context),provided=structuredClone(attempt);
 const proofPromise=api.proveQaXOriginal({actor,context,phase:'automation',attempt:provided,connection:f.connection,now:()=>at});
 context.programId='caller-disposed-context';provided.signature='caller-disposed-copy';
 const token=await proofPromise,proof=api.requireQaXOriginalProof(token,{actor});assert.equal(proof.signature,attempt.signature);await f.facade.completeOriginal(actor,token);
 assert.equal((await ledger.read()).v3CreatorRewardFunding[f.source].xWalletPreFunding.attempts.automation.signature,attempt.signature);
});

test('unknown failed changed-source and copied actor originals cannot clear PG holds or admit another case',async t=>{
 assert.equal(typeof api.proveQaXOriginal,'function');for(const mode of['unknown','failed','changed-source','wrong-genesis']){const f=await setup(t),{actor,attempt}=await archived(f,'automation',{failed:mode==='failed'});if(mode==='unknown')f.setLost(true);if(mode==='wrong-genesis')f.connection.getGenesisHash=async()=> '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';if(mode==='changed-source')await ledger.update(s=>{s.v3Settlements[f.source].allocationPlan.creatorDirected.xUserId='another-owner';});await assert.rejects(api.proveQaXOriginal({actor,context:f.context,phase:'automation',attempt,connection:f.connection,now:()=>at}));await assert.rejects(prepareQaCaseReservation({...f,now:()=>at}));assert.equal(requireQaActorReservation(actor,{state:await readQaActorSnapshot(actor)}).status,'signed');await assert.rejects(api.proveQaXOriginal({actor:{...actor},context:f.context,phase:'automation',attempt,connection:{getGenesisHash:()=>assert.fail('Invalid brand cannot use RPC')},now:()=>at}));}
});
async function caseFixture(t,{paidLabel=false,prefundFinal=false,legacyPlan=false,missingCollection=false}={}){
 t.mock.method(globalThis,'fetch',async()=>assert.fail('No external network'));const native=qaXNativeFixture(),dir=await mkdtemp(join(tmpdir(),'qa-x-case-')),file=join(dir,'rewards.json'),rewardStore=createAutomaticRewardStore(file);t.after(()=>rm(dir,{recursive:true,force:true}));await rewardStore.transaction(s=>{if(legacyPlan)s.schedules['direct:x:legacy']={id:'direct:x:legacy',sourceId:'legacy',kind:'x',mint:native.context.intent.mint,status:'paid',payments:{[native.context.wallet]:{status:'paid',signature:'recorded-legacy-signature',finalized:true,balanceDeltaVerified:true}}};});
 if(prefundFinal){const row=native.state.v3CreatorRewardFunding[native.source],fees=[];for(const phase of['automation','vault','funding']){const attempt=native.prepare(phase).sign(),proof=await verifyXPrefundingReceipt({connection:native.connection,context:native.context,attempt,loadFunding:loadFinalizedV3RewardFunding});Object.assign(attempt,{state:'verified',proof,proofHash:expiryObjectHash(proof)});row.xWalletPreFunding.attempts[phase]=attempt;fees.push({phase,signature:proof.signature,feePayer:proof.feePayer,feeLamports:String(proof.feeLamports),authorityAccountRentLamports:String(proof.authorityAccountRentLamports)});}Object.assign(row,{status:'finalized',signature:row.xWalletPreFunding.attempts.funding.signature,signedTransaction:row.xWalletPreFunding.attempts.funding.transactionBase64,balanceDeltaVerified:true,xWalletFeeProofs:fees,xWalletFeeProofsHash:allocationAuditHash(fees)});}
 if(missingCollection)delete native.state.collections[native.source];
 const f=qaXConfiguration(native,{filePath:file}),env={...f.env,DATABASE_URL:url,FUNDED_DEVNET_QA_SOURCE_FENCE_DATABASE_SHA256:qaSourceDigest(url)};await control.query('TRUNCATE state_entities');await ledger.update(s=>{Object.assign(s,prefundFinal?native.state:{launches:native.state.launches,collections:{},alerts:{},communityExecutions:{}});if(paidLabel)s.v3XClaims={[native.source]:{mint:f.descriptor.mint,status:'paid',wallet:native.context.wallet,payment:{status:'paid',signature:'s'.repeat(88),finalized:true,balanceDeltaVerified:true}}};});
 const store=createQaSourceFencePostgres({env,manifest:f.manifest}),facade=createQaSourceActorFacade({store,configuration:f.configuration,now:()=>at}),guard=createQaRewardFileGuard({rewardStore,sourceStore:store,configuration:f.configuration,facade});t.after(()=>store.close());const reservation=await prepareQaCaseReservation({store,configuration:f.configuration,now:()=>at});return{...f,...native,store,rewardStore,guard,reservation};
}
test('X quiescence brand requires actual committed PG reservation and actual locked FILE observation, never empty JSON labels',async t=>{
 assert.equal(typeof api.proveQaXQuiescence,'function');const f=await caseFixture(t),result=await f.guard.withQaRewardFileBarrier({reservation:f.reservation,connection:f.connection,work:async fileObservation=>api.proveQaXQuiescence({reservation:f.reservation,state:await readQaCaseSnapshot(f.reservation),connection:f.connection,fileObservation,now:()=>at})}),state=await readQaCaseSnapshot(f.reservation),proof=api.requireQaXQuiescenceProof(result.proofs,{reservation:f.reservation,stateHash:qaSourceDigest((await import('../../server/devnet-qa-source-contract-v4.mjs')).qaSourceFinancialProjectionV4(state,f.descriptor.mint))});assert.equal(proof.mint,f.descriptor.mint);assert.equal(proof.claims,0);assert.throws(()=>api.requireQaXQuiescenceProof({...result.proofs},{reservation:f.reservation,stateHash:proof.snapshotHash}));
 await assert.rejects(api.proveQaXQuiescence({reservation:{},state,connection:{getGenesisHash:()=>assert.fail('Fake reservation cannot use RPC')},fileObservation:{},now:()=>at}));
});
test('actual paid/payment.signature PG schema without native FILE original cannot clear an X quiescence reservation',async t=>{
 assert.equal(typeof api.proveQaXQuiescence,'function');const f=await caseFixture(t,{paidLabel:true});await assert.rejects(f.guard.withQaRewardFileBarrier({reservation:f.reservation,connection:f.connection,work:async fileObservation=>api.proveQaXQuiescence({reservation:f.reservation,state:await readQaCaseSnapshot(f.reservation),connection:f.connection,fileObservation,now:()=>at})}));assert.equal((await readQaCaseSnapshot(f.reservation)).v3XClaims[f.source].status,'paid');
});
test('recorded paid authority-funded legacy X remains explicitly unsupported without its actual maintained native original provenance',async t=>{
 const f=await caseFixture(t,{legacyPlan:true});await assert.rejects(f.guard.withQaRewardFileBarrier({reservation:f.reservation,connection:f.connection,work:async fileObservation=>api.proveQaXQuiescence({reservation:f.reservation,state:await readQaCaseSnapshot(f.reservation),connection:f.connection,fileObservation,now:()=>at})}),/Legacy authority-paid X requires its complete retained maintained payout provenance/);
 assert.equal((await f.rewardStore.read()).schedules['direct:x:legacy'].status,'paid');
});

test('confirmed prefund quiescence re-verifies every actual native original and JSONB member source instead of finalized labels',async t=>{
 const f=await caseFixture(t,{prefundFinal:true}),result=await f.guard.withQaRewardFileBarrier({reservation:f.reservation,connection:f.connection,work:async fileObservation=>api.proveQaXQuiescence({reservation:f.reservation,state:await readQaCaseSnapshot(f.reservation),connection:f.connection,fileObservation,now:()=>at})}),d=(await import('../../server/devnet-qa-source-contract-v4.mjs')).requireQaCaseReservation(f.reservation),proof=api.requireQaXQuiescenceProof(result.proofs,{reservation:f.reservation,stateHash:d.financialStateHash});assert.equal(proof.claims,0);assert.equal(proof.fundingGroups,1);assert.equal(proof.originals,3);
});
test('quiescence uses a detached valid caller snapshot and exact owned PG dependencies after benign caller disposal',async t=>{
 const f=await caseFixture(t,{prefundFinal:true}),before=allocationAuditHash(qaSourceFinancialProjectionV4(await ledger.read(),f.context.intent.mint));
 const result=await f.guard.withQaRewardFileBarrier({reservation:f.reservation,connection:f.connection,work:async fileObservation=>{
  const callerState=await readQaCaseSnapshot(f.reservation),promise=api.proveQaXQuiescence({reservation:f.reservation,state:callerState,connection:f.connection,fileObservation,now:()=>at});
  callerState.launches={};callerState.collections={};callerState.v3Settlements={};callerState.v3CreatorRewardFunding={};return promise;
 }}),descriptor=(await import('../../server/devnet-qa-source-contract-v4.mjs')).requireQaCaseReservation(f.reservation),proof=api.requireQaXQuiescenceProof(result.proofs,{reservation:f.reservation,stateHash:descriptor.financialStateHash});
 assert.equal(proof.originals,3);assert.equal(allocationAuditHash(qaSourceFinancialProjectionV4(await ledger.read(),f.context.intent.mint)),before);
});

test('native quiescence refuses a missing actual collection dependency despite complete retained native receipts',async t=>{
 const f=await caseFixture(t,{prefundFinal:true,missingCollection:true});
 await assert.rejects(f.guard.withQaRewardFileBarrier({reservation:f.reservation,connection:f.connection,work:async fileObservation=>api.proveQaXQuiescence({reservation:f.reservation,state:await readQaCaseSnapshot(f.reservation),connection:f.connection,fileObservation,now:()=>at})}),/immutable collection\/allocation/);
 assert.equal((await ledger.read()).collections[f.source],undefined);
});

test('selected X transport uses actual PG per-wire permits and native receipt proofs with no new signature or send on restart',async t=>{
 const f=await setup(t);let signs=0,sends=0,quotes=0;const row=state=>state.v3CreatorRewardFunding[f.source],authority={publicKey:f.signer.publicKey,remoteSign:async message=>{signs++;return f.signer.remoteSign(message);}},connection={...f.connection,
  getSlot:async()=>600,getLatestBlockhash:async()=>{quotes++;return{blockhash:f.context.programId,lastValidBlockHeight:1000};},
  getBlockHeight:async()=>900,isBlockhashValid:async()=>({context:{slot:600},value:true}),getFeeForMessage:async()=>({context:{slot:600},value:10000}),getBalance:async address=>f.balance(address),getMinimumBalanceForRentExemption:async size=>size===0?1:1000,simulateTransaction:async()=>({context:{slot:600},value:{err:null}}),
  sendRawTransaction:async bytes=>{const tx=Buffer.from(bytes),state=await ledger.read(),phase=inspectXPrefundingStage((await import('@solana/web3.js')).Transaction.from(tx),{context:f.context}).phase,saved=row(state).xWalletPreFunding.attempts[phase];assert.equal(saved.transactionBase64,tx.toString('base64'));assert.equal(saved.transportIntent,true);sends++;return f.land(tx,saved);}};
 const storage={assertContext:async()=>assert.deepEqual(row(await ledger.read()).xWalletPreFunding.context,f.context),readStage:async phase=>row(await ledger.read()).xWalletPreFunding.attempts[phase],changeStage:(phase,mutate)=>ledger.update(state=>{const saved=row(state).xWalletPreFunding,out=mutate(saved.attempts,saved.attempts[phase]),active=saved.attempts[phase];if(phase==='funding'&&active?.transactionBase64)Object.assign(row(state),{status:'verification-pending',signature:active.signature,signedTransaction:active.transactionBase64});return structuredClone(out);})};
 const make=approve=>createXWalletPhaseTransport({connection,storage,context:f.context,authority,qaFacade:f.facade,now:()=>at,assertCurrent:async()=>{assert.equal((await ledger.read()).launches[f.context.intent.mint].xUserId,'123');await finalizedRewardProgramContext({connection,cluster:'devnet',programId:f.context.programId,expectedProgramDataSha256:f.context.programDataSha256,transactionSlot:600});const policy=await verifyMintPolicyV3Account({connection,programId:f.context.programId,mint:f.context.intent.mint,creator:f.context.intent.creator,initialAuthority:f.context.intent.initialAuthority,split:f.context.intent.split});assert(policy.verified&&policy.protectedPolicy);},requestApproval:async request=>approve?f.approve(request):undefined,
  policy:{phases:['automation','vault','funding'],validateContext:()=>assertXPrefundingContext(f.context),inspectStage:tx=>inspectXPrefundingStage(tx,{context:f.context}),requireOriginal:attempt=>requireXPrefundingOriginal(attempt,{context:f.context}),verifyReceipt:attempt=>verifyXPrefundingReceipt({connection,context:f.context,attempt,loadFunding:loadFinalizedV3RewardFunding}),approvalDetails:{mint:f.context.intent.mint,amountLamports:f.context.intent.amountLamports,plannedRewardLamports:f.context.intent.amountLamports}}});
 for(const phase of['automation','vault','funding']){const tx=xPrefundingStageTransaction({context:f.context,phase});await assert.rejects(make(false).send(tx),e=>e.code==='X_WALLET_APPROVAL_REQUIRED');const signature=await make(true).send(tx);assert.equal(typeof signature,'string');}
 assert.equal(signs,3);assert.equal(sends,3);assert.equal(quotes,3);assert.equal(f.balance(f.context.wallet),4000000000-30000);const snapshot=allocationAuditHash(await ledger.read());await make(false).reconcileAll();assert.equal(signs,3);assert.equal(sends,3);assert.equal(quotes,3);assert.equal(allocationAuditHash(await ledger.read()),snapshot);
});
async function fundedFileFixture(t){
 const f=await setup(t),state=await ledger.read(),funding=state.v3CreatorRewardFunding[f.source],fees=[];
 for(const phase of['automation','vault','funding']){const a=f.prepare(phase).sign(),p=await verifyXPrefundingReceipt({connection:f.connection,context:f.context,attempt:a,loadFunding:loadFinalizedV3RewardFunding});Object.assign(a,{state:'verified',proof:p,proofHash:expiryObjectHash(p)});funding.xWalletPreFunding.attempts[phase]=a;fees.push({phase,signature:p.signature,feePayer:p.feePayer,feeLamports:String(p.feeLamports),authorityAccountRentLamports:String(p.authorityAccountRentLamports)});}
 Object.assign(funding,{status:'finalized',signature:funding.xWalletPreFunding.attempts.funding.signature,signedTransaction:funding.xWalletPreFunding.attempts.funding.transactionBase64,balanceDeltaVerified:true,xWalletFeeProofs:fees,xWalletFeeProofsHash:allocationAuditHash(fees)});
 state.v3XClaims={[f.source]:{cluster:'devnet',mint:f.context.intent.mint,collectionSignature:f.source,sourceCollectionSignature:f.source,wallet:f.context.wallet,xUserId:'123',amountLamports:'200000',fundingSignature:funding.signature,status:'ready'}};await ledger.update(s=>Object.assign(s,state));const sourceHash=xClaimSourceHash(await ledger.read(),{mint:f.context.intent.mint,userId:'123',wallet:f.context.wallet,sources:[f.source]}),native=qaXFundedFixture({native:f,sourceHash,fundingSignature:funding.signature,fundingFeeProofs:fees});
 const dir=await mkdtemp(join(tmpdir(),'qa-x-funded-')),file=join(dir,'rewards.json'),rewardStore=createAutomaticRewardStore(file);t.after(()=>rm(dir,{recursive:true,force:true}));await rewardStore.transaction(s=>{s.schedules[native.plan.id]=structuredClone(native.plan);});const cfg=qaXConfiguration(f,{filePath:file}),env={...cfg.env,DATABASE_URL:url,FUNDED_DEVNET_QA_SOURCE_FENCE_DATABASE_SHA256:qaSourceDigest(url)},sourceStore=createQaSourceFencePostgres({env,manifest:cfg.manifest}),facade=createQaSourceActorFacade({store:sourceStore,configuration:cfg.configuration,now:()=>at});t.after(()=>sourceStore.close());createQaRewardFileGuard({rewardStore,sourceStore,configuration:cfg.configuration,facade});
 const make=(signer,checkAuthorization=async()=>{})=>createAutomaticRewardChain({connection:native.connection,programId:native.program,authority:signer,cluster:'devnet',expectedProgramDataSha256:native.context.programDataSha256,xWalletClaim:{plan:native.plan,store:rewardStore,requestApproval:native.approve,assertCurrent:async()=>{assert.equal(xClaimSourceHash(await ledger.read(),{mint:native.plan.mint,userId:'123',wallet:native.context.wallet,sources:[f.source]}),sourceHash);await checkAuthorization();},qaFacade:facade,now:()=>at}});
 return{f,native,cfg,sourceStore,rewardStore,facade,make};
}
test('selected funded X cycle and payout actors remain held until actual outer FILE metadata is durable and restart performs zero fresh work',async t=>{
 const {f,native,cfg,sourceStore,rewardStore,facade,make}=await fundedFileFixture(t);
 const previous=process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED;process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED='true';try{
  const result=await make(native.signer).executeWalletX(native.plan);assert.equal(result.walletNetworkFeesLamports,'60000');assert.equal(result.netClaimLamports,'140000');assert.equal(native.signs,3);assert.equal(native.sends,3);assert.equal(f.balance(f.context.wallet),4000000000+200000-60000);
  const saved=(await rewardStore.read()).schedules[native.plan.id];assert.equal(saved.status,'paid');const actors=Object.values((await sourceStore.read()).communityExecutions.__devnet_qa_source_fences_v1.actors);assert.equal(actors.length,3);assert(actors.every(a=>a.status==='finalized'));const before=allocationAuditHash(await rewardStore.read());await make({publicKey:native.authority.publicKey,remoteSign:async()=>assert.fail('No fresh signature')}).executeWalletX(native.plan);assert.equal(native.sends,3);assert.equal(native.signs,3);assert.equal(allocationAuditHash(await rewardStore.read()),before);
  await ledger.update(s=>{s.v3XClaims[f.source].status='paid';s.v3XClaims[f.source].payment=saved.payments[f.context.wallet];});
  const reservation=await prepareQaCaseReservation({store:sourceStore,configuration:cfg.configuration,now:()=>at}),guard=createQaRewardFileGuard({rewardStore,sourceStore,configuration:cfg.configuration,facade});
  const prove=connection=>guard.withQaRewardFileBarrier({reservation,connection,work:async fileObservation=>api.proveQaXQuiescence({reservation,state:await readQaCaseSnapshot(reservation),connection,fileObservation,now:()=>at})});
  const joined=await prove(native.connection),descriptor=(await import('../../server/devnet-qa-source-contract-v4.mjs')).requireQaCaseReservation(reservation),cohort=api.requireQaXQuiescenceProof(joined.proofs,{reservation,stateHash:descriptor.financialStateHash});
  assert.equal(cohort.claims,1);assert.equal(cohort.originals,6);assert.equal(cohort.walletPaidPlans,1);
  const originalRead=native.connection.getTransaction;await assert.rejects(prove({...native.connection,getTransaction:async signature=>signature===saved.xWalletAttempts.payout.signature?null:originalRead(signature)}));
  assert.equal(native.sends,3);assert.equal(native.signs,3);assert.equal(allocationAuditHash(await rewardStore.read()),before);
 }finally{if(previous===undefined)delete process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED;else process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED=previous;}
});

// Positive qualification of the existing modern batch branch. Actual supported
// schedule producer and native receipt verifiers are used, not an HTTP approval
// stub or a fabricated paid result. No new production behavior is introduced.
test('modern two-member paid batch uses the maintained schedule producer and one six-original native cohort with deduplicated wallet fees',async t=>{
 const f=await setup(t,{count:2}),state=await ledger.read(),members=f.context.intent.sources,fees=[],envelope={context:f.context,attempts:{}};
 for(const phase of['automation','vault','funding']){const attempt=f.prepare(phase).sign(),proof=await verifyXPrefundingReceipt({connection:f.connection,context:f.context,attempt,loadFunding:loadFinalizedV3RewardFunding});Object.assign(attempt,{state:'verified',proof,proofHash:expiryObjectHash(proof)});envelope.attempts[phase]=attempt;fees.push({phase,signature:proof.signature,feePayer:proof.feePayer,feeLamports:String(proof.feeLamports),authorityAccountRentLamports:String(proof.authorityAccountRentLamports)});}
 const funding=envelope.attempts.funding,keys=members.map(m=>m.source).sort(),batchId=xBatchId(keys),batchFunding={withdrawalId:f.context.intent.fundingId,totalAmount:f.context.intent.amountLamports,sources:members.map(m=>({source:m.source,amount:m.amount}))};
 state.v3XClaims={};for(const member of members){Object.assign(state.v3CreatorRewardFunding[member.source],{status:'finalized',signature:funding.signature,signedTransaction:funding.transactionBase64,balanceDeltaVerified:true,batch:structuredClone(batchFunding),batchTotalAmount:f.context.intent.amountLamports,xWalletPreFunding:structuredClone(envelope),xWalletFeeProofs:structuredClone(fees),xWalletFeeProofsHash:allocationAuditHash(fees)});state.v3XClaims[member.source]={cluster:'devnet',mint:f.context.intent.mint,collectionSignature:member.source,sourceCollectionSignature:member.source,wallet:f.context.wallet,xUserId:'123',amountLamports:member.amount,fundingSignature:funding.signature,status:'ready',batchId};}
 await ledger.update(s=>Object.assign(s,state));const sourceHash=xClaimSourceHash(await ledger.read(),{mint:f.context.intent.mint,userId:'123',wallet:f.context.wallet,sources:keys}),native=qaXFundedFixture({native:f,sourceHash,fundingSignature:funding.signature,fundingFeeProofs:fees});
 const dir=await mkdtemp(join(tmpdir(),'qa-x-modern-batch-')),file=join(dir,'rewards.json'),rewardStore=createAutomaticRewardStore(file);t.after(()=>rm(dir,{recursive:true,force:true}));
 const input={kind:'x',id:batchId,mint:f.context.intent.mint,recipient:f.context.wallet,asset:'SOL',feePayerMode:'recipient-wallet-v1',xClaim:{wallet:f.context.wallet,userId:'123',sourceHash,fundingFeeProofs:structuredClone(fees)},amount:f.context.intent.amountLamports,fundingSignature:funding.signature,balanceDeltaVerified:true,fundedAt:1000,batch:{sources:keys.map(source=>({source,amount:state.v3XClaims[source].amountLamports,fundingSignature:funding.signature}))}};
 const scheduler=createRewardScheduler({store:rewardStore,cluster:'devnet',captureSnapshots:false}),produced=await scheduler.recordDirectFunded(input);assert.equal(produced.manifest.totalAmount,'400000');assert.equal(produced.manifest.leaves.length,1);assert.equal(produced.batch.sources.length,2);assert.equal(produced.sourceId,batchId);
 for(const source of keys){const expectation=xClaimPayoutExpectation(source,state.v3XClaims[source],produced);assert.equal(expectation.ok,true);assert.equal(expectation.total,'400000');}
 native.plan=produced;native.getPlan=async()=>produced;
 const cfg=qaXConfiguration(f,{filePath:file}),env={...cfg.env,DATABASE_URL:url,FUNDED_DEVNET_QA_SOURCE_FENCE_DATABASE_SHA256:qaSourceDigest(url)},sourceStore=createQaSourceFencePostgres({env,manifest:cfg.manifest}),facade=createQaSourceActorFacade({store:sourceStore,configuration:cfg.configuration,now:()=>at});t.after(()=>sourceStore.close());const guard=createQaRewardFileGuard({rewardStore,sourceStore,configuration:cfg.configuration,facade});
 const make=signer=>createAutomaticRewardChain({connection:native.connection,programId:native.program,authority:signer,cluster:'devnet',expectedProgramDataSha256:native.context.programDataSha256,xWalletClaim:{plan:produced,store:rewardStore,requestApproval:native.approve,assertCurrent:async()=>assert.equal(xClaimSourceHash(await ledger.read(),{mint:produced.mint,userId:'123',wallet:f.context.wallet,sources:keys}),sourceHash),qaFacade:facade,now:()=>at}});
 const previous=process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED;process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED='true';try{
  const payment=await make(native.signer).executeWalletX(produced);assert.equal(payment.grossRewardLamports,'400000');assert.equal(payment.walletNetworkFeesLamports,'60000');assert.equal(payment.netClaimLamports,'340000');assert.equal(native.signs,3);assert.equal(native.sends,3);assert.equal(f.balance(f.context.wallet),4000340000);
  const saved=(await rewardStore.read()).schedules[produced.id];assert.equal(saved.status,'paid');await ledger.update(s=>{for(const source of keys){s.v3XClaims[source].status='paid';s.v3XClaims[source].payment=structuredClone(saved.payments[f.context.wallet]);}});
  const actors=Object.values((await sourceStore.read()).communityExecutions.__devnet_qa_source_fences_v1.actors);assert.equal(actors.length,3);assert(actors.every(actor=>actor.status==='finalized'));
  const before=allocationAuditHash(await rewardStore.read());await make({publicKey:native.authority.publicKey,remoteSign:async()=>assert.fail('No restart signature')}).executeWalletX(produced);assert.equal(native.sends,3);assert.equal(native.signs,3);assert.equal(allocationAuditHash(await rewardStore.read()),before);
  const reservation=await prepareQaCaseReservation({store:sourceStore,configuration:cfg.configuration,now:()=>at}),result=await guard.withQaRewardFileBarrier({reservation,connection:native.connection,work:async fileObservation=>api.proveQaXQuiescence({reservation,state:await readQaCaseSnapshot(reservation),connection:native.connection,fileObservation,now:()=>at})}),descriptor=(await import('../../server/devnet-qa-source-contract-v4.mjs')).requireQaCaseReservation(reservation),proof=api.requireQaXQuiescenceProof(result.proofs,{reservation,stateHash:descriptor.financialStateHash});
  assert.equal(proof.claims,2);assert.equal(proof.walletPaidPlans,1);assert.equal(proof.fundingGroups,1);assert.equal(proof.originals,6);assert.equal(new Set(Object.values(saved.xWalletAttempts).map(attempt=>attempt.signature)).size,3);assert.equal(native.sends,3);assert.equal(native.signs,3);
 }finally{if(previous===undefined)delete process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED;else process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED=previous;}
});

// Last: FILE drain permanently seals this process's repository admission.
test('selected X pre-sign refusal releases only its unused FILE slot while retaining its durable PG permit',async t=>{
 const {native,sourceStore,rewardStore,make}=await fundedFileFixture(t);
 const {promise:atArchiveBoundary,resolve:reachedArchiveBoundary}=Promise.withResolvers();
 const {promise:authorization,reject:refuseAuthorization}=Promise.withResolvers();
 void authorization.catch(()=>{});
 const previous=process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED;
 process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED='true';
 let timeout;
 try{
  const work=make(native.signer,async()=>{
   const meta=(await sourceStore.read()).communityExecutions?.__devnet_qa_source_fences_v1;
   if(!Object.values(meta?.filePermits||{}).some(permit=>permit.archiveBinding&&permit.status==='pending'))return;
   reachedArchiveBoundary();
   await authorization;
  }).executeWalletX(native.plan);
  await Promise.race([atArchiveBoundary,work.then(()=>assert.fail('No signer may finish before the archive boundary'))]);
  let drained=false;
  const drain=drainAutomaticRewardTransactions().then(()=>{drained=true;});
  await new Promise(setImmediate);
  assert.equal(drained,false);
  refuseAuthorization(Error('Fixture native pre-sign authorization revoked'));
  await assert.rejects(work,/Fixture native pre-sign authorization revoked/);
  await Promise.race([drain,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Unused FILE slot still holds drain')),1000);})]);
  const meta=(await sourceStore.read()).communityExecutions.__devnet_qa_source_fences_v1;
  const permits=Object.values(meta.filePermits).filter(permit=>permit.archiveBinding);
  assert.equal(permits.length,1);
  assert.equal(permits[0].status,'pending');
  const saved=(await rewardStore.read()).schedules[native.plan.id];
  const [attempt]=Object.values(saved.xWalletAttempts);
  assert.equal(attempt.state,'signing');
  assert.equal(attempt.transactionBase64,undefined);
  assert.equal(native.signs+native.sends,0);
 }finally{
  refuseAuthorization(Error('Release fixture authorization'));
  clearTimeout(timeout);
  if(previous===undefined)delete process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED;
  else process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED=previous;
 }
});
