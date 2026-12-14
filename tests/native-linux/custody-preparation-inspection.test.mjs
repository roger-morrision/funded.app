// Actual isolated SQL/HTTP owners; synthetic native bank and no signing/sending.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {custodyIsolatedNativeFixture} from '../helpers/custody-isolated-native-fixture.mjs';
import {createCustodyPreparationProducer} from '../../server/custody-preparation-producer.mjs';
import {createCustodyPreparedExecution} from '../../server/custody-prepared-execution.mjs';
import {createCustodyResidentClient} from '../../server/custody-resident-client.mjs';

async function fixture(t){
 const directory=await mkdtemp(join(tmpdir(),'custody-inspection-')),token='7'.repeat(48),path=join(directory,'token');await writeFile(path,token,{mode:0o400});t.after(()=>rm(directory,{recursive:true,force:true}));
 let service;const requests=[],server=createServer((req,res)=>{requests.push(req.url);void service.handle(req,res);});server.listen(0,'127.0.0.1');await once(server,'listening');
 const url=`http://127.0.0.1:${server.address().port}`,f=await custodyIsolatedNativeFixture(t,{residentFinancialReferences:{FUNDED_SIGNER_TOKEN_FILE:path},selectedAppReferences:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:url,FUNDED_SIGNER_TOKEN_FILE:path}}),basis=await f.prepare(),input={kind:'reward-vault',inputs:{mint:basis.request.sources[0].mint}},calls={latest:0};
 f.connection.getLatestBlockhashAndContext=async()=>{calls.latest++;return{context:{slot:f.clock.slot+1},value:{blockhash:basis.request.adapter.input.blockhash,lastValidBlockHeight:200}};};
 service=await createCustodyPreparedExecution({custodyResident:f.custodyOwner});const producer=createCustodyPreparationProducer({custodyResident:f.custodyOwner}),clients=[];
 const makeClient=()=>{const value=createCustodyResidentClient({store:f.appStore,generation:f.appGeneration});clients.push(value);return value;};
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));service.stop();producer.stop();for(const client of clients)client.stop();await Promise.all([service.drain(),producer.drain(),...clients.map(client=>client.drain())]);});
 const count=async()=>Number((await f.control.query("SELECT count(*) AS n FROM funded_private.sealed_entities WHERE bucket='custodyPreparations'")).rows[0].n);
 async function call(value,authorization='Bearer '+token){const response=await fetch(url+'/custody/inspect-preparation',{method:'POST',headers:{authorization,'content-type':'application/json'},body:JSON.stringify(value)});return{status:response.status,data:await response.json()};}
 return{...f,input,calls,producer,service,requests,makeClient,count,call};
}

test('owned preparation inspection cannot create an original or a replacement lifetime',async t=>{
 const f=await fixture(t);assert.equal(await f.count(),0);
 assert.equal(await f.producer.inspectPreparation(f.input),null);assert.equal(await f.count(),0);assert.equal(f.calls.latest,0);
 const original=await f.producer.prepare(f.input);assert.equal(await f.count(),1);assert.equal(f.calls.latest,1);
 assert.deepEqual(await f.producer.inspectPreparation(f.input),original);
 f.connection.isBlockhashValid=async()=>({context:{slot:f.clock.slot+1},value:false});const saved=await f.producer.inspectPreparation(f.input);
 assert.equal(saved.preparationId,original.preparationId);assert.equal(saved.status,'recovery-only');assert.equal(saved.originalOnly,true);assert.equal(saved.unsignedTransactionBase64,undefined);
 assert.equal(await f.count(),1);assert.equal(f.calls.latest,1);
});

test('private authenticated inspection returns only existing canonical public preparation facts',async t=>{
 const f=await fixture(t),payload={schemaVersion:1,...f.input};
 assert.equal((await f.call(payload,'Bearer '+'8'.repeat(48))).status,401);
 assert.deepEqual(await f.call(payload),{status:200,data:{schemaVersion:1,preparation:null}});assert.equal(await f.count(),0);
 const original=await f.service.prepare(payload),found=await f.call(payload);assert.deepEqual(found,{status:200,data:{schemaVersion:1,preparation:original}});
 assert.equal((await f.call({...payload,transactionBase64:'caller'})).status,503);assert.equal(await f.count(),1);assert.equal(f.calls.latest,1);
});

test('selected client rehydrates only an existing alias and never creates work on recovery lookup',async t=>{
 const f=await fixture(t),client=f.makeClient();assert.equal(await client.inspectPreparation(f.input),null);assert.equal(await f.count(),0);assert.equal(f.calls.latest,0);
 const original=await f.service.prepare({schemaVersion:1,...f.input}),reopened=f.makeClient();assert.deepEqual(await reopened.inspectPreparation(f.input),original);
 const recovered=await reopened.recoverPrepared({preparationId:original.preparationId});assert.equal(recovered.status,'prepared');assert.equal(recovered.originalOnly,true);assert.equal(recovered.financialAdmission,false);
 assert.equal(await f.count(),1);assert.equal(f.calls.latest,1);assert(!f.requests.includes('/custody/prepare'));
 f.connection.isBlockhashValid=async()=>({context:{slot:f.clock.slot+1},value:false});assert.equal((await reopened.inspectPreparation(f.input)).status,'recovery-only');
 await assert.rejects(reopened.executePrepared({preparationId:original.preparationId}),{code:'CUSTODY_RESIDENT_ORIGINAL_PENDING'});assert(!f.requests.includes('/custody/execute'));
});
