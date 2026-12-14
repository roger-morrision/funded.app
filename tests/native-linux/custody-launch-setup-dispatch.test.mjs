import test from 'node:test';
import assert from 'node:assert/strict';
import {custodyLaunchSetupFixture} from '../helpers/custody-launch-setup-fixture.mjs';
import {verifyCustodyNativeQuote,requireCustodyNativeQuote,custodyHash} from '../../server/custody-native-costs.mjs';
import {createCustodyPreparationProducer} from '../../server/custody-preparation-producer.mjs';

test('fixed native dispatcher quotes only the authority-only private setup vault',async t=>{
 const f=await custodyLaunchSetupFixture(t),quote=await verifyCustodyNativeQuote({store:f.store,generation:f.generation,request:f.request});
 assert(quote,'Actual eligible private setup must reach the fixed native dispatcher.');
 const facts=requireCustodyNativeQuote(quote,{store:f.store,requestHash:custodyHash(f.request),messageHash:f.wire.messageHash});
 assert.equal(facts.maximumAuthorityDebitLamports,'6000');assert.equal(facts.maximumWalletDebitLamports,'0');
 assert.deepEqual(facts.requiredSigners,[f.request.authority]);assert.equal(facts.nativeSource.setup.setupId,f.setup.setupId);
 assert.equal(facts.activeGeneration,true);assert.equal(facts.financialAdmission,false);
 assert.deepEqual(JSON.parse(JSON.stringify(facts)),facts,'Durable native quote must round-trip without discarded fields.');
 for(const change of [r=>r.adapter.kind='reward-reserve-v1',r=>r.phase='reserve',r=>r.family='paired',r=>r.sources[0].sourceHash='0'.repeat(64),r=>r.sources[0].kind='protected-v3-launch']){
  const request=structuredClone(f.request);change(request);assert.equal(await verifyCustodyNativeQuote({store:f.store,generation:f.generation,request}),null);
 }
 await assert.rejects(f.generation.inspectSource({source:{kind:'protected-v3-launch',mint:f.request.sources[0].mint}}),/membership.*unavailable/i);
 const routerAddress=Object.entries(facts.nativeSource.rewardBefore.accounts).find(([,account])=>account!==null)[0],router=f.accounts.get(routerAddress),prior=router.lamports;
 delete router.lamports;assert.equal(await verifyCustodyNativeQuote({store:f.store,generation:f.generation,request:f.request}),null);router.lamports=prior;
});

test('private preparation selects retained native setup and retains its exact original',async t=>{
 const f=await custodyLaunchSetupFixture(t),lifetime=f.request.adapter.input;
 f.connection.getLatestBlockhashAndContext=async()=>({context:{slot:f.clock.slot+1},value:{blockhash:lifetime.blockhash,lastValidBlockHeight:lifetime.lastValidBlockHeight}});
 const producer=createCustodyPreparationProducer({custodyResident:f.custodyOwner});t.after(async()=>{producer.stop();await producer.drain();});
 const input={kind:'reward-vault',inputs:{mint:f.input.record.mint}},first=await producer.prepare(input);
 assert.deepEqual(first.walletSigners,[]);assert.equal(first.financialAdmission,false);assert.equal(first.kind,'reward-vault');
 const resolved=await producer.resolveForReservation({preparationId:first.preparationId});
 assert.equal(resolved.request.sources[0].kind,'protected-v3-launch-setup');assert.equal(resolved.request.sources[0].sourceHash,f.setup.setupId);
 assert.equal(resolved.request.transactionBase64,first.unsignedTransactionBase64);
 f.connection.getLatestBlockhashAndContext=async()=>assert.fail('Retained alias must never replace the original message.');
 assert.deepEqual(await producer.prepare(input),first);
});
