// Actual isolated writer/HTTP; synthetic chain effects and QA signatures only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Transaction} from '@solana/web3.js';
import {custodyIsolatedNativeFixture} from '../helpers/custody-isolated-native-fixture.mjs';
import {createCustodyPreparedExecution} from '../../server/custody-prepared-execution.mjs';
import {createCustodyReservationJournal} from '../../server/custody-reservation-journal.mjs';
test('actual private HTTP freezes intent and recovers its global original without activating a source',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'custody-private-token-')),token='d'.repeat(48),path=join(directory,'api-token');await writeFile(path,token,{mode:0o400});t.after(()=>rm(directory,{recursive:true,force:true}));
 const f=await custodyIsolatedNativeFixture(t,{residentFinancialReferences:{FUNDED_SIGNER_TOKEN_FILE:path}}),p=await f.prepare();
 f.connection.getLatestBlockhashAndContext=async()=>({context:{slot:f.clock.slot+1},value:{blockhash:p.request.adapter.input.blockhash,lastValidBlockHeight:200}});
 const service=await createCustodyPreparedExecution({custodyResident:f.custodyOwner}),server=createServer((req,res)=>{void service.handle(req,res);});server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));service.stop();await service.drain();});const endpoint=`http://127.0.0.1:${server.address().port}`;
 async function call(name,input,authorization='Bearer '+token){const response=await fetch(endpoint+'/custody/'+name,{method:'POST',headers:{authorization,'content-type':'application/json'},body:JSON.stringify(input)});return{status:response.status,data:await response.json()};}
 const input={schemaVersion:1,kind:'reward-vault',inputs:{mint:p.request.sources[0].mint}};assert.equal((await call('prepare',input,'Bearer '+'e'.repeat(48))).status,401);
 const result=await call('prepare',input);assert.equal(result.status,200);const prepared=result.data,id={schemaVersion:1,preparationId:prepared.preparationId},tx=Transaction.from(Buffer.from(prepared.unsignedTransactionBase64,'base64'));assert(tx.signatures.every(s=>s.signature===null));assert.deepEqual(prepared.walletSigners,[]);
 assert.equal((await call('submit-wallet',{...id,walletTransactionBase64:prepared.unsignedTransactionBase64})).data.status,'wallet-signature-not-required');
 const before=await call('recover',id);assert.equal(before.data.status,'prepared');assert.equal((await call('execute',id)).status,503);await assert.rejects(service.execute(id),{code:'DEVNET_GENERATION_ADAPTER_UNSUPPORTED'});
 const rows=(await f.control.query('SELECT payload FROM funded_private.custody_reservations')).rows;assert.equal(rows.length,1);const row=rows[0].payload;assert.equal(row.reservationId,before.data.reservationId);assert.equal(row.signerInvocations?.length||0,0);
 tx.sign(f.authority);const bytes=tx.serialize().toString('base64'),journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),scope={genesisHash:p.request.genesisHash,authority:p.request.authority,reservationId:row.reservationId};t.after(async()=>{journal.stop();await journal.drain();});await(await journal.captureArchiveWriter(scope)).archive({transactionBase64:bytes});
 f.landVault(p,bytes);f.connection.getLatestBlockhashAndContext=async()=>assert.fail('Recovery cannot prepare a fresh lifetime.');f.connection.getFeeForMessage=async()=>assert.fail('Recovery cannot requote.');
 const recovered=await call('recover',id);assert.equal(recovered.status,200);assert.equal(recovered.data.terminalOutcome,'succeeded');assert.equal(recovered.data.originalArchived,true);assert(!JSON.stringify(recovered.data).includes(bytes));assert(!Object.hasOwn(recovered.data,'transactionBase64'));
 const again=await call('execute',id);assert.equal(again.status,200);assert.deepEqual(again.data,recovered.data);assert.equal((await journal.readOriginal(scope)).transport,undefined);
});
