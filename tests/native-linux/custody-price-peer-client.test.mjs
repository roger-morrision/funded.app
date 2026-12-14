// Actual isolated primary PG and HTTP. Synthetic market/native data; no keys
// opened by either service and no physical signing or sending is exercised.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {custodyNativeAgencyMarketFixture} from '../helpers/custody-native-agency-market-fixture.mjs';
import {prepareCustodyAgencyBuyback} from '../../server/custody-native-agency-adapter.mjs';
import {verifyCustodyNativeQuote} from '../../server/custody-native-costs.mjs';
import {createCustodyReservationJournal} from '../../server/custody-reservation-journal.mjs';
import {createCustodyPricePeerClient} from '../../server/custody-price-peer-client.mjs';
import {createCustodyResidentExecution} from '../../server/custody-resident-execution.mjs';
test('primary price peer ignores HTTP success and raw wire claims until the actual private contribution is archived',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'price-peer-http-')),token='r'.repeat(48),path=join(directory,'peer');await writeFile(path,token,{mode:0o400});t.after(()=>rm(directory,{recursive:true,force:true}));
 const received=[],server=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;received.push({url:req.url,auth:req.headers.authorization,input:JSON.parse(body)});res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({retained:true,signature:'untrusted',transactionBase64:'untrusted',financialAdmission:true}));});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
 const f=await custodyNativeAgencyMarketFixture(t,{primaryPeerReferences:{FUNDED_PRICE_PEER_URL:`http://127.0.0.1:${server.address().port}`,FUNDED_PRICE_PEER_TOKEN_FILE:path}}),{request}=await prepareCustodyAgencyBuyback({context:f.context,mint:f.mint,agent:1,lookupAddress:f.lookupAddress}),quote=await verifyCustodyNativeQuote({store:f.store,generation:f.generation,request});assert(quote);
 const journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),saved=await journal.reserve({request,quote}),scope={genesisHash:request.genesisHash,authority:request.authority,reservationId:saved.row.reservationId},client=createCustodyPricePeerClient({custodyResident:f.custodyOwner}),execution=await createCustodyResidentExecution({resident:f.custodyOwner});
 t.after(async()=>{client.stop();execution.stop();journal.stop();await Promise.all([client.drain(),execution.drain(),journal.drain()]);});const input={reservationId:saved.row.reservationId,signerPublicKey:String(f.priceSigner.publicKey)};
 await assert.rejects(client.ensureContribution(input),{code:'CUSTODY_PRICE_PEER_PENDING',originalOnly:true});
 assert.deepEqual(received[0],{url:'/price/contributions/sign',auth:'Bearer '+token,input:{schemaVersion:1,...input}});assert.equal(received.length,1);
 await assert.rejects(execution.execute({schemaVersion:1,reservationId:saved.row.reservationId}),{code:'CUSTODY_PRICE_PEER_PENDING'});assert.equal(received.length,2);
 const row=await journal.readOriginal(scope);assert.equal(row.contributions?.length||0,0);assert.equal(row.signerInvocations?.length||0,0);assert.equal(row.original,undefined);assert.equal(row.transport,undefined);
});
