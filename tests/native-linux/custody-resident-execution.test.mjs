// Actual v3 writer/bootstrap; synthetic native bank, no activated source or key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {createCustodyResidentExecution} from '../../server/custody-resident-execution.mjs';
import {createCustodyResidentSigner} from '../../server/custody-resident-signer.mjs';
import {processLifecycle} from '../../server/process-lifecycle.mjs';
import {custodyIsolatedNativeFixture} from '../helpers/custody-isolated-native-fixture.mjs';
import {createCustodyReservationJournal} from '../../server/custody-reservation-journal.mjs';
import {createCustodyResidentClient,requireOwnedCustodyResidentClient} from '../../server/custody-resident-client.mjs';
import {createCustodyResidentService} from '../../server/custody-resident-service.mjs';
test('actual isolated resident execution exposes only redacted health and refuses missing or caller-shaped work',async t=>{
 const f=await devnetCustodyFixture(t),execution=await createCustodyResidentExecution({resident:f.custodyOwner});let sends=0;
 t.after(async()=>{execution.stop();await execution.drain();});
 f.connection.sendRawTransaction=async()=>{sends++;assert.fail('No activated source or signing keys exist.');};
 const response={writeHead(status,headers){this.status=status;this.headers=headers;},end(bytes){this.value=JSON.parse(bytes);}};
 await execution.handle({method:'GET',url:'/health'},response);
 assert.equal(response.status,200);assert.equal(response.value.financialAdmission,false);assert.equal(response.value.transportAllowed,false);assert.equal(response.value.signingAllowed,false);assert(!JSON.stringify(response.value).includes('transactionBase64'));
 const input={schemaVersion:1,reservationId:'a'.repeat(64)};
 await assert.rejects(execution.execute({...input,transactionBase64:'caller-wire'}),/exact custody/i);
 await assert.rejects(execution.execute(input),/actual private current-generation/i);
 await assert.rejects(execution.recover(input),/actual private current-generation/i);assert.equal(sends,0);
 execution.stop();await assert.rejects(execution.execute(input),/stopped/);
});
test('actual private signer never exposes raw contribution methods on its HTTP surface',async t=>{
 const f=await devnetCustodyFixture(t),signer=await createCustodyResidentSigner({resident:f.custodyOwner});
 t.after(async()=>{signer.stop();await signer.drain();});
 for(const url of ['/custody/contributions/sign','/custody/contributions/recover']){
  const req={method:'POST',url,headers:{authorization:'Bearer caller-api-token'},async *[Symbol.asyncIterator](){assert.fail('Retired raw endpoint must not consume a body.');}};
  const response={writeHead(status){this.status=status;},end(bytes){this.value=JSON.parse(bytes);}};
  await signer.handle(req,response);assert.equal(response.status,404);assert(!JSON.stringify(response.value).includes('transactionBase64'));
 }
});
test('actual isolated reservation stays source-closed and recovers full originals only as redacted status',async t=>{
 const f=await custodyIsolatedNativeFixture(t),p=await f.prepare(),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),quote=await f.quote(p),saved=await journal.reserve({request:p.request,quote}),execution=await createCustodyResidentExecution({resident:f.custodyOwner});
 t.after(async()=>{execution.stop();journal.stop();await execution.drain();await journal.drain();});
 const input={schemaVersion:1,reservationId:saved.row.reservationId},scope={genesisHash:p.request.genesisHash,authority:p.request.authority,reservationId:saved.row.reservationId};
 await assert.rejects(execution.execute(input),{code:'DEVNET_GENERATION_ADAPTER_UNSUPPORTED'});
 assert.equal((await journal.readOriginal(scope)).signerInvocations?.length||0,0,'A closed source cannot consume a signer slot.');
 const pending=await execution.recover(input);assert.equal(pending.originalArchived,false);assert.equal(pending.signature,null);
 const bytes=f.sign(p);await saved.archiveWriter.archive({transactionBase64:bytes});
 const recovered=await execution.recover(input);assert.equal(recovered.originalArchived,true);assert.equal(recovered.signature,null);assert.equal(recovered.reservationId,saved.row.reservationId);
 for(const value of [pending,recovered])assert(!/transactionBase64|messageBase64|walletContributions|signerInvocations/.test(JSON.stringify(value)));
 await assert.rejects(execution.execute(input),{code:'DEVNET_GENERATION_ADAPTER_UNSUPPORTED'});
 const retained=await journal.recoverOriginal(scope);assert.equal(retained.row.original.transactionBase64,bytes);assert.equal(retained.row.transport,undefined);
 const landed=f.landVault(p,bytes),final=await execution.recover(input);assert.equal(final.terminalOutcome,'succeeded');assert.equal(final.signature,landed.signature);assert(!JSON.stringify(final).includes(bytes));
 const repeated=await execution.recover(input);assert.deepEqual(repeated,final);assert.equal((await journal.readOriginal(scope)).transport,undefined,'Native observation cannot rearm physical transport.');
});
test('actual API custody client owns only redacted history and never a contribution writer',async t=>{
 const f=await custodyIsolatedNativeFixture(t),p=await f.prepare(),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),saved=await journal.reserve({request:p.request,quote:await f.quote(p)});
 await saved.archiveWriter.archive({transactionBase64:f.sign(p)});
 const client=createCustodyResidentClient({store:f.appStore,generation:f.appGeneration});t.after(async()=>{client.stop();journal.stop();await client.drain();await journal.drain();});
 assert.equal(requireOwnedCustodyResidentClient(client,{store:f.appStore,generation:f.appGeneration}),client);assert.equal(client.signContribution,undefined);assert.equal(client.recoverContribution,undefined);
 const input={reservationId:saved.row.reservationId},status=await client.readHistory(input);assert.equal(status.originalArchived,true);assert.equal(status.signature,null);assert(!/transactionBase64|messageBase64|walletContributions|signerInvocations/.test(JSON.stringify(status)));
 let network=0;t.mock.method(globalThis,'fetch',async()=>{network++;assert.fail('Missing financial handle cannot touch network.');});
 await assert.rejects(client.execute(input),{code:'CUSTODY_RESIDENT_ORIGINAL_PENDING'});assert.equal(network,0);
 await assert.rejects(client.execute({...input,transactionBase64:'caller'}),/exact custody/i);
});
test('actual dedicated resident composes identity and status surfaces without a raw signing route',async t=>{
 const f=await devnetCustodyFixture(t),service=await createCustodyResidentService({custodyResident:f.custodyOwner});t.after(async()=>{service.stop();await service.drain();});
 for(const [method,url,expected]of [['GET','/health',200],['POST','/custody/contributions/sign',404],['POST','/custody/contributions/recover',404],['POST','/identity/wallet-referrals/prepare',503]]){
  const req={method,url,headers:{},async *[Symbol.asyncIterator](){assert.fail('Missing or retired endpoint cannot consume caller bytes.');}},res={writeHead(status){this.status=status;this.headersSent=true;},end(bytes){this.value=JSON.parse(bytes);}};
  await service.handle(req,res);assert.equal(res.status,expected);assert(!JSON.stringify(res.value).includes('transactionBase64'));
 }
 service.stop();const res={writeHead(status){this.status=status;},end(){}};await service.handle({method:'GET',url:'/health'},res);assert.equal(res.status,503);
});
test('actual custody execution owns global drain during its first PostgreSQL current check',async t=>{
 const f=await devnetCustodyFixture(t),execution=await createCustodyResidentExecution({resident:f.custodyOwner});
 t.after(async()=>{execution.stop();await execution.drain();});
 const lock=await f.control.connect();await lock.query('BEGIN');await lock.query('LOCK TABLE funded_private.generation_registry IN ACCESS EXCLUSIVE MODE');
 const input={schemaVersion:1,reservationId:'b'.repeat(64)},pending=execution.recover(input);let failure,drain;void pending.catch(error=>{failure=error;});
 try{
  let blocked=false;const deadline=Date.now()+5000;
  while(Date.now()<deadline){blocked=(await f.control.query("SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND usename='isolation_writer' AND wait_event_type='Lock') AS blocked")).rows[0].blocked;if(blocked)break;await new Promise(resolve=>setTimeout(resolve,20));}
  assert(blocked,'Actual writer current-check query must wait on the controlled SQL lock.');
  assert(processLifecycle.stats().active>0,'Accepted custody work must be tracked before its first current-check await.');
  processLifecycle.sealRoots(['operation']);let drained=false;drain=processLifecycle.drain(['operation']).then(()=>{drained=true;});
  await new Promise(setImmediate);assert.equal(drained,false);
  await assert.rejects(execution.recover(input),{code:'PROCESS_ADMISSION_CLOSED'});
 }finally{await lock.query('ROLLBACK');lock.release();await pending.catch(()=>{});if(drain)await drain;}
 assert.match(failure.message,/actual private current-generation/i);
});
