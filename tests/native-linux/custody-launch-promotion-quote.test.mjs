// Actual isolated PostgreSQL/root-RO quote provenance, over fixed synthetic
// SDK-codec accountsMap RPC + HTTP. No native execution or live price claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {bondingCurvePda} from '@pump-fun/pump-sdk';
import {custodyPromotionQuoteNativeFixture,promotionQuoteFixtureKey as key} from '../helpers/custody-promotion-quote-native-fixture.mjs';
import {createCustodyLaunchPromotionQuoteProducer} from '../../server/custody-launch-promotion-quote.mjs';
import {requireLaunchPromotionQuoteSnapshot} from '../../server/postgres/launch-promotion-quotes.mjs';
import {allocationAuditHash as hash} from '../../server/allocation-audit-hash.mjs';
import {richAssetsAddress} from '../../rich-assets.js';

test('actual private promotion SQL keeps one original per mint payer across concurrent capture changed tier and caller response loss over synthetic curve RPC',async t=>{
 const f=await custodyPromotionQuoteNativeFixture(t),before=f.checksum(),records=await Promise.all(Array.from({length:3},()=>f.producer.issue(f.input))),record=records[0];
 for(const row of records)assert.deepEqual(row,record);assert.equal((await f.rows()).length,1);
 assert.equal(record.quote.market,'pump-curve');assert.equal(record.quote.pool,null);assert.equal(record.quote.bondingCurve,String(bondingCurvePda(f.richMint)));
 const scope={binding:record.binding,...f.input,quoteId:record.id},read=await f.repository.read(scope),saved=requireLaunchPromotionQuoteSnapshot(read.receipt,f.repository);
 assert.deepEqual(saved.row,record);assert(saved.databaseNow>=Date.parse(record.quote.createdAt));assert.equal(Date.parse(record.quote.expiresAt)-Date.parse(record.quote.createdAt),600000);
 assert.equal(record.nativeQuote.tokenProgram,String(TOKEN_PROGRAM_ID));assert.equal(record.nativeQuote.tokenDecimals,6);
 assert.equal(BigInt(record.nativeQuote.burnBaseUnits),BigInt(record.quote.amountTokens)*1000000n);assert.equal(record.pricingEvidence.solUsd.source,'coingecko');
 assert.throws(()=>requireLaunchPromotionQuoteSnapshot({...read.receipt},f.repository),/actual|private|receipt/i);
 const requests=f.http.requests.length;f.http.priceUsd=0;
 await assert.rejects(f.producer.issue(f.input).then(()=>{throw Error('SYNTHETIC CALLER RESPONSE LOST AFTER ACKNOWLEDGED ISSUE');}),/CALLER RESPONSE LOST/);
 assert.deepEqual(await f.producer.issue(f.input),record);assert.equal(f.http.requests.length,requests);
 await assert.rejects(f.producer.issue({...f.input,tier:'premier'}),/tier|original|replacement/i);
 assert.deepEqual((await f.rows())[0].payload,record);assert.equal(f.checksum(),before);assert.equal(f.bank.sends,0);
});

test('actual private promotion SQL captures SDK-coded canonical completed-curve AMM effective reserves without native execution',async t=>{
 const f=await custodyPromotionQuoteNativeFixture(t,{market:'pump-swap'}),record=await f.producer.issue(f.input);
 assert.equal(record.quote.market,'pump-swap');assert.equal(record.quote.pool,String(f.pool));assert.equal(record.quote.bondingCurve,String(bondingCurvePda(f.richMint)));
 assert.equal(record.pricingEvidence.finalizedMarket.virtualQuoteReserve,'2000000000');assert.equal(record.pricingEvidence.finalizedMarket.spotPriceSol,0.000012);
 assert.equal(record.quote.tokenPriceUsd,record.pricingEvidence.finalizedMarket.spotPriceSol*100);
 assert.equal((await f.rows()).length,1);assert.equal(f.bank.sends,0);
});

test('actual private promotion SQL refuses synthetic RICH decimals balance revision and stale fixed-provider capture before inserting an original',async t=>{
 const f=await custodyPromotionQuoteNativeFixture(t),mint=f.accounts.get(String(f.richMint)),ata=f.accounts.get(String(f.payerAta)),assets=f.accounts.get(String(richAssetsAddress(f.policy.generation.deployment.programId)));
 const originalMint=Buffer.from(mint.data),originalAta=Buffer.from(ata.data),originalAssets=Buffer.from(assets.data);
 mint.data[44]=19;await assert.rejects(f.producer.issue(f.input),/decimals|initialized|mint/i);mint.data=Buffer.from(originalMint);
 ata.data.writeBigUInt64LE(0n,64);await assert.rejects(f.producer.issue(f.input),/balance|cover/i);ata.data=Buffer.from(originalAta);
 assets.data.writeBigUInt64LE(10n,104);await assert.rejects(f.producer.issue(f.input),/revision|pin|policy|configuration/i);assets.data=Buffer.from(originalAssets);
 const now=Date.now();t.mock.method(Date,'now',()=>now-180000);
 const stale=createCustodyLaunchPromotionQuoteProducer({custodyResident:f.custodyOwner});
 await assert.rejects(stale.issue(f.input),/expired|freshness|capture/i);await stale.drain();
 assert.deepEqual(await f.rows(),[]);assert.equal(f.bank.sends,0);
});

test('actual private promotion SQL retains an explicitly operator-seeded expired negative fixture without refreshing or deleting it',async t=>{
 const f=await custodyPromotionQuoteNativeFixture(t),original=await f.producer.issue(f.input),expired=structuredClone(original),input={...f.input,mint:String(key(80))},created=Date.parse(original.quote.createdAt)-700000;
 // Deliberate test-operator insertion exercises REFUSAL only. It does not prove
 // that this expired row was ever issued by the production-owned producer.
 expired.id=`launch_tier_${created}_fedcba9876543210`;Object.assign(expired.quote,{id:expired.id,mint:input.mint,createdAt:new Date(created).toISOString(),expiresAt:new Date(created+600000).toISOString()});
 expired.pricingEvidence.blockTime=Math.floor(created/1000);expired.pricingEvidence.solUsd.fetchedAt=new Date(created).toISOString();
 const {hash:ignored,...evidence}=expired.pricingEvidence;expired.pricingEvidence.hash=hash(evidence);
 const entityKey=expired.binding.generationIdentityDigest+':'+hash({domain:'private-launch-promotion-quote-v1',mint:input.mint,payer:input.payer});
 await f.control.query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',['launchPromotionQuotes',entityKey,JSON.stringify(expired)]);
 const before=await f.rows(),requests=f.http.requests.length;
 await assert.rejects(f.producer.inspect({quoteId:expired.id,...input}),/expired|lifetime|current time/i);
 await assert.rejects(f.producer.issue(input),/expired|lifetime|current time/i);
 assert.deepEqual(await f.rows(),before);assert.equal(f.http.requests.length,requests);assert.equal(f.bank.sends,0);
});
