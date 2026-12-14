import test from 'node:test';import assert from 'node:assert/strict';
test('fixed developer release quotes actual native lock fee rent and exact strict policy',async()=>{
 const {custodyNativeDeveloperFixture}=await import('./helpers/custody-native-developer-fixture.mjs');
 const {verifyCustodyDeveloperQuote}=await import('../server/custody-native-developer-adapter.mjs');const {decodeCustodyWire}=await import('../server/custody-native-costs.mjs');
 const f=custodyNativeDeveloperFixture(),native=await verifyCustodyDeveloperQuote({context:{connection:f.connection,generation:null},request:f.request,wire:decodeCustodyWire(f.request.transactionBase64)});
 assert.equal(native.quote.maximumAuthorityDebitLamports,'6512');assert.equal(native.policy.authorityFloorComparison,'gt');assert.equal(native.policy.developerRollingCapLamports,'20000000');
 for(const change of ['fee','lock','custody','clock','code','message']){const bad=custodyNativeDeveloperFixture();bad.mutate(change);await assert.rejects(verifyCustodyDeveloperQuote({context:{connection:bad.connection,generation:null},request:bad.request,wire:decodeCustodyWire(bad.request.transactionBase64)}),undefined,change);}
});
