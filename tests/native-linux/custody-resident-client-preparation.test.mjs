// Actual selected app/primary SQL owners. Local HTTP and native chain are QA fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,writeFile,chmod,rm,rename,symlink,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {custodyIsolatedNativeFixture} from '../helpers/custody-isolated-native-fixture.mjs';
import {createCustodyPreparationProducer} from '../../server/custody-preparation-producer.mjs';
import {createCustodyReservationJournal} from '../../server/custody-reservation-journal.mjs';
import {createCustodyResidentClient,requireOwnedCustodyResidentClient} from '../../server/custody-resident-client.mjs';
import {custodyHash} from '../../server/custody-native-costs.mjs';

async function fixture(t){
 const directory=await mkdtemp(join(tmpdir(),'custody-app-client-')),token='a'.repeat(48),path=join(directory,'token');await writeFile(path,token,{mode:0o400});t.after(()=>rm(directory,{recursive:true,force:true}));
 const received=[],server=createServer(async(req,res)=>{try{let body='';for await(const chunk of req)body+=chunk;received.push({url:req.url,authorization:req.headers.authorization,input:JSON.parse(body)});const value=await state.reply(req.url);res.writeHead(state.status,{'content-type':'application/json'});res.end(typeof value==='string'?value:JSON.stringify(value));}catch{res.writeHead(500);res.end('{}');}}),state={status:200,reply:async()=>assert.fail('Unexpected fixture HTTP')};server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const f=await custodyIsolatedNativeFixture(t,{selectedAppReferences:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:`http://127.0.0.1:${server.address().port}`,FUNDED_SIGNER_TOKEN_FILE:path}}),original=await f.prepare();f.connection.getLatestBlockhashAndContext=async()=>({context:{slot:f.clock.slot+1},value:{blockhash:original.request.adapter.input.blockhash,lastValidBlockHeight:200}});
 const producer=createCustodyPreparationProducer({custodyResident:f.custodyOwner}),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),clients=[],input={kind:'reward-vault',inputs:{mint:original.request.sources[0].mint}},canonical=await producer.prepare(input),client=makeClient();
 function makeClient(){const value=createCustodyResidentClient({store:f.appStore,generation:f.appGeneration});clients.push(value);return value;}
 state.reply=async url=>{if(url==='/custody/prepare')return producer.prepare(input);return{financialAdmission:true,transactionBase64:'untrusted remote wire',status:'succeeded'};};
 t.after(async()=>{producer.stop();journal.stop();for(const value of clients)value.stop();await Promise.all([producer.drain(),journal.drain(),...clients.map(value=>value.drain())]);});
 return{...f,client,makeClient,producer,journal,input,canonical,received,state,path,token};
}
const pending=error=>error?.code==='CUSTODY_RESIDENT_ORIGINAL_PENDING'&&error.originalOnly===true;
test('actual selected app prepares canonical public facts and uses only retained IDs plus SQL status',async t=>{
 const f=await fixture(t);assert.equal(typeof f.client.prepare,'function');assert.equal(requireOwnedCustodyResidentClient(f.client,{store:f.appStore,generation:f.appGeneration}),f.client);
 const publicData=await f.client.prepare(f.input);assert.deepEqual(publicData,f.canonical);assert.equal(publicData.financialAdmission,false);assert.deepEqual(f.received[0],{url:'/custody/prepare',authorization:'Bearer '+f.token,input:{schemaVersion:1,...f.input}});
 const preparationId=publicData.preparationId,reservationId=custodyHash({domain:'custody-original-v1',genesisHash:f.policy.generation.genesisHash,authority:f.policy.generation.deployment.authority,messageHash:publicData.messageHash});publicData.messageHash='0'.repeat(64);publicData.walletSigners.push('untrusted');
 f.state.reply=async url=>{if(url==='/custody/execute'){const resolved=await f.producer.resolveForReservation({preparationId});await f.journal.reserve(resolved);}return{transactionBase64:'untrusted',signature:'untrusted',financialAdmission:true};};
 const result=await f.client.executePrepared({preparationId});assert.equal(result.reservationId,reservationId);assert.equal(result.messageHash,f.canonical.messageHash);assert.equal(result.originalArchived,false);assert.equal(result.financialAdmission,false);assert.equal(result.transactionBase64,undefined);assert.equal(result.signature,null);
 assert.deepEqual(f.received[1].input,{schemaVersion:1,preparationId});assert.deepEqual(await f.client.recoverPrepared({preparationId}),result);assert.deepEqual(f.received[2],{url:'/custody/recover',authorization:'Bearer '+f.token,input:{schemaVersion:1,preparationId}});
 assert.deepEqual(await f.client.readHistory({reservationId}),result);assert.deepEqual(await f.client.execute({reservationId}),result);assert.deepEqual(await f.client.recover({reservationId}),result);assert.deepEqual(f.received.slice(3).map(value=>value.input),[{schemaVersion:1,reservationId},{schemaVersion:1,reservationId}]);
 await assert.rejects(f.client.executePrepared({preparationId,reservationId}),/exact/i);await assert.rejects(f.client.prepare({...f.input,transactionBase64:'caller'}),/exact/i);
});
test('restart rehydrates the exact alias and recovery-only facts never regain unsigned availability',async t=>{
 const f=await fixture(t),first=await f.client.prepare(f.input),reopened=f.makeClient();await assert.rejects(reopened.executePrepared({preparationId:first.preparationId}),/retained|prepared/i);assert.equal(f.received.length,1);
 assert.deepEqual(await reopened.prepare(f.input),first);const fee=f.connection.getFeeForMessage;f.connection.getFeeForMessage=async()=>{throw Error('Synthetic native quote unavailable');};const recovery=await reopened.prepare(f.input);assert.equal(recovery.preparationId,first.preparationId);assert.equal(recovery.status,'recovery-only');assert.equal(recovery.unsignedTransactionBase64,undefined);f.connection.getFeeForMessage=fee;assert.deepEqual(await reopened.prepare(f.input),recovery,'A restored quote cannot upgrade a locally retained recovery-only preparation.');
 const count=f.received.length;await assert.rejects(reopened.executePrepared({preparationId:first.preparationId}),pending);assert.equal(f.received.length,count);const status=await reopened.recoverPrepared({preparationId:first.preparationId});assert.equal(status.status,'prepared');assert.equal(status.originalOnly,true);assert.equal(status.reservationId,custodyHash({domain:'custody-original-v1',genesisHash:f.policy.generation.genesisHash,authority:f.policy.generation.deployment.authority,messageHash:first.messageHash}));assert.equal(status.unsignedTransactionBase64,undefined);
});
test('invalid extra signed oversized or changed remote preparation facts are never retained',async t=>{
 const f=await fixture(t),invalid=[{...f.canonical,transactionBase64:'raw-custody'},{...f.canonical,financialAdmission:true},{...f.canonical,unsignedTransactionBase64:'AA=='},{...f.canonical,messageHash:'0'.repeat(64)},' '.repeat(9000)];
 const signed=f.sign({request:{transactionBase64:f.canonical.unsignedTransactionBase64}});invalid.push({...f.canonical,unsignedTransactionBase64:signed});
 for(const value of invalid){f.state.reply=async()=>value;await assert.rejects(f.client.prepare(f.input),pending);const count=f.received.length;await assert.rejects(f.client.executePrepared({preparationId:f.canonical.preparationId}),/retained|prepared/i);assert.equal(f.received.length,count);}
 f.state.reply=async()=>f.canonical;await f.client.prepare(f.input);f.state.reply=async()=>({...f.canonical,preparationId:'c'.repeat(64)});await assert.rejects(f.client.prepare(f.input),pending);const count=f.received.length;await assert.rejects(f.client.executePrepared({preparationId:'c'.repeat(64)}),/retained|prepared/i);assert.equal(f.received.length,count);
 await assert.rejects(f.client.executePrepared({preparationId:f.canonical.preparationId}),pending,'Remote success without the actual SQL reservation cannot become an accepted status.');
});
test('actual app role, private token FILE and pinned release are checked before preparation HTTP',async t=>{
 const f=await fixture(t);assert.throws(()=>createCustodyResidentClient({store:f.store,generation:f.generation}),/app|reader/i);
 await chmod(f.path,0o644);await assert.rejects(f.client.prepare(f.input),pending);assert.equal(f.received.length,0);await chmod(f.path,0o400);
 f.appEnv.FUNDED_SIGNER_URL='http://changed.invalid';await assert.rejects(f.client.prepare(f.input),pending);assert.equal(f.received.length,0);
});
test('reservation execute and recover reject public-mode or symlink token FILEs and retain actual SQL status',async t=>{
 const f=await fixture(t),resolved=await f.producer.resolveForReservation({preparationId:f.canonical.preparationId}),saved=await f.journal.reserve(resolved),input={reservationId:saved.row.reservationId},record=await f.client.readHistory(input);
 const check=error=>pending(error)&&error.record?.reservationId===record.reservationId&&error.record?.messageHash===record.messageHash&&error.record?.originalArchived===false&&error.record?.financialAdmission===false;
 await chmod(f.path,0o644);await assert.rejects(f.client.prepare(f.input),pending);for(const method of ['execute','recover'])await assert.rejects(f.client[method](input),check,method);assert.equal(f.received.length,0);await chmod(f.path,0o400);
 const original=f.path+'-original';await rename(f.path,original);await symlink(original,f.path);
 try{await assert.rejects(f.client.prepare(f.input),pending);for(const method of ['execute','recover'])await assert.rejects(f.client[method](input),check,method);assert.equal(f.received.length,0);assert.deepEqual(await f.client.readHistory(input),record);}finally{await unlink(f.path);await rename(original,f.path);}
});
test('selected app stop joins an accepted HTTP preparation and refuses its late response',async t=>{
 const f=await fixture(t),entered=Promise.withResolvers(),release=Promise.withResolvers();f.state.reply=async()=>{entered.resolve();await release.promise;return f.canonical;};
 const work=f.client.prepare(f.input);void work.catch(()=>{});await entered.promise;f.client.stop();let drained=false;const draining=f.client.drain().then(()=>{drained=true;});await new Promise(setImmediate);assert.equal(drained,false);release.resolve();await assert.rejects(work,pending);await draining;assert.equal(drained,true);await assert.rejects(f.client.prepare(f.input),/stopped/i);
});
