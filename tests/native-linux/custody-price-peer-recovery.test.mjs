// Actual independent/primary owners and PG/HTTP; offline QA signature only.
// The service has no physical price key and every SourcePermit stays closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {access} from 'node:fs/promises';
import {VersionedTransaction} from '@solana/web3.js';
import {custodyIndependentPriceFixture} from '../helpers/custody-price-native-fixture.mjs';
import {prepareCustodyAgencyBuyback} from '../../server/custody-native-agency-adapter.mjs';
import {verifyCustodyNativeQuote} from '../../server/custody-native-costs.mjs';
import {verifyCustodyPricePolicy} from '../../server/custody-price-policy.mjs';
import {createCustodyReservationJournal,consumeCustodySignerInvocation} from '../../server/custody-reservation-journal.mjs';
import {createCustodyPriceService} from '../../server/custody-price-service.mjs';
import {createCustodyPricePeerClient} from '../../server/custody-price-peer-client.mjs';
import {createCustodyResidentExecution} from '../../server/custody-resident-execution.mjs';
test('primary recovers an unknown price invocation through the independent peer and accepts only the late SQL archive',async t=>{
 let service,lateArchive;const paths=[],server=createServer((req,res)=>{void(async()=>{paths.push(req.url);const captured=lateArchive;lateArchive=null;if(captured)await captured();await service.handle(req,res);})().catch(()=>{res.writeHead(500);res.end();});});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
 const f=await custodyIndependentPriceFixture(t,{primaryPeerUrl:`http://127.0.0.1:${server.address().port}`}),{request}=await prepareCustodyAgencyBuyback({context:f.context,mint:f.mint,agent:1,lookupAddress:f.lookupAddress}),quote=await verifyCustodyNativeQuote({store:f.store,generation:f.generation,request});assert(quote);
 const primary=createCustodyReservationJournal({store:f.store,generation:f.generation}),saved=await primary.reserve({request,quote}),scope={genesisHash:request.genesisHash,authority:request.authority,reservationId:saved.row.reservationId},price=createCustodyReservationJournal({store:f.priceActual.store,generation:f.priceActual.generation}),publicKey=String(f.priceSigner.publicKey),policy=await verifyCustodyPricePolicy({resident:f.priceResident,...scope});assert(policy);
 const begun=await price.beginSignerInvocation({...scope,publicKey,policy});assert(begun.invocation);consumeCustodySignerInvocation(begun.invocation,{store:f.priceActual.store,publicKey,reservationId:scope.reservationId,messageHash:saved.row.messageHash});
 const partial=VersionedTransaction.deserialize(Buffer.from(request.transactionBase64,'base64'));partial.sign([f.priceSigner]);const wire=Buffer.from(partial.serialize()).toString('base64');lateArchive=()=>begun.archiveWriter.archiveContribution({publicKey,transactionBase64:wire});
 service=await createCustodyPriceService({resident:f.priceResident});const client=createCustodyPricePeerClient({custodyResident:f.custodyOwner}),execution=await createCustodyResidentExecution({resident:f.custodyOwner});t.after(async()=>{client.stop();execution.stop();service.stop();primary.stop();price.stop();await Promise.all([client.drain(),execution.drain(),service.drain(),primary.drain(),price.drain()]);});
 await client.ensureContribution({reservationId:scope.reservationId,signerPublicKey:publicKey});assert.deepEqual(paths,['/price/contributions/recover']);const retained=await primary.readOriginal(scope);assert.equal(retained.contributions.length,1);assert.equal(retained.contributions[0].transactionBase64,wire);assert.equal(retained.signerInvocations.length,1);assert.equal(retained.original,undefined);
 await client.ensureContribution({reservationId:scope.reservationId,signerPublicKey:publicKey});assert.equal(paths.length,1,'Already retained contribution cannot request another invocation.');
 await assert.rejects(execution.execute({schemaVersion:1,reservationId:scope.reservationId}),{code:'DEVNET_GENERATION_ADAPTER_UNSUPPORTED'});const after=await primary.readOriginal(scope);assert.equal(after.signerInvocations.length,1);assert.equal(after.signerInvocations[0].publicKey,publicKey);assert.equal(after.original,undefined);assert.equal(after.transport,undefined);assert.equal(paths.length,1);await assert.rejects(access(f.keyFile),{code:'ENOENT'});f.rpc.assert();assert(!f.rpc.calls.some(name=>/send|airdrop/i.test(name)));
});
