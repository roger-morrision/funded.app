// Disposable PG and SDK read fixture. These rows are visibility sentinels,
// not valid launch receipts, signing approvals or native source permits.
import test from 'node:test';
import assert from 'node:assert/strict';
import {devnetPriceFixture} from '../helpers/devnet-generation-price-fixture.mjs';
import {initializeDevnetGenerationPriceResident,requireDevnetGenerationPriceResident} from '../../server/devnet-generation-price.mjs';
import {requireOwnedPairedLaunchQuoteRepository,requirePostgresStoreIsolation} from '../../server/postgres-store.mjs';

test('actual PRICE reads omit sealed originals and mutable shadows while preserving projected launch and funding facts',async t=>{
 const f=await devnetPriceFixture(t);
 const privateNames=['walletAttributionChallenges','walletAttributionRedemptions','custodyMonetaryCaptures',
  'custodyPreparations','custodyPreparationAliases','custodyWalletPartials','launchSetupSources',
  'launchSetupServiceQuotes','launchPromotionQuotes','launchPairedQuotes'];
 const key='price-read-sentinel',secret='private-price-test-sentinel';
 const sealed=(bucket,payload)=>f.writer.query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',[bucket,key,JSON.stringify(payload)]);
 for(const name of privateNames)await sealed(name,{secret});
 await sealed('devnetGenerationLaunchPreparations',{id:key,creatorAuthorization:{secret},absence:{secret}});
 await sealed('devnetGenerationSources',{sourceHash:key,native:{slot:23,signature:key,secret},secret});
 await f.writer.query('INSERT INTO funded_private.trade_referral_scans(quote_id,payload) VALUES($1,$2::jsonb)',[key,JSON.stringify({secret})]);
 const mutable=['launches','collections','v3Settlements','v3AgencyExecutions'];
 for(const name of [...mutable,'launchServiceQuotes','appTradeReferralScans']){
  await f.app.query('INSERT INTO public.state_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',
   [name,key,JSON.stringify(mutable.includes(name)?{mint:key}:{secret})]);
 }
 // A matching projected index is insufficient. Deliberately incomplete
 // synthetic rows must fail before loading a private preparation or calling RPC.
 const mint=f.policy.generation.deployment.programId,source={kind:'protected-v3-launch',mint};
 await f.writer.query("INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES('devnetGenerationSources',$1,$2::jsonb)",
  [source.kind+':'+mint,JSON.stringify({key:source,native:{signature:key,slot:23},secret})]);
 await f.app.query("INSERT INTO public.state_entities(bucket,entity_key,payload) VALUES('launches',$1,$2::jsonb)",
  [mint,JSON.stringify({mint,marketingAgency:{version:'synthetic-untrusted'}})]);
 const owner=await initializeDevnetGenerationPriceResident({env:f.priceEnv});t.after(()=>owner.close());
 const {store,generation}=requireDevnetGenerationPriceResident(owner);
 assert.equal(requirePostgresStoreIsolation(store).component,'custody');
 assert.throws(()=>requireOwnedPairedLaunchQuoteRepository(store),/primary custody writer/);
 const state=await store.read(),app=await f.appStore.read(),primary=await f.writerStore.read();
 for(const name of privateNames){
  assert.equal(primary[name][key].secret,secret);
  assert(!Object.hasOwn(state,name),name);
 }
 assert.equal(primary.appTradeReferralScans[key].secret,secret);
 assert(!Object.hasOwn(state,'appTradeReferralScans')&&!Object.hasOwn(state,'launchServiceQuotes'));
 assert(!JSON.stringify(state).includes(secret));
 for(const name of mutable)assert.equal(state[name][key].mint,key);
 for(const name of ['devnetGenerationLaunchPreparations','devnetGenerationSources','devnetGenerations'])
  assert.deepEqual(state[name],app[name],name);
 assert.equal(state.devnetGenerationLaunchPreparations[key].id,key);
 assert.equal(state.devnetGenerationSources[key].native.signature,key);
 assert.equal(state.devnetGenerationSources[key].native.slot,23);
 await assert.rejects(generation.inspectSource({source}),/public launch projection differs/);
 assert.throws(()=>generation.requireSource({}),/unsupported/i);
 await owner.assertCurrent();f.rpc.assert();
});
