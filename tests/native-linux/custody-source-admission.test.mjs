import test from 'node:test';
import assert from 'node:assert/strict';
import {custodyIsolatedNativeFixture} from '../helpers/custody-isolated-native-fixture.mjs';
import pg from 'pg';
import {createCustodyReservationJournal,requireCustodySourceAdmissionInspection} from '../../server/custody-reservation-journal.mjs';
import {custodyHash} from '../../server/custody-native-costs.mjs';
import {verifyCustodyNativeQuote,requireCustodyNativeQuote} from '../../server/custody-native-costs.mjs';
import {Keypair} from '@solana/web3.js';
import {buildCustodyRewardTransaction} from '../../server/custody-native-reward-adapter.mjs';
import {readFile,writeFile} from 'node:fs/promises';
import {verifyCustodyNativeTerminal} from '../../server/custody-native-proof.mjs';
import {requireOwnedCustodyReservationRepository} from '../../server/postgres-store.mjs';
import {processLifecycle} from '../../server/process-lifecycle.mjs';
import {bindCustodyResidentRole} from '../../server/custody-resident-role.mjs';
import {verifyCustodyResidentPolicy} from '../../server/custody-resident-policy.mjs';
import {consumeCustodySignerInvocation,consumeCustodyTransportReservation} from '../../server/custody-reservation-journal.mjs';
import {verifyCustodyNativeTransport} from '../../server/custody-native-transport.mjs';
import {devnetPriceFixture} from '../helpers/devnet-generation-price-fixture.mjs';
import {initializeDevnetGenerationPriceResident,requireDevnetGenerationPriceResident} from '../../server/devnet-generation-price.mjs';

const pins=row=>({genesisHash:row.request.genesisHash,authority:row.request.authority,reservationId:row.reservationId,requestHash:row.requestHash,messageHash:row.messageHash,quoteHash:custodyHash(row.quote)});
test('fixed source inspection reads the actual held reservation without mutation or admission',async t=>{
 const f=await custodyIsolatedNativeFixture(t),p=await f.prepare(),quote=await f.quote(p),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),saved=await journal.reserve({request:p.request,quote}),scope=pins(saved.row),before=(await f.control.query('SELECT payload FROM funded_private.custody_reservations')).rows;
 const inspected=await journal.inspectSourceAdmission({scope,quote:await f.quote(p),operation:'custody-sign',signerPublicKey:p.request.authority});assert.deepEqual(inspected,{});assert.equal(JSON.stringify(inspected),'{}');
 assert.deepEqual((await f.control.query('SELECT payload FROM funded_private.custody_reservations')).rows,before);
 await assert.rejects(journal.inspectSourceAdmission({scope,quote:{...quote},operation:'custody-sign',signerPublicKey:p.request.authority}),/actual.*quote/i);
 await assert.rejects(journal.inspectSourceAdmission({scope:{...scope,messageHash:'f'.repeat(64)},quote,operation:'custody-sign',signerPublicKey:p.request.authority}),{code:'ERR_ASSERTION'});
 await assert.rejects(journal.inspectSourceAdmission({scope,quote,operation:'key-load',signerPublicKey:p.request.authority}),/operation/i);
 await assert.rejects(journal.inspectSourceAdmission({scope,quote,operation:'custody-sign',signerPublicKey:String(Keypair.fromSeed(new Uint8Array(32).fill(99)).publicKey)}),/signature opportunity/i);
 const changed=structuredClone(p.request);changed.adapter.input.blockhash=String(Keypair.fromSeed(new Uint8Array(32).fill(61)).publicKey);changed.transactionBase64=buildCustodyRewardTransaction({kind:changed.adapter.kind,input:changed.adapter.input,authority:changed.authority}).serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');const changedQuote=await verifyCustodyNativeQuote({store:f.store,generation:f.generation,request:changed});assert(changedQuote);await assert.rejects(journal.inspectSourceAdmission({scope,quote:changedQuote,operation:'custody-sign',signerPublicKey:p.request.authority}),{code:'ERR_ASSERTION'});
 assert.throws(()=>f.generation.requireSource({}),/unsupported/i);
});
test('fresh native cost decreases preserve original quote pins, while higher maxima refuse inspection',async t=>{
 const f=await custodyIsolatedNativeFixture(t),p=await f.prepare(),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),quote=await f.quote(p),saved=await journal.reserve({request:p.request,quote}),scope=pins(saved.row),fee=f.connection.getFeeForMessage;
 f.connection.getFeeForMessage=async(...args)=>({...await fee(...args),value:4999});const cheaper=await f.quote(p);assert(BigInt(requireCustodyNativeQuote(cheaper,{store:f.store}).maximumAuthorityDebitLamports)<BigInt(saved.row.maximumAuthorityDebitLamports));const inspected=await journal.inspectSourceAdmission({scope,quote:cheaper,operation:'custody-sign',signerPublicKey:p.request.authority});assert.equal(requireCustodySourceAdmissionInspection(inspected,{store:f.store}).quoteHash,scope.quoteHash);
 f.connection.getFeeForMessage=async(...args)=>({...await fee(...args),value:5001});await assert.rejects(journal.inspectSourceAdmission({scope,quote:await f.quote(p),operation:'custody-sign',signerPublicKey:p.request.authority}),/maximum/i);assert.equal((await journal.readOriginal(scope)).revision,1);
});
test('actual FILE, release marker and SQL catalog changes revoke source inspections without changing original custody bytes',async t=>{
 for(const mode of ['file','release','catalog'])await t.test(mode,async t=>{
  const f=await custodyIsolatedNativeFixture(t),p=await f.prepare(),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),quote=await f.quote(p),saved=await journal.reserve({request:p.request,quote}),scope=pins(saved.row),inspection=await journal.inspectSourceAdmission({scope,quote,operation:'custody-sign',signerPublicKey:p.request.authority});
  if(mode==='file'){const path=f.residentEnv.AUTOMATIC_REWARD_STORE_PATH,file=JSON.parse(await readFile(path,'utf8'));delete file.devnetGeneration;await writeFile(path,JSON.stringify(file));await assert.rejects(journal.revalidateSourceAdmission({inspection,quote}),/FILE|marker|namespace/i);}
  else if(mode==='release'){await f.control.query("UPDATE funded_private.generation_registry SET payload=jsonb_set(payload,'{activeRuntimeReleaseDigest}',to_jsonb($1::text)) WHERE entity_key='active'",['f'.repeat(64)]);await assert.rejects(journal.revalidateSourceAdmission({inspection,quote}),/release|active/i);}
  else{await f.control.query('GRANT UPDATE ON funded_private.custody_reservations TO isolation_app');try{await assert.rejects(journal.revalidateSourceAdmission({inspection,quote}),/Unexpected app UPDATE|uncertain|owned|catalog/i);}finally{await f.control.query('REVOKE UPDATE ON funded_private.custody_reservations FROM isolation_app');}await assert.rejects(journal.readOriginal(scope),/uncertain|owned/i);}
  assert.deepEqual((await f.control.query('SELECT payload FROM funded_private.custody_reservations')).rows[0].payload,saved.row);
 });
});
test('source inspection rejects fake owners, callbacks, copied tokens and accessors before SQL dependencies',async t=>{
 const f=await custodyIsolatedNativeFixture(t),p=await f.prepare(),quote=await f.quote(p),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),saved=await journal.reserve({request:p.request,quote}),scope=pins(saved.row),input={scope,quote,operation:'custody-sign',signerPublicKey:p.request.authority};
 const inspected=await journal.inspectSourceAdmission(input),facts=requireCustodySourceAdmissionInspection(inspected,{store:f.store,...scope,operation:'custody-sign'});assert.equal(facts.financialAdmission,false);assert.equal(facts.quoteHash,scope.quoteHash);assert.equal(facts.requestHash,scope.requestHash);
 for(const forged of [{...inspected},structuredClone(inspected),facts])assert.throws(()=>requireCustodySourceAdmissionInspection(forged),/actual owned/i);
 for(const extra of [{row:saved.row},{metadata:[]},{callback:()=>true},{financialAdmission:true}])await assert.rejects(journal.inspectSourceAdmission({...input,...extra}),/field/i);
 let getters=0;await assert.rejects(journal.inspectSourceAdmission({...input,get quote(){getters++;return quote;}}),/accessor/i);assert.equal(getters,0);
 for(const generation of [f.appGeneration,{...f.generation},undefined]){const wrong=createCustodyReservationJournal({store:f.store,generation});await assert.rejects(wrong.inspectSourceAdmission(input),/actual|primary/i);}
 for(const store of [f.appStore,{...f.store}])assert.throws(()=>createCustodyReservationJournal({store,generation:f.generation}),/actual|owned/i);
 await assert.rejects(async()=>requireOwnedCustodyReservationRepository(f.store).inspectSourceAdmission(scope,()=>({row:saved.row})),/actual private/i);
 await assert.rejects(journal.inspectSourceAdmission({...input,scope:{...scope,reservationId:'f'.repeat(64)}}),/held/i);
 assert.equal((await journal.readOriginal(scope)).revision,1);
});
test('actual independent PRICE writer cannot inspect primary source admission even through the same custody journal',async t=>{
 const f=await devnetPriceFixture(t),owner=await initializeDevnetGenerationPriceResident({env:f.priceEnv});t.after(()=>owner.close());const actual=requireDevnetGenerationPriceResident(owner),journal=createCustodyReservationJournal({store:actual.store,generation:actual.generation}),scope={genesisHash:f.policy.generation.genesisHash,authority:f.policy.generation.deployment.authority,reservationId:'a'.repeat(64),requestHash:'b'.repeat(64),messageHash:'c'.repeat(64),quoteHash:'d'.repeat(64)};
 await assert.rejects(journal.inspectSourceAdmission({scope,quote:{},operation:'custody-sign',signerPublicKey:scope.authority}),/actual primary custody generation/i);f.rpc.assert();assert(!f.rpc.calls.some(name=>/send|sign|airdrop|simulate/i.test(name)));
});
test('held reservation is charged once, all unknown holds remain charged, and logical denial preserves its owner',async t=>{
 const f=await custodyIsolatedNativeFixture(t),a=await f.prepare(22),b=await f.prepare(23),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),first=await journal.reserve({request:a.request,quote:await f.quote(a)});
 f.native.balance=3000006073;const input={scope:pins(first.row),quote:await f.quote(a),operation:'custody-sign',signerPublicKey:a.request.authority};assert(await journal.inspectSourceAdmission(input));
 f.native.balance=9000000000;await journal.reserve({request:b.request,quote:await f.quote(b)});
 await assert.rejects(journal.inspectSourceAdmission(input),/floor/i);assert.equal((await journal.readOriginal(input.scope)).revision,1);
 f.native.balance=3000012146;assert(await journal.inspectSourceAdmission({...input,quote:await f.quote(a)}));
});
test('later native terminal slots reject stale balance contexts and accept a refreshed same request',async t=>{
 const f=await custodyIsolatedNativeFixture(t),a=await f.prepare(22),b=await f.prepare(23),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),first=await journal.reserve({request:a.request,quote:await f.quote(a)}),second=await journal.reserve({request:b.request,quote:await f.quote(b)}),stale=await f.quote(a),bytes=f.sign(b),archive=await second.archiveWriter.archive({transactionBase64:bytes});f.landVault(b,bytes);const proof=await verifyCustodyNativeTerminal({store:f.store,generation:f.generation,original:archive.original});assert(proof);await journal.publishTerminal({original:archive.original,proof});
 const input={scope:pins(first.row),quote:stale,operation:'custody-sign',signerPublicKey:a.request.authority};await assert.rejects(journal.inspectSourceAdmission(input),/terminal slots/i);assert(await journal.inspectSourceAdmission({...input,quote:await f.quote(a)}));
 await assert.rejects(journal.inspectSourceAdmission({scope:pins(second.row),quote:stale,operation:'custody-sign',signerPublicKey:b.request.authority}),{code:'ERR_ASSERTION'});
});
const waitFor=async(read,predicate)=>{for(let n=0;n<150;n++){const value=await read();if(predicate(value))return value;await new Promise(resolve=>setTimeout(resolve,10));}assert.fail('Actual SQL wait condition unavailable.');};
test('inspection waits on actual payer locks and sees holds committed before it acquires the lock',async t=>{
 const f=await custodyIsolatedNativeFixture(t),a=await f.prepare(22),b=await f.prepare(23),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),first=await journal.reserve({request:a.request,quote:await f.quote(a)}),secondQuote=await f.quote(b);f.native.balance=3000006073;const quote=await f.quote(a),lock=await f.control.connect();
 await lock.query('BEGIN');await lock.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['custody-payer:'+a.request.genesisHash+':'+a.request.authority]);let reservation,inspection;
 try{reservation=journal.reserve({request:b.request,quote:secondQuote});await waitFor(()=>f.control.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename='isolation_writer' AND wait_event_type='Lock'"),r=>r.rows[0].n>=1);inspection=journal.inspectSourceAdmission({scope:pins(first.row),quote,operation:'custody-sign',signerPublicKey:a.request.authority});const observed=inspection.catch(error=>error);await waitFor(()=>f.control.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename='isolation_writer' AND wait_event_type='Lock'"),r=>r.rows[0].n>=2);await lock.query('COMMIT');await reservation;assert.match((await observed).message,/floor/i);}
 finally{await lock.query('ROLLBACK');lock.release();await Promise.allSettled([reservation,inspection].filter(Boolean));}
});
test('accepted inspections join global and journal drain before their first SQL await',async t=>{
 const f=await custodyIsolatedNativeFixture(t),p=await f.prepare(),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),quote=await f.quote(p),saved=await journal.reserve({request:p.request,quote}),lock=await f.control.connect();await lock.query('BEGIN');await lock.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['custody-payer:'+p.request.genesisHash+':'+p.request.authority]);let pending,drained=false;
 try{pending=journal.inspectSourceAdmission({scope:pins(saved.row),quote,operation:'custody-sign',signerPublicKey:p.request.authority});void pending.catch(()=>{});assert(processLifecycle.stats().active>0);await waitFor(()=>f.control.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename='isolation_writer' AND wait_event_type='Lock'"),r=>r.rows[0].n>=1);const drain=journal.drain().then(()=>{drained=true;});await new Promise(resolve=>setTimeout(resolve,20));assert.equal(drained,false);await lock.query('COMMIT');await pending;await drain;assert.equal(drained,true);journal.stop();await assert.rejects(journal.inspectSourceAdmission({scope:pins(saved.row),quote,operation:'custody-sign',signerPublicKey:p.request.authority}),/stopped/i);}
 finally{await lock.query('ROLLBACK');lock.release();await Promise.allSettled([pending].filter(Boolean));}
});
test('read-only inspection COMMIT acknowledgement loss poisons admission without changing the hold',async t=>{
 const query=pg.Client.prototype.query,inspectionClients=new WeakSet();let lost=false,armed=false;
 t.mock.method(pg.Client.prototype,'query',function(...args){const sql=typeof args[0]==='string'?args[0]:args[0]?.text;if(sql==='BEGIN READ ONLY')inspectionClients.add(this);const result=query.apply(this,args);if(sql==='COMMIT'&&inspectionClients.has(this)&&armed&&!lost){lost=true;return Promise.resolve(result).then(()=>{throw Error('synthetic read-only inspection COMMIT acknowledgement lost');});}return result;});
 const f=await custodyIsolatedNativeFixture(t),p=await f.prepare(),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),quote=await f.quote(p),saved=await journal.reserve({request:p.request,quote});armed=true;
 await assert.rejects(journal.inspectSourceAdmission({scope:pins(saved.row),quote,operation:'custody-sign',signerPublicKey:p.request.authority}),/acknowledgement lost/);assert(lost);assert.deepEqual((await f.control.query('SELECT payload FROM funded_private.custody_reservations')).rows[0].payload,saved.row);await assert.rejects(journal.readOriginal(pins(saved.row)),/uncertain|owned/i);await assert.rejects(processLifecycle.drain(),{code:'PROCESS_DRAIN_UNCONFIRMED'});
});
test('own authority invocation revalidates before and after consumption without producing another signing opportunity',async t=>{
 const f=await custodyIsolatedNativeFixture(t,{residentReferences:{FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE:'/missing-test-only/authority-key'}}),p=await f.prepare(),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),quote=await f.quote(p),saved=await journal.reserve({request:p.request,quote}),scope=pins(saved.row),input={scope,quote,operation:'custody-sign',signerPublicKey:p.request.authority},first=await journal.inspectSourceAdmission(input),second=await journal.inspectSourceAdmission(input),binding=await bindCustodyResidentRole({resident:f.custodyOwner,signerPublicKey:p.request.authority}),policy=await verifyCustodyResidentPolicy({binding,genesisHash:scope.genesisHash,authority:scope.authority,reservationId:scope.reservationId});assert(policy,'Actual current native authority policy required.');
 const invokeInput={genesisHash:scope.genesisHash,authority:scope.authority,reservationId:scope.reservationId,publicKey:scope.authority,policy},results=await Promise.all([journal.beginSignerInvocation(invokeInput),journal.beginSignerInvocation(invokeInput)]);assert.equal(results.filter(r=>r.invocation).length,1);const actual=results.find(r=>r.invocation);
 await assert.rejects(journal.revalidateSourceAdmission({inspection:second,quote}),/prior.*invocation/i);await assert.rejects(journal.inspectSourceAdmission(input),/prior.*invocation/i);
 for(const invocation of [{...actual.invocation},actual.row.signerInvocations[0]])await assert.rejects(journal.revalidateSourceAdmission({inspection:first,quote,invocation}),/actual owned/i);
 assert.equal(await journal.revalidateSourceAdmission({inspection:first,quote:await f.quote(p),invocation:actual.invocation}),first);consumeCustodySignerInvocation(actual.invocation,{store:f.store,publicKey:scope.authority});
 assert.equal(await journal.revalidateSourceAdmission({inspection:first,quote:await f.quote(p),invocation:actual.invocation}),first);assert.throws(()=>consumeCustodySignerInvocation(actual.invocation,{store:f.store}),/already consumed/i);
 await actual.archiveWriter.archiveContribution({publicKey:scope.authority,transactionBase64:f.sign(p)});await assert.rejects(journal.revalidateSourceAdmission({inspection:first,quote,invocation:actual.invocation}),/opportunity|stage/i);
});
test('own transport CAS revalidates only the retained reserved slot and never restores a consumed send',async t=>{
 const f=await custodyIsolatedNativeFixture(t),p=await f.prepare(),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),quote=await f.quote(p),saved=await journal.reserve({request:p.request,quote}),archived=await saved.archiveWriter.archive({transactionBase64:f.sign(p)}),input={scope:pins(saved.row),quote,operation:'custody-send',wireHash:archived.row.original.wireHash},first=await journal.inspectSourceAdmission(input),second=await journal.inspectSourceAdmission(input),preflight=await verifyCustodyNativeTransport({store:f.store,generation:f.generation,original:archived.original});assert(preflight);
 const results=await Promise.all([journal.reserveTransport({original:archived.original,preflight}),journal.reserveTransport({original:archived.original,preflight})]);assert.equal(results.filter(r=>r.permit).length,1);const ticket=results.find(r=>r.permit).permit;
 await assert.rejects(journal.revalidateSourceAdmission({inspection:second,quote}),/prior.*transport/i);for(const transport of [{...ticket},results[0].row.transport])await assert.rejects(journal.revalidateSourceAdmission({inspection:first,quote,transport}),/actual owned/i);
 assert.equal(await journal.revalidateSourceAdmission({inspection:first,quote:await f.quote(p),transport:ticket}),first);consumeCustodyTransportReservation(ticket,{store:f.store});assert.equal(await journal.revalidateSourceAdmission({inspection:first,quote:await f.quote(p),transport:ticket}),first);assert.throws(()=>consumeCustodyTransportReservation(ticket,{store:f.store}),/already consumed/i);
 await journal.recordTransportOutcome({permit:ticket,outcome:'uncertain'});await assert.rejects(journal.revalidateSourceAdmission({inspection:first,quote,transport:ticket}),/reserved.*slot/i);assert.equal((await journal.recoverOriginal(input.scope)).row.original.transactionBase64,archived.row.original.transactionBase64);
});
