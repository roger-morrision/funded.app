import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {Keypair} from '@solana/web3.js';
import {devnetPriceFixture} from '../helpers/devnet-generation-price-fixture.mjs';
import {initializeDevnetGenerationPriceResident,requireDevnetGenerationPriceResident} from '../../server/devnet-generation-price.mjs';
import {requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import {requireDevnetGenerationResident} from '../../server/devnet-generation-resident.mjs';
import {getDevnetGenerationAdmission,requireDevnetGenerationAdmission} from '../../server/devnet-generation-admission.mjs';
import {requireOwnedCustodyReservationRepository,requireOwnedWalletReferralIdentityRepository,requireOwnedPairedClaimRepository,requireOwnedCustodyPreparationRepository,inspectPostgresStoreIdentity} from '../../server/postgres-store.mjs';
const key=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey);
test('actual PRICE owner uses distinct opaque component and same isolated writer without loading key or peer token',async t=>{
 const f=await devnetPriceFixture(t),before=getDevnetGenerationAdmission(),owner=await initializeDevnetGenerationPriceResident({env:f.priceEnv});t.after(()=>owner.close());const actual=requireDevnetGenerationPriceResident(owner);assert.equal(await owner.assertCurrent(),true);assert.equal(getDevnetGenerationAdmission(),before);assert.throws(()=>requireDevnetGenerationCustodyResident(owner),/actual/i);assert.throws(()=>requireDevnetGenerationResident(owner),/actual/i);assert.throws(()=>requireDevnetGenerationPriceResident(f.custodyOwner),/actual/i);assert.throws(()=>requireDevnetGenerationPriceResident({...owner}),/actual/i);
 const identity=await inspectPostgresStoreIdentity(actual.store);assert.equal(identity.databaseRole,f.policy.generation.storage.isolation.custodyWriterRole);assert.equal(identity.databaseServerIdentitySha256,f.policy.generation.storage.databaseServerIdentitySha256);assert(requireOwnedCustodyReservationRepository(actual.store));for(const resolver of [requireOwnedWalletReferralIdentityRepository,requireOwnedPairedClaimRepository,requireOwnedCustodyPreparationRepository])assert.throws(()=>resolver(actual.store),/actual/i);
 let callbacks=0;await assert.rejects(actual.store.update(()=>{callbacks++;}),/PRICE|mutations/i);assert.equal(callbacks,0);for(const operation of ['requireSource','requireRegistrationSetup'])assert.throws(()=>actual.generation[operation]({}),/unsupported/i);assert.equal(owner.publicDescriptor().signingAllowed,false);assert.equal(owner.publicDescriptor().transportAllowed,false);assert(!f.rpc.calls.some(name=>/send|sign|airdrop|simulate/i.test(name)));f.rpc.assert();
});
test('actual PRICE bootstrap refuses mismatched activated native signer',async t=>{
 const f=await devnetPriceFixture(t,{nativeSigner:key(56)});await assert.rejects(initializeDevnetGenerationPriceResident({env:f.priceEnv}),/PRICE.*unavailable/i);assert.equal(getDevnetGenerationAdmission(),f.appGeneration);f.rpc.assert();
});
test('actual PRICE component requires pinned readonly public policy before private role creation',async t=>{
 const f=await devnetPriceFixture(t,{readonly:false});await assert.rejects(initializeDevnetGenerationPriceResident({env:f.priceEnv}),/PRICE.*unavailable/i);f.rpc.assert();
});
test('actual PRICE component without approved release pin stays unavailable',async t=>{
 const f=await devnetPriceFixture(t,{withPricePin:false});await assert.rejects(initializeDevnetGenerationPriceResident({env:f.priceEnv}),/PRICE.*unavailable/i);f.rpc.assert();
});
test('actual PRICE current check rechecks FILE and native role after awaited reads',async t=>{
 const f=await devnetPriceFixture(t),owner=await initializeDevnetGenerationPriceResident({env:f.priceEnv});t.after(()=>owner.close());const actual=requireDevnetGenerationPriceResident(owner),gate=f.rpc.holdNextAccountRead(),pending=owner.assertCurrent();await gate.entered;try{const file=JSON.parse(await (await import('node:fs/promises')).readFile(f.priceEnv.AUTOMATIC_REWARD_STORE_PATH,'utf8'));delete file.devnetGeneration;await writeFile(f.priceEnv.AUTOMATIC_REWARD_STORE_PATH,JSON.stringify(file));}finally{gate.release();}await assert.rejects(pending,/FILE|marker|namespace/i);assert.equal(getDevnetGenerationAdmission(),f.appGeneration);assert.equal(requireDevnetGenerationAdmission(actual.generation).context.priceBootstrap!==undefined,true);f.rpc.assert();
});

test('actual PRICE owner refuses public role collision with primary authority before credential or key use',async t=>{
 const f=await devnetPriceFixture(t,{signer:key(12)});await assert.rejects(initializeDevnetGenerationPriceResident({env:f.priceEnv}),/PRICE.*unavailable/i);assert.equal(getDevnetGenerationAdmission(),f.appGeneration);f.rpc.assert();
});

test('actual PRICE public store exposes only fixed readonly methods and refuses every generic writer before arguments',async t=>{
 const f=await devnetPriceFixture(t),owner=await initializeDevnetGenerationPriceResident({env:f.priceEnv});t.after(()=>owner.close());const {store}=requireDevnetGenerationPriceResident(owner);assert.equal(typeof store.writeMarketActivity,'function');await assert.rejects(store.writeMarketActivity(key(55),'devnet',{observedAt:new Date().toISOString()}),/PRICE|readonly/i);
 let reads=0;const argument=new Proxy({}, {get(){reads++;throw Error('PUBLIC WRITER ARGUMENT READ');}});for(const[name,method]of Object.entries(store))if(typeof method==='function'&&!['read','readMetadata','health','close'].includes(name))await assert.rejects(method(argument,argument,argument),/PRICE|readonly/i,name);assert.equal(reads,0);assert.equal(await store.health(),true);assert(await store.read());assert.equal(await store.readMetadata(key(55)),null);assert(requireOwnedCustodyReservationRepository(store));f.rpc.assert();
});
