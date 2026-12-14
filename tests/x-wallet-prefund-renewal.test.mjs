import test from 'node:test';import assert from 'node:assert/strict';
import {Transaction} from '@solana/web3.js';
import {allocationAuditHash as hash} from '../server/allocation-audit-hash.mjs';
import {createLedgerRepository} from '../server/postgres/ledger.mjs';
import {createXClaimOuterFeeReader} from '../server/x-wallet-claim-source.mjs';
import {projectXWalletApproval} from '../server/x-wallet-public-response.mjs';
import {xPrefundingContext} from '../server/x-wallet-prefund-proof.mjs';
import {renewalFixture} from './fixtures/x-wallet-renewal.mjs';
import {xPrefundingBankFixture} from './helpers/x-wallet-prefund-bank-fixture.mjs';
import {processLifecycle} from '../server/process-lifecycle.mjs';
const api=await import('../server/x-wallet-prefund-renewal.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
const handler=f=>{assert.equal(typeof api.createXWalletPrefundingRenewal,'function');return api.createXWalletPrefundingRenewal(f.admission);};

test('renewal retains parallel authorization and native reads after draft failure',async()=>{
 const f=renewalFixture(),renew=handler(f),before=hash(await f.store.read());
 const {promise:lateRead,resolve}=Promise.withResolvers();
 const {promise:lateSlot,resolve:resolveSlot}=Promise.withResolvers();
 let checks=0;
 const getSlot=f.connection.getSlot.bind(f.connection);
 f.connection.getSlot=commitment=>commitment==='confirmed'?lateSlot:getSlot(commitment);
 f.connection.getLatestBlockhash=async()=>{throw Error('Synthetic draft failure');};
 try{
  await assert.rejects(processLifecycle.runRoot({group:'claim',name:'fixture-renewal'},()=>renew({
   store:f.store,connection:f.connection,context:f.context,getRecord:f.getRecord,
   assertCurrent:()=>++checks===1?true:lateRead,authorize:()=>true,now:()=>f.clock,
  })),/Synthetic draft failure/);
  assert.equal(checks,2);
  let drained=false;
  const drain=processLifecycle.drain(['claim']).then(()=>{drained=true;});
  await new Promise(setImmediate);
  assert.equal(drained,false);
  resolve(true);
  await new Promise(setImmediate);
  assert.equal(drained,false);
  resolveSlot(400);
  await drain;
  assert.equal(hash(await f.store.read()),before);
 }finally{resolve(true);resolveSlot(400);}
});

test('an outer reader without an atomic renewal guard refuses before current-readiness RPC',async()=>{
 const f=renewalFixture(),renew=handler(f),before=hash(await f.store.read());let currentChecks=0;
 const readOuterUserFees=async()=>({unresolvedOriginal:false,blockingOriginals:[]});
 await assert.rejects(renew({store:f.store,connection:f.connection,context:f.context,getRecord:f.getRecord,
  assertCurrent:async()=>{currentChecks++;await f.connection.getGenesisHash();},authorize:()=>true,readOuterUserFees,now:()=>f.clock}),/guard/i);
 assert.equal(currentChecks,0);assert.equal(f.rpc.length,0);assert.equal(hash(await f.store.read()),before);
 assert.equal(await renew({context:{...f.context,cluster:'mainnet-beta'},store:{read:()=>assert.fail('No unmatched read')},readOuterUserFees}),false);
});

test('the actual outer fee reader accepts only the new owner signature and preserves one-use restart lineage',async()=>{
 const f=renewalFixture(),c=f.context,renew=handler(f),reader=await createXClaimOuterFeeReader({store:f.store,mint:c.intent.mint,userId:'123',wallet:c.wallet,
  sources:c.intent.sources.map(s=>s.source),programId:c.programId,authority:c.authority,approvedHash:c.programDataSha256});
 const draft=await f.run(renew,{},reader);assert.equal(draft.status,202);assert.equal(draft.data.plannedRewardLamports,'812818');assert.equal(draft.data.outerClaimGrossRewardLamports,'812818');assert.equal(draft.data.feeSummaryScope,'captured-outer-claim');assert.equal(f.signs+f.sends,0);
 const exposed=projectXWalletApproval(draft.data,{mint:c.intent.mint,wallet:c.wallet,authority:c.authority});
 assert.equal(exposed.status,'awaiting-wallet-signature');assert.equal(exposed.walletApprovalId,draft.data.walletApprovalId);
 assert.equal(exposed.transaction,draft.data.transaction);assert.equal(exposed.fundingVerified,false);assert.equal(exposed.wholeClaimNetLamports,null);
 const paid=await f.run(renew,f.approve(draft),reader);assert.equal(paid.status,200);assert.equal(f.signs,1);assert.equal(f.sends,1);
 const restarted=await f.run(handler(f),{},reader);assert.equal(restarted.status,200);assert.equal(f.latest,1);assert.equal(f.signs,1);assert.equal(f.sends,1);
 assert.equal(hash(f.getRecord(await f.store.read()).approvalRenewalArchive[0].original),f.admission.priorAttemptHash);
});

test('late authentic foreign full-wire and finalized-failed originals cannot consume renewal',async t=>{
 for(const kind of ['unknown-full-wire','finalized-failed'])await t.test(kind,async t=>{
  const f=renewalFixture(),foreign=xPrefundingBankFixture(t,{sourceStart:51});let response=await foreign.run();
  for(let phase=0;phase<3;phase++){if(kind==='finalized-failed'&&phase===2)foreign.failPhase='funding';response=await foreign.run(foreign.approve(response));}
  assert.equal(response.status,kind==='finalized-failed'?503:200);
  const source=foreign.context.intent.sources[0].source,other=foreign.state(),foreignRow=structuredClone(other.v3CreatorRewardFunding[source]);
  if(kind==='unknown-full-wire')foreignRow.xWalletPreFunding.attempts.funding.state='signed';
  await f.store.update(s=>{s.collections[source]=other.collections[source];s.v3Settlements[source]=other.v3Settlements[source];});
  const c=f.context,reader=await createXClaimOuterFeeReader({store:f.store,mint:c.intent.mint,userId:'123',wallet:c.wallet,
   sources:[...c.intent.sources.map(s=>s.source),source],programId:c.programId,authority:c.authority,approvedHash:c.programDataSha256});
  assert.equal((await reader()).blockingOriginals.length,0);let racedStateHash;
  f.onWithdrawal=async()=>{await f.store.update(s=>{s.v3CreatorRewardFunding[source]=structuredClone(foreignRow);});racedStateHash=hash(await f.store.read());};
  await assert.rejects(handler(f)({store:f.store,connection:f.connection,context:c,getRecord:f.getRecord,assertCurrent:f.assertCurrent,
   authorize:()=>f.session,readOuterUserFees:reader,now:()=>f.clock}),/outer|original/i);
  assert.equal(hash(await f.store.read()),racedStateHash);assert.equal(f.getRecord(await f.store.read()).approvalRenewalArchive,undefined);
  assert.equal((await reader()).blockingOriginals[0].status,kind==='finalized-failed'?'finalized-failed':'unknown');assert.equal(f.signs+f.sends,0);
 });
});
test('one exact expired approval is atomically archived and requires a new owner signature before funding',async()=>{
 const f=renewalFixture(),renew=handler(f),before=JSON.stringify(f.old),result=await f.run(renew);
 assert.equal(result.status,202);assert.equal(result.data.phase,'funding');assert.notEqual(result.data.walletApprovalId,f.old.walletApprovalId);
 assert.equal(result.data.plannedRewardLamports,'812818');assert.equal(result.data.quotedNetworkFeeLamports,'10000');assert.equal(result.data.maximumNetworkFeeLamports,'5010000');
 assert.equal(f.signs,0);assert.equal(f.sends,0);const envelope=f.getRecord(await f.store.read());
 assert.deepEqual(Object.keys(envelope.attempts),['funding']);assert.equal(JSON.stringify(envelope.approvalRenewalArchive[0].original),before);
 assert.equal((await f.run(renew)).data.walletApprovalId,result.data.walletApprovalId);assert.equal(f.latest,1);
 const input=f.approve(result),paid=await f.run(renew,input);assert.equal(paid.status,200);assert.equal(paid.data.amountLamports,'812818');assert.equal(f.ownerApprovals,1);assert.equal(f.signs,1);assert.equal(f.sends,1);
 assert.equal(paid.data.xWalletFeeProofs.length,1);assert.equal(String(paid.data.xWalletFeeProofs[0].feeLamports),'10000');
 assert.equal((await f.run(renew)).status,200);assert.equal(f.signs,1);assert.equal(f.sends,1);
 assert.equal(JSON.stringify(f.getRecord(await f.store.read()).approvalRenewalArchive[0].original),before);
});
test('old approval bytes cannot be replayed under either the old or renewed approval ID',async()=>{
 const f=renewalFixture(),renew=handler(f),fresh=await f.run(renew),before=hash(await f.store.read());
 for(const walletApprovalId of [f.old.walletApprovalId,fresh.data.walletApprovalId]){
  const result=await f.run(renew,{walletApprovalId,walletSignedTransaction:f.old.walletSignedTransaction});assert.notEqual(result.status,200);assert.notEqual(result.status,202);assert.equal(hash(await f.store.read()),before);
 }assert.equal(f.signs,0);assert.equal(f.sends,0);
});
test('unmatched wallet mint context and Mainnet scope cause no renewal-specific reads or writes',async()=>{
 const f=renewalFixture(),renew=handler(f);for(const context of [{...f.context,wallet:f.context.authority},{...f.context,cluster:'mainnet-beta'},
  {...f.context,hash:'d'.repeat(64)},{...f.context,intent:{...f.context.intent,mint:f.context.authority}}]){
  assert.equal(await renew({context,store:{read:()=>assert.fail('No unmatched store read')},connection:{getGenesisHash:()=>assert.fail('No unmatched RPC')}}),false);
 }
});
test('native receipt status blockhash withdrawal timeout and incoherent slots all refuse before mutation',async()=>{
 const changes=[c=>{c.getSignatureStatuses=async()=>({context:{slot:600},value:[{err:null,confirmationStatus:'finalized'}]});},
  c=>{c.getTransaction=async()=>({slot:600});},c=>{c.getTransaction=async()=>undefined;},c=>{c.isBlockhashValid=async()=>({context:{slot:600},value:true});},
  c=>{c.getAccountInfoAndContext=async()=>({context:{slot:600},value:{}});},c=>{c.getSignatureStatuses=async()=>({context:{slot:1000},value:[null]});},
  c=>{c.getTransaction=async()=>{throw Error('timeout');};},c=>{c.getGenesisHash=async()=> 'wrong';}];
 for(const change of changes){const f=renewalFixture(),renew=handler(f),before=hash(await f.store.read());change(f.connection);await assert.rejects(f.renew(renew));assert.equal(hash(await f.store.read()),before);assert.equal(f.latest,0);}
});
test('changed source sibling attempt authority signature and extra phases cannot consume admission',async()=>{
 for(const change of ['source','sibling','token','authority','phase']){
  const f=renewalFixture(),renew=handler(f);await f.store.update(state=>{const rows=Object.values(state.v3CreatorRewardFunding);
   if(change==='source')state.v3Settlements[f.context.intent.sources[0].source].allocationPlan.creatorDirected.xLamports='1';
   if(change==='sibling')rows[1].xWalletPreFunding.attempts.funding.createdAt='changed';
   if(change==='token')for(const r of rows)r.xWalletPreFunding.attempts.funding.signingToken='pending';
   if(change==='phase')for(const r of rows)r.xWalletPreFunding.attempts.vault={state:'awaiting-wallet'};
   if(change==='authority'){const tx=Transaction.from(Buffer.from(f.old.walletSignedTransaction,'base64'));tx.partialSign(f.authority);for(const r of rows)r.xWalletPreFunding.attempts.funding.walletSignedTransaction=tx.serialize().toString('base64');}
  });const before=hash(await f.store.read());await assert.rejects(f.renew(renew));assert.equal(hash(await f.store.read()),before);assert.equal(f.latest,0);
 }
});
test('late source signing auth or deadline changes after native proofs fail the atomic comparison',async()=>{
 for(const change of ['source','signing','auth','deadline']){
  const f=renewalFixture(),renew=handler(f);f.onWithdrawal=async()=>{if(change==='auth')f.session=false;
   else if(change==='deadline')f.clock+=30001;else await f.store.update(s=>{if(change==='source')s.collections[f.context.intent.sources[0].source].changed=true;
    else for(const row of Object.values(s.v3CreatorRewardFunding))row.xWalletPreFunding.attempts.funding.signingToken='late-signing';});};
  await assert.rejects(f.renew(renew));const record=f.getRecord(await f.store.read());assert.equal(record.approvalRenewalArchive,undefined);assert.equal(record.attempts.funding.walletApprovalId,f.old.walletApprovalId);
 }
});

test('late foreign signing in the captured outer claim cannot consume the renewal admission',async()=>{
 const f=renewalFixture(),renew=handler(f),i=f.context.intent,source='4'.repeat(88);
 const allocationPlan={status:'allocated-not-funded',creatorDirected:{xLamports:'1',xUserId:'123'}};
 const extra={source,amount:'1',settlementSignature:'5'.repeat(88),allocationHash:hash(allocationPlan)};
 const foreign=xPrefundingContext({programId:f.context.programId,programDataSha256:f.context.programDataSha256,
  authority:f.context.authority,wallet:f.context.wallet,mint:i.mint,creator:i.creator,split:i.split,recipients:i.recipients,sources:[extra]});
 await f.store.update(state=>{
  state.collections[source]={...state.collections[i.sources[0].source],signature:source};
  state.v3Settlements[source]={mint:i.mint,status:'finalized',settlementSignature:extra.settlementSignature,allocationPlan};
  state.v3CreatorRewardFunding[source]={xWalletPreFunding:{context:foreign,attempts:{}}};
 });
 const readOuterUserFees=await createXClaimOuterFeeReader({store:f.store,mint:i.mint,userId:'123',wallet:f.context.wallet,
  sources:[...i.sources.map(row=>row.source),source],programId:f.context.programId,authority:f.context.authority,approvedHash:f.context.programDataSha256});
 assert.equal((await readOuterUserFees()).blockingOriginals.length,0);
 f.onWithdrawal=()=>f.store.update(state=>{state.v3CreatorRewardFunding[source].xWalletPreFunding.attempts.funding={signingToken:'foreign-reservation'};});
 await assert.rejects(renew({store:f.store,connection:f.connection,context:f.context,getRecord:f.getRecord,
  assertCurrent:f.assertCurrent,authorize:()=>f.session,readOuterUserFees,now:()=>f.clock}),/outer|original/i);
 const record=f.getRecord(await f.store.read());assert.equal(record.approvalRenewalArchive,undefined);
 assert.equal(record.attempts.funding.walletApprovalId,f.old.walletApprovalId);assert.equal(f.signs,0);assert.equal(f.sends,0);
});

test('ordinary outer-fee reader permits one fresh renewal approval and preserves its archive through funding',async()=>{
 const f=renewalFixture(),renew=handler(f),i=f.context.intent;
 f.readOuterUserFees=await createXClaimOuterFeeReader({store:f.store,mint:i.mint,userId:'123',wallet:f.context.wallet,
  sources:i.sources.map(row=>row.source),programId:f.context.programId,authority:f.context.authority,approvedHash:f.context.programDataSha256});
 const before=hash(f.old),request=await f.run(renew);assert.equal(request.status,202);
 assert.equal(request.data.knownUserNetworkFeesLamports,'0');assert.equal(f.signs,0);assert.equal(f.sends,0);
 const paid=await f.run(renew,f.approve(request));assert.equal(paid.status,200);assert.equal(f.signs,1);assert.equal(f.sends,1);
 assert.equal((await f.readOuterUserFees()).knownUserNetworkFeesLamports,'10000');
 assert.equal(hash(f.getRecord(await f.store.read()).approvalRenewalArchive[0].original),before);
});

test('parallel renewals with real outer-fee guards return one persisted approval and remain idempotent after restart',async()=>{
 const f=renewalFixture(),i=f.context.intent;
 f.readOuterUserFees=await createXClaimOuterFeeReader({store:f.store,mint:i.mint,userId:'123',wallet:f.context.wallet,
  sources:i.sources.map(row=>row.source),programId:f.context.programId,authority:f.context.authority,approvedHash:f.context.programDataSha256});
 const results=await Promise.all([f.run(handler(f)),f.run(handler(f))]);
 assert(results.every(row=>row.status===202));assert.equal(results[0].data.walletApprovalId,results[1].data.walletApprovalId);
 assert.equal(f.getRecord(await f.store.read()).approvalRenewalArchive.length,1);const drafts=f.latest;
 assert.equal((await f.run(handler(f))).data.walletApprovalId,results[0].data.walletApprovalId);assert.equal(f.latest,drafts);
 assert.equal(f.signs,0);assert.equal(f.sends,0);
});
test('parallel renewal and restart reuse one committed draft and an expired renewed draft cannot renew twice',async()=>{
 const f=renewalFixture(),renew=handler(f);await Promise.all([f.renew(renew),f.renew(renew)]);
 const record=f.getRecord(await f.store.read()),id=record.attempts.funding.walletApprovalId;assert.equal(record.approvalRenewalArchive.length,1);
 const calls=f.rpc.length;await f.renew(handler(f));assert.equal(f.rpc.length,calls);
 await f.store.update(s=>{for(const row of Object.values(s.v3CreatorRewardFunding))Object.assign(row.xWalletPreFunding.attempts.funding,{state:'wallet-approved',walletSignedTransaction:'renewed-expired-wire'});});
 await f.renew(handler(f));assert.equal(f.rpc.length,calls);assert.equal(f.getRecord(await f.store.read()).attempts.funding.walletApprovalId,id);assert.equal(f.getRecord(await f.store.read()).approvalRenewalArchive.length,1);
});
test('a stalled native read times out without consuming the original or making a draft',async t=>{
 const f=renewalFixture(),renew=handler(f),before=hash(await f.store.read());
 f.connection.getTransaction=async()=>new Promise(()=>{});t.mock.timers.enable({apis:['setTimeout']});
 const result=f.renew(renew);await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(30001);
 await assert.rejects(result,/expired/);assert.equal(hash(await f.store.read()),before);assert.equal(f.latest,0);
});

test('initial readiness latency does not age native facts that have not been collected',async()=>{
 const f=renewalFixture(),renew=handler(f);let checks=0;
 f.onCurrent=async()=>{if(++checks===1)f.clock+=30001;};
 assert.equal(await f.renew(renew),true);
 const saved=f.getRecord(await f.store.read());
 assert.equal(checks,2);assert.equal(saved.approvalRenewalArchive.length,1);
 assert.equal(saved.attempts.funding.state,'awaiting-wallet');
 assert.equal(hash(saved.approvalRenewalArchive[0].original),f.admission.priorAttemptHash);
 assert.equal(f.signs+f.sends,0);
});

test('a stalled initial readiness check remains bounded without reading native facts or renewing',async t=>{
 const f=renewalFixture(),renew=handler(f),before=hash(await f.store.read()),readiness=Promise.withResolvers();let failure;
 f.onCurrent=()=>readiness.promise;t.mock.timers.enable({apis:['setTimeout']});
 const result=f.renew(renew).catch(error=>{failure=error;});
 await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(30001);
 await new Promise(resolve=>setImmediate(resolve));
 assert.match(failure?.message||'',/readiness verification timed out/i);await result;
 readiness.resolve();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(hash(await f.store.read()),before);assert.equal(f.rpc.length,0);assert.equal(f.latest,0);
 assert.equal(f.signs+f.sends,0);
});

test('readiness latency after native observations still expires those facts without renewal',async()=>{
 const f=renewalFixture(),renew=handler(f),before=hash(await f.store.read());let checks=0;
 f.onCurrent=async()=>{if(++checks===2)f.clock+=30001;};
 await assert.rejects(f.renew(renew),/expired/);
 assert.equal(checks,2);assert.equal(hash(await f.store.read()),before);
 assert.equal(f.signs+f.sends,0);
});

test('final readiness and unsigned fee quoting share the native freshness window concurrently',async t=>{
 const f=renewalFixture(),renew=handler(f);let checks=0;
 t.mock.timers.enable({apis:['Date','setTimeout'],now:f.clock});
 Object.defineProperty(f,'clock',{get:()=>Date.now()});
 const latest=f.connection.getLatestBlockhash;
 f.connection.getLatestBlockhash=async()=>{await new Promise(resolve=>setTimeout(resolve,20000));return latest();};
 f.onCurrent=async()=>{if(++checks===2)await new Promise(resolve=>setTimeout(resolve,20000));};
 const pending=f.renew(renew).then(value=>({value}),error=>({error}));
 await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(20000);
 await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(10001);
 const result=await pending;
 assert.equal(result.error,undefined);assert.equal(result.value,true);
 assert.equal(f.getRecord(await f.store.read()).attempts.funding.state,'awaiting-wallet');
 assert.equal(f.signs+f.sends,0);
});

test('revocation after concurrent readiness completes still refuses the quoted renewal',async()=>{
 const f=renewalFixture(),renew=handler(f),before=hash(await f.store.read()),ready=Promise.withResolvers();let checks=0;
 const c=f.context,reader=await createXClaimOuterFeeReader({store:f.store,mint:c.intent.mint,userId:'123',wallet:c.wallet,
  sources:c.intent.sources.map(s=>s.source),programId:c.programId,authority:c.authority,approvedHash:c.programDataSha256,sessionsCurrent:async()=>f.session});
 f.onCurrent=async()=>{if(++checks===2)ready.resolve();};
 const latest=f.connection.getLatestBlockhash;
 f.connection.getLatestBlockhash=async()=>{await ready.promise;await new Promise(resolve=>setImmediate(resolve));f.session=false;return latest();};
 await assert.rejects(renew({store:f.store,connection:f.connection,context:c,getRecord:f.getRecord,
  assertCurrent:f.assertCurrent,authorize:()=>true,readOuterUserFees:reader,now:()=>f.clock}),/session changed/i);
 assert.equal(hash(await f.store.read()),before);assert.equal(f.signs+f.sends,0);
});
test('renewed unsigned draft conforms to the ordinary funding builder and unchanged fee rent lifetime guards',async()=>{
 const f=renewalFixture(),renew=handler(f);await f.run(renew);const renewed=f.getRecord(await f.store.read()).attempts.funding;
 const ordinary=renewalFixture();await ordinary.store.update(s=>{for(const r of Object.values(s.v3CreatorRewardFunding))r.xWalletPreFunding.attempts={};});
 assert.equal((await ordinary.run(async()=>false)).status,202);const normal=ordinary.getRecord(await ordinary.store.read()).attempts.funding;
 for(const field of ['version','schema','phase','contextHash','state','request','walletApprovalId','blockhash','lastValidBlockHeight','rentLamports'])assert.deepEqual(renewed[field],normal[field]);
 const changes=[c=>{c.getFeeForMessage=async()=>({context:{slot:600},value:10001});},
  c=>{c.getMinimumBalanceForRentExemption=async()=>1001;},c=>{c.getBalance=async()=>0;},
  (c,f)=>{c.getBalance=async address=>String(address)===f.context.authority?3000000000:4000000000;},
  c=>{c.getLatestBlockhash=async()=>({blockhash:'11111111111111111111111111111111',lastValidBlockHeight:900});},
  c=>{c.isBlockhashValid=async(_hash,options)=>({context:{slot:600},value:options.commitment==='confirmed'});}];
 for(const change of changes){const f=renewalFixture(),renew=handler(f),before=hash(await f.store.read());change(f.connection,f);await assert.rejects(f.renew(renew));assert.equal(hash(await f.store.read()),before);assert.equal(f.signs,0);assert.equal(f.sends,0);}
});
test('owned PostgreSQL transaction projection preserves one-use lineage across reordered JSONB and restart',async()=>{
 const f=renewalFixture(),rows=new Map(),reorder=value=>Array.isArray(value)?value.map(reorder):value&&typeof value==='object'
  ?Object.fromEntries(Object.keys(value).reverse().map(k=>[k,reorder(value[k])])):value;let locked=false,commits=0;
 const client={release(){},async query(sql,params){if(sql==='BEGIN')locked=false;if(sql.startsWith('SELECT pg_advisory_xact_lock'))locked=true;
  if(sql.startsWith('SELECT version, last_indexed_at'))return{rows:[{version:4}]};
  if(sql==='SELECT bucket, entity_key, payload FROM public.state_entities')return{rows:[...rows.values()].map(reorder)};
  if(sql.startsWith('INSERT INTO public.state_entities')){assert(locked);rows.set(params[0]+':'+params[1],{bucket:params[0],entity_key:params[1],payload:reorder(JSON.parse(params[2]))});}
  if(sql==='COMMIT')commits++;return{rows:[],rowCount:0};}},pool={connect:async()=>client},repo=()=>createLedgerRepository({pool,ensureReady:async()=>{}});
 const initial=await f.store.read();f.store=repo();await f.store.update(s=>Object.assign(s,initial));const renew=handler(f),first=await f.run(renew);assert.equal(first.status,202);
 const record=f.getRecord(await f.store.read());assert.equal(hash(record.approvalRenewalArchive[0].original),f.admission.priorAttemptHash);const approvalId=record.attempts.funding.walletApprovalId;
 f.store=repo();const again=await f.run(handler(f));assert.equal(again.data.walletApprovalId,approvalId);assert.equal(f.latest,1);assert.equal(f.signs,0);assert.equal(f.sends,0);assert(commits>=3);
 const paid=await f.run(handler(f),f.approve(again));assert.equal(paid.status,200);assert.equal(f.signs,1);assert.equal(f.sends,1);
 assert.equal(hash(f.getRecord(await f.store.read()).approvalRenewalArchive[0].original),f.admission.priorAttemptHash);
});
