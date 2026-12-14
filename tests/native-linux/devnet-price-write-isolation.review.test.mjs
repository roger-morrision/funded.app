// Independent expected-denial probe, run only against disposable private PG.
import test from 'node:test';
import assert from 'node:assert/strict';
import {devnetPriceFixture} from '../helpers/devnet-generation-price-fixture.mjs';
import {initializeDevnetGenerationPriceResident,requireDevnetGenerationPriceResident} from '../../server/devnet-generation-price.mjs';
test('independent price owner refuses ordinary public repository writers before mutation',async t=>{
 const f=await devnetPriceFixture(t),owner=await initializeDevnetGenerationPriceResident({env:f.priceEnv});t.after(()=>owner.close());const actual=requireDevnetGenerationPriceResident(owner);
 await assert.rejects(actual.store.writeMarketActivity('independent-price-probe','devnet',{observedAt:new Date(1800000000000).toISOString()}),/PRICE|mutations|readonly/i);
});
