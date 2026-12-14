import test from 'node:test';import assert from 'node:assert/strict';
import {nativeCustodyDatabase,faultCustodyStore} from '../helpers/custody-native-fixture.mjs';
import {createCustodyReservationJournal,requireCustodyReservation} from '../../server/custody-reservation-journal.mjs';
import {requireCustodyNativeQuote} from '../../server/custody-native-costs.mjs';
import {verifyCustodyNativeQuote} from '../../server/custody-native-costs.mjs';
import {buildPairedClaimTransaction} from '../../server/paired-claim-intent.mjs';
import {requireArchivedCustodyOriginal,consumeCustodySigningReservation} from '../../server/custody-reservation-journal.mjs';
import {verifyCustodyNativeTerminal,requireCustodyNativeTerminal} from '../../server/custody-native-proof.mjs';
import {requirePostgresStoreIdentity} from '../../server/postgres-store.mjs';
import {ownProcessStore,originalProcessStore} from '../../server/process-store-ownership.mjs';
const {fixture,url}=nativeCustodyDatabase(test);

test('only actual retained cryptographic contributions assemble one complete immutable original without signing',async t=>{
 const f=await fixture(t),journal=createCustodyReservationJournal({store:f.store}),reserved=await journal.reserve({request:f.request,quote:await f.quote()}),scope={reservationId:reserved.row.reservationId,genesisHash:f.request.genesisHash,authority:f.request.authority};await assert.rejects(journal.assembleOriginal(scope),/complete|missing|contribution/i);
 const invoked=await journal.beginSignerInvocation({...scope,publicKey:f.request.authority});await invoked.archiveWriter.archiveContribution({publicKey:f.request.authority,transactionBase64:f.original.transactionBase64});const complete=await journal.assembleOriginal(scope);assert.equal(requireArchivedCustodyOriginal(complete.original,{store:f.store}).original.wireHash,f.original.wireHash);assert.equal(complete.row.contributions.length,1);
 await f.reopen();const reopened=createCustodyReservationJournal({store:f.store}),again=await reopened.assembleOriginal(scope);assert.equal(again.row.original.transactionBase64,f.original.transactionBase64);assert.equal((await reopened.beginSignerInvocation({...scope,publicKey:f.request.authority})).invocation,undefined);
});

test('actual native preflight and full original admit one durable send reservation across PG restart',async t=>{
 const {verifyCustodyNativeTransport}=await import('../../server/custody-native-transport.mjs'),{consumeCustodyTransportReservation}=await import('../../server/custody-reservation-journal.mjs');
 const f=await fixture(t),journal=createCustodyReservationJournal({store:f.store}),reserved=await journal.reserve({request:f.request,quote:await f.quote()}),archived=await reserved.archiveWriter.archive({transactionBase64:f.original.transactionBase64}),fresh=await verifyCustodyNativeTransport({store:f.store,connection:f.connection,original:archived.original});assert(fresh);
 const admitted=await journal.reserveTransport({original:archived.original,preflight:fresh});assert.equal(consumeCustodyTransportReservation(admitted.permit,{store:f.store,wireHash:f.original.wireHash}).financialAdmission,false);assert.throws(()=>consumeCustodyTransportReservation(admitted.permit,{}),/consumed/);
 assert.equal((await journal.reserveTransport({original:archived.original,preflight:fresh})).permit,undefined);
 await f.reopen();const reopened=createCustodyReservationJournal({store:f.store}),recovered=await reopened.recoverOriginal({reservationId:reserved.row.reservationId,genesisHash:f.request.genesisHash,authority:f.request.authority}),next=await verifyCustodyNativeTransport({store:f.store,connection:f.connection,original:recovered.original});assert(next);assert.equal((await reopened.reserveTransport({original:recovered.original,preflight:next})).permit,undefined);
 f.post();assert.equal(await verifyCustodyNativeTransport({store:f.store,connection:f.connection,original:recovered.original}),null,'Known native original is reconciliation-only.');
});

test('lost one-send COMMIT acknowledgement cannot return a send ticket on another actual owner',async t=>{
 const {verifyCustodyNativeTransport}=await import('../../server/custody-native-transport.mjs');
 const f=await fixture(t),target=await faultCustodyStore(t,url),journal=createCustodyReservationJournal({store:target.store}),reserved=await journal.reserve({request:f.request,quote:await f.quote(f.request,target.store)}),archived=await reserved.archiveWriter.archive({transactionBase64:f.original.transactionBase64}),fresh=await verifyCustodyNativeTransport({store:target.store,connection:f.connection,original:archived.original});assert(fresh);
 target.faults.lostAck=true;await assert.rejects(journal.reserveTransport({original:archived.original,preflight:fresh}),/CUSTODY LOST ACK/);
 const healthy=createCustodyReservationJournal({store:f.store}),recovered=await healthy.recoverOriginal({reservationId:reserved.row.reservationId,genesisHash:f.request.genesisHash,authority:f.request.authority});const next=await verifyCustodyNativeTransport({store:f.store,connection:f.connection,original:recovered.original});assert(next);const retried=await healthy.reserveTransport({original:recovered.original,preflight:next});assert.equal(retried.permit,undefined);assert.equal(retried.row.transport.status,'reserved');
});

test('durable required-signer invocation is claimed once across competing actual owners and PG reopen',async t=>{
 const f=await fixture(t),a=createCustodyReservationJournal({store:f.store}),reserved=await a.reserve({request:f.request,quote:await f.quote()}),scope={reservationId:reserved.row.reservationId,genesisHash:f.request.genesisHash,authority:f.request.authority};
 const b=createCustodyReservationJournal({store:f.store});
 const results=await Promise.all([a.beginSignerInvocation({...scope,publicKey:f.intent.authority}),b.beginSignerInvocation({...scope,publicKey:f.intent.authority})]);
 assert.equal(results.filter(r=>r.invocation).length,1);assert.equal(results[0].row.signerInvocations.length,1);
 await f.reopen();const reopened=createCustodyReservationJournal({store:f.store}),again=await reopened.beginSignerInvocation({...scope,publicKey:f.intent.authority});assert.equal(again.invocation,undefined);assert.equal(again.row.original,undefined);
 await assert.rejects(reopened.beginSignerInvocation({...scope,publicKey:f.intent.wallet}),/wallet|contribution|signer/i);
});

test('resident contribution archive retains exact signature before ACK and cannot substitute a full-send archive',async t=>{
 const {requireArchivedCustodyContribution,consumeCustodySignerInvocation}=await import('../../server/custody-reservation-journal.mjs');
 const f=await fixture(t),target=await faultCustodyStore(t,url),journal=createCustodyReservationJournal({store:target.store}),reserved=await journal.reserve({request:f.request,quote:await f.quote(f.request,target.store)}),scope={reservationId:reserved.row.reservationId,genesisHash:f.request.genesisHash,authority:f.request.authority};
 const started=await journal.beginSignerInvocation({...scope,publicKey:f.intent.authority});assert.equal(consumeCustodySignerInvocation(started.invocation,{store:target.store,publicKey:f.intent.authority}).financialAdmission,false);assert.throws(()=>consumeCustodySignerInvocation(started.invocation,{}),/consumed/);
 target.faults.lostAck=true;await assert.rejects(started.archiveWriter.archiveContribution({publicKey:f.intent.authority,transactionBase64:f.original.transactionBase64}),/CUSTODY LOST ACK/);
 const row=(await f.control.query('SELECT payload FROM custody_reservations WHERE reservation_id=$1',[scope.reservationId])).rows[0].payload;assert.equal(row.contributions[0].transactionBase64,f.original.transactionBase64);assert.equal(row.original,undefined);
 const healthy=createCustodyReservationJournal({store:f.store}),recovered=await healthy.recoverContribution({...scope,publicKey:f.intent.authority}),descriptor=requireArchivedCustodyContribution(recovered.contribution,{store:f.store,publicKey:f.intent.authority});assert.equal(descriptor.contribution.wireHash,f.original.wireHash);assert.throws(()=>requireArchivedCustodyOriginal(recovered.contribution,{}),/original|archive/i);
 const writer=await healthy.captureArchiveWriter(scope);const full=await writer.archive({transactionBase64:descriptor.contribution.transactionBase64});assert.equal(requireArchivedCustodyOriginal(full.original,{store:f.store}).original.wireHash,f.original.wireHash);
});

test('unknown signer-invocation COMMIT acknowledgement never creates another invocation on a healthy owner',async t=>{
 const f=await fixture(t),target=await faultCustodyStore(t,url),journal=createCustodyReservationJournal({store:target.store}),reserved=await journal.reserve({request:f.request,quote:await f.quote(f.request,target.store)}),scope={reservationId:reserved.row.reservationId,genesisHash:f.request.genesisHash,authority:f.request.authority};
 target.faults.lostAck=true;await assert.rejects(journal.beginSignerInvocation({...scope,publicKey:f.intent.authority}),/CUSTODY LOST ACK/);
 const healthy=createCustodyReservationJournal({store:f.store}),again=await healthy.beginSignerInvocation({...scope,publicKey:f.intent.authority});assert.equal(again.invocation,undefined);assert.equal(again.row.signerInvocations.length,1);assert.equal(again.row.contributions,undefined);
 // The writer captured before key access remains able to retain a late exact
 // result, although ordinary poisoned-owner admission can never resume.
 await reserved.archiveWriter.archiveContribution({publicKey:f.intent.authority,transactionBase64:f.original.transactionBase64});assert.throws(()=>requirePostgresStoreIdentity(target.store),/uncertain/);
});

test('actual PG aliases retain custody ownership while copied and forwarding facades cannot mint reservations',async t=>{
 const f=await fixture(t),quote=await f.quote(),data=requireCustodyNativeQuote(quote,{store:f.store});assert.equal(data.quote.feePayer,f.intent.wallet);assert.equal(data.quote.networkFeeLamports,'10000');
 assert.equal(data.maximumAuthorityDebitLamports,data.quote.maximumAuthorityDebitLamports);assert.equal(data.financialAdmission,false);
 assert.doesNotThrow(()=>createCustodyReservationJournal({store:ownProcessStore(originalProcessStore(f.store))}));
 for(const facade of [{...f.store},{read:(...a)=>f.store.read(...a),update:(...a)=>f.store.update(...a)},{store:f.store,financialAdmission:true}])assert.throws(()=>createCustodyReservationJournal({store:facade}),/actual|owned|repository/i);
 const journal=createCustodyReservationJournal({store:f.store}),reserved=await journal.reserve({request:f.request,quote});
 assert.equal(requireCustodyReservation(reserved.reservation,{messageHash:data.messageHash}).financialAdmission,false);assert(reserved.archiveWriter);
});

test('lost actual custody reservation COMMIT acknowledgement retains the consumed original and never returns another ticket',async t=>{
 const f=await fixture(t),target=await faultCustodyStore(t,url),journal=createCustodyReservationJournal({store:target.store}),quote=await f.quote(f.request,target.store);target.faults.lostAck=true;
 await assert.rejects(journal.reserve({request:f.request,quote}),/CUSTODY LOST ACK/);assert.throws(()=>requirePostgresStoreIdentity(target.store),/uncertain/);
 const record=(await f.control.query('SELECT payload FROM custody_reservations')).rows[0].payload;assert(record.signing);assert.equal(record.original,undefined);
 const healthy=createCustodyReservationJournal({store:f.store}),replayed=await healthy.reserve({request:f.request,quote:await f.quote()});assert.equal(replayed.reservation,undefined);assert.equal(replayed.row.reservationId,record.reservationId);
});

test('captured actual writer archives sibling late full bytes through poisoned ownership without reopening any admission',async t=>{
 const a=await fixture(t),b=await fixture(t,{kind:'referral',reset:false}),target=await faultCustodyStore(t,url),journal=createCustodyReservationJournal({store:target.store}),reserved=await journal.reserve({request:a.request,quote:await a.quote(a.request,target.store)}),qb=await b.quote(b.request,target.store);
 target.faults.lostAck=true;await assert.rejects(journal.reserve({request:b.request,quote:qb}),/CUSTODY LOST ACK/);assert.throws(()=>requirePostgresStoreIdentity(target.store),/uncertain/);
 const archived=await reserved.archiveWriter.archive({transactionBase64:a.original.transactionBase64});assert.equal(requireArchivedCustodyOriginal(archived.original,{reservationId:reserved.row.reservationId}).original.wireHash,a.original.wireHash);assert.throws(()=>requirePostgresStoreIdentity(target.store),/uncertain/);
 await assert.rejects(journal.reserve({request:a.request,quote:qb}),/uncertain/);assert.equal((await a.control.query('SELECT payload FROM custody_reservations WHERE reservation_id=$1',[reserved.row.reservationId])).rows[0].payload.original.transactionBase64,a.original.transactionBase64);
});

test('native transaction durability changing after INSERT refuses COMMIT and seals custody before a signer',async t=>{
 const f=await fixture(t),target=await faultCustodyStore(t,url),journal=createCustodyReservationJournal({store:target.store}),quote=await f.quote(f.request,target.store);target.faults.unsafeBeforeCommit=true;
 await assert.rejects(journal.reserve({request:f.request,quote}),/synchronous_commit|durability/);assert.throws(()=>requirePostgresStoreIdentity(target.store),/uncertain/);assert.equal((await f.control.query('SELECT count(*)::int AS n FROM custody_reservations')).rows[0].n,0);
});

test('only true native same-original terminal plus covering authority bank releases a global hold',async t=>{
 const f=await fixture(t),journal=createCustodyReservationJournal({store:f.store}),reserved=await journal.reserve({request:f.request,quote:await f.quote()}),archived=await reserved.archiveWriter.archive({transactionBase64:f.original.transactionBase64});f.post();
 const proof=await verifyCustodyNativeTerminal({store:f.store,connection:f.connection,original:archived.original});assert(proof,'Actual fixed paired native terminal required.');const native=requireCustodyNativeTerminal(proof,{store:f.store,reservationId:reserved.row.reservationId});assert.equal(native.transactionSlot,1200);assert(native.authorityBalance.slot>=1200);
 await assert.rejects(journal.publishTerminal({original:archived.original,proof:structuredClone(native)}),/actual|native|proof/i);
 const finished=await journal.publishTerminal({original:archived.original,proof});assert.equal(finished.terminal.proofHash,native.proofHash);assert.equal(finished.original.transactionBase64,f.original.transactionBase64);
});

test('native terminal identity stays stable when finalized custody bank observations advance',async t=>{
 const f=await fixture(t),journal=createCustodyReservationJournal({store:f.store}),reserved=await journal.reserve({request:f.request,quote:await f.quote()}),archived=await reserved.archiveWriter.archive({transactionBase64:f.original.transactionBase64});f.post();
 const first=await verifyCustodyNativeTerminal({store:f.store,connection:f.connection,original:archived.original});assert(first);const descriptor=requireCustodyNativeTerminal(first,{store:f.store});
 const later={...f.connection,getBalanceAndContext:async()=>({context:{slot:3000},value:10000000000})},next=await verifyCustodyNativeTerminal({store:f.store,connection:later,original:archived.original});assert(next);const advanced=requireCustodyNativeTerminal(next,{store:f.store});assert.equal(advanced.proofHash,descriptor.proofHash);assert(advanced.payerBalances[0].slot>descriptor.payerBalances[0].slot);
 await journal.publishTerminal({original:archived.original,proof:first});assert.equal((await journal.publishTerminal({original:archived.original,proof:next})).terminal.proofHash,descriptor.proofHash);
});

test('exact finalized native failure releases only verified payer fee and rejects unrelated movement',async t=>{
 const f=await fixture(t),journal=createCustodyReservationJournal({store:f.store}),quote=await f.quote(),reserved=await journal.reserve({request:f.request,quote}),archived=await reserved.archiveWriter.archive({transactionBase64:f.original.transactionBase64});f.post();
 const error={InstructionError:[0,'Custom']},native=f.native;native.meta.err=error;native.meta.postBalances=[...native.meta.preBalances];native.meta.postBalances[0]-=native.meta.fee;native.meta.postTokenBalances=structuredClone(native.meta.preTokenBalances);
 const connection={...f.connection,getSignatureStatuses:async signatures=>({context:{slot:1300},value:signatures.map(()=>({slot:1200,confirmationStatus:'finalized',err:error}))})};
 native.meta.postBalances[1]++;assert.equal(await verifyCustodyNativeTerminal({store:f.store,connection,original:archived.original}),null);native.meta.postBalances[1]--;
 const proof=await verifyCustodyNativeTerminal({store:f.store,connection,original:archived.original});assert(proof);const data=requireCustodyNativeTerminal(proof,{store:f.store});assert.equal(data.outcome,'failed');assert.equal(data.actualAuthorityDebitLamports,'0');assert.equal(data.actualWalletDebitLamports,'10000');
 const row=await journal.publishTerminal({original:archived.original,proof});assert.equal(row.original.transactionBase64,f.original.transactionBase64);assert.equal((await journal.reserve({request:f.request,quote})).reservation,undefined);
});

test('actual native quote reservation is durable before a signer and changed blockhash aliases cannot rearm it',async t=>{
 const f=await fixture(t),journal=createCustodyReservationJournal({store:f.store}),quote=await f.quote(),first=await journal.reserve({request:f.request,quote});
 const record=await journal.readOriginal({reservationId:first.row.reservationId,genesisHash:f.request.genesisHash,authority:f.request.authority});assert.equal(record.messageHash,first.row.messageHash);assert.equal(record.request.transactionBase64,f.request.transactionBase64);assert.equal(record.original,undefined);
 const replay=await journal.reserve({request:f.request,quote});assert.equal(replay.reservation,undefined);assert.equal(replay.row.reservationId,first.row.reservationId);
 const labelled=structuredClone(f.request);labelled.intentId='replacement';assert.equal(await verifyCustodyNativeQuote({store:f.store,connection:f.connection,request:labelled}),null);
 const changed=structuredClone(f.request);changed.adapter.input.before.blockhash=f.intent.mint;const tx=buildPairedClaimTransaction(changed.adapter.input);tx.partialSign(f.keys.wallet);changed.transactionBase64=tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
 await assert.rejects(journal.reserve({request:changed,quote:await f.quote(changed)}),/alias|economic|original/i);assert.equal((await f.control.query('SELECT count(*)::int AS n FROM custody_reservations')).rows[0].n,1);
});

test('native setup PDA aliases prevent different paired categories from acquiring a second unknown original',async t=>{
 const a=await fixture(t,{phase:'automation'}),b=await fixture(t,{kind:'referral',phase:'automation',reset:false}),journal=createCustodyReservationJournal({store:a.store});assert.equal(a.intent.automationAddress,b.intent.automationAddress);assert.notEqual(a.request.intentHash,b.request.intentHash);
 b.request.adapter.input.before.blockhash=b.intent.mint;b.request.transactionBase64=buildPairedClaimTransaction(b.request.adapter.input).serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');assert.notEqual(a.request.transactionBase64,b.request.transactionBase64);
 await journal.reserve({request:a.request,quote:await a.quote()});const other=createCustodyReservationJournal({store:b.store});await assert.rejects(other.reserve({request:b.request,quote:await b.quote()}),/alias|original|economic/i);assert.equal((await a.control.query('SELECT count(*)::int AS n FROM custody_reservations')).rows[0].n,1);
});

test('native custody holds preserve the exact three SOL boundary and serialize competing authority requests',async t=>{
 const a=await fixture(t),b=await fixture(t,{kind:'referral',reset:false}),ja=createCustodyReservationJournal({store:a.store}),jb=createCustodyReservationJournal({store:b.store});
 const qa=await a.quote(),amount=BigInt(requireCustodyNativeQuote(qa,{store:a.store}).maximumAuthorityDebitLamports);a.setBalance(Number(3000000000n+amount));
 const first=await ja.reserve({request:a.request,quote:await a.quote()});assert(first.reservation,'Exactly three SOL remaining is permitted by existing gte policy.');
 b.setBalance(3000002245);await assert.rejects(jb.reserve({request:b.request,quote:await b.quote()}),/global|floor/i);
 const current=await ja.readOriginal({reservationId:first.row.reservationId,genesisHash:a.request.genesisHash,authority:a.request.authority});assert.equal(current.terminal,undefined);assert.equal(current.maximumAuthorityDebitLamports,String(amount));
});

test('competing actual PG connections cannot each spend the same last authority reserve margin',async t=>{
 const a=await fixture(t,{phase:'automation'}),b=await fixture(t,{phase:'vault',reset:false}),other=await faultCustodyStore(t,url),ja=createCustodyReservationJournal({store:a.store}),jb=createCustodyReservationJournal({store:other.store}),base=requireCustodyNativeQuote(await a.quote(),{store:a.store}),second=requireCustodyNativeQuote(await b.quote(),{store:b.store});
 const margin=BigInt(base.maximumAuthorityDebitLamports)>BigInt(second.maximumAuthorityDebitLamports)?BigInt(base.maximumAuthorityDebitLamports):BigInt(second.maximumAuthorityDebitLamports);assert(margin>0n);assert.notEqual(a.request.phase,b.request.phase);a.setBalance(Number(3000000000n+margin));b.setBalance(Number(3000000000n+margin));const qa=await a.quote(),qb=await b.quote(b.request,other.store);
 const results=await Promise.allSettled([ja.reserve({request:a.request,quote:qa}),jb.reserve({request:b.request,quote:qb})]);assert.equal(results.filter(r=>r.status==='fulfilled'&&r.value.reservation).length,1);const rejected=results.filter(r=>r.status==='rejected');assert.equal(rejected.length,1);assert.match(rejected[0].reason.message,/floor/i);assert.equal((await a.control.query('SELECT count(*)::int AS n FROM custody_reservations')).rows[0].n,1);
});

test('late exact archive remains owned through stop and drain waits for actual COMMIT acknowledgement',async t=>{
 const f=await fixture(t),target=await faultCustodyStore(t,url),journal=createCustodyReservationJournal({store:target.store}),reserved=await journal.reserve({request:f.request,quote:await f.quote(f.request,target.store)});let entered,release;const started=new Promise(resolve=>entered=resolve),held=new Promise(resolve=>release=resolve);target.faults.holdCommit={entered,release:held};
 journal.stop();const late=reserved.archiveWriter.archive({transactionBase64:f.original.transactionBase64});await started;let drained=false;const draining=journal.drain().then(()=>drained=true);await new Promise(resolve=>setImmediate(resolve));assert.equal(drained,false);await assert.rejects(journal.beginSignerInvocation({reservationId:reserved.row.reservationId,genesisHash:f.request.genesisHash,authority:f.request.authority,publicKey:f.intent.authority}),/stopped/);release();const result=await late;await draining;assert.equal(drained,true);assert.equal(requireArchivedCustodyOriginal(result.original,{}).original.wireHash,f.original.wireHash);
});

test('complete native originals and every wallet signature survive actual PG reopen without another signing reservation',async t=>{
 const f=await fixture(t),journal=createCustodyReservationJournal({store:f.store}),reserved=await journal.reserve({request:f.request,quote:await f.quote()});
 consumeCustodySigningReservation(reserved.reservation,{messageHash:reserved.row.messageHash});assert.throws(()=>consumeCustodySigningReservation(reserved.reservation,{}),/consumed/);
 const archived=await reserved.archiveWriter.archive({transactionBase64:f.original.transactionBase64}),descriptor=requireArchivedCustodyOriginal(archived.original,{reservationId:reserved.row.reservationId});assert.equal(descriptor.original.wireHash,f.original.wireHash);
 await f.reopen();const reopened=createCustodyReservationJournal({store:f.store}),scope={reservationId:reserved.row.reservationId,genesisHash:f.request.genesisHash,authority:f.request.authority},row=await reopened.readOriginal(scope);
 assert.equal(row.original.transactionBase64,f.original.transactionBase64);assert.deepEqual(row.walletContributions,reserved.row.walletContributions);const late=await reopened.captureArchiveWriter(scope);assert.equal((await late.archive({transactionBase64:f.original.transactionBase64})).row.original.wireHash,f.original.wireHash);
 assert.equal((await reopened.reserve({request:f.request,quote:await f.quote()})).reservation,undefined);
});
