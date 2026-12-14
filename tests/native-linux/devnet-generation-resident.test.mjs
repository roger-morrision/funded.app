// Actual owned PG/FILE/root readonly policy; native RPC data is synthetic
// engineering evidence. No keys, signing, live RPC or financial admission.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {readFile,writeFile} from 'node:fs/promises';
import {generationSourceFixture,sourceKey} from '../helpers/devnet-generation-source-fixture.mjs';
import {initializeDevnetGenerationResident,requireDevnetGenerationResident} from '../../server/devnet-generation-resident.mjs';
import {getDevnetGenerationAdmission,requireDevnetGenerationSourcePermit,requireDevnetGenerationAdmission,initializeDevnetGeneration} from '../../server/devnet-generation-admission.mjs';
import {readDevnetGenerationMarker,admitDevnetGenerationRelease,provisionDevnetGenerationMarkers} from '../../server/devnet-generation-registry.mjs';
import {createPostgresStore,requirePostgresStoreIdentity} from '../../server/postgres-store.mjs';
import {devnetGenerationConfigurationDigest,validateDevnetGenerationSelection} from '../../server/devnet-generation-policy.mjs';
const profile=f=>({...f.env,FUNDED_DEVNET_GENERATION_RESIDENT:'true',FUNDED_DEVNET_RESET_PREVIEW:'false',SOLANA_KEEPER_SECRET_KEY_FILE:'/tmp/pgsocket',FUNDED_SIGNER_TOKEN_FILE:'/tmp/pgsocket'});
async function fixture(t,{admit=true}={}){const f=await generationSourceFixture(t),release=await f.nextRelease({residentEnv:profile(f),admit});return {...f,release,store:release.appStore,generation:release.appGeneration,env:release.residentEnv,sourceStore:release.store,sourceGeneration:release.generation,options:{...release,store:release.appStore,env:release.residentEnv}};}

test('actual Linux process environment shape is accepted as primitive configuration without a generation grant',()=>{
 assert.equal(process.platform,'linux');assert.equal(validateDevnetGenerationSelection(process.env),false);assert.equal(typeof devnetGenerationConfigurationDigest(process.env),'string');assert.equal(Object.getOwnPropertySymbols(process.env).length,0);
});

test('actual resident bootstrap shares the already-current compatible generation without keys or replacing app ownership',async t=>{
 const f=await fixture(t),before=await readDevnetGenerationMarker(f.store),owner=await initializeDevnetGenerationResident({policy:f.release.policy,env:f.release.residentEnv,store:f.store,rewardStore:f.rewardStore,connection:f.connection}),actual=requireDevnetGenerationResident(owner);
 assert.equal(actual.store,f.store);assert.equal(actual.rewardStore,f.rewardStore);assert.equal(getDevnetGenerationAdmission(),f.release.appGeneration);assert.equal(owner.publicDescriptor().component,'resident');assert.equal(owner.publicDescriptor().signingAllowed,false);assert.equal(owner.publicDescriptor().financialAdmission,false);assert.deepEqual(await readDevnetGenerationMarker(f.store),before);await owner.assertCurrent();
 assert.throws(()=>actual.generation.requireSource({operation:'custody-sign',reservationId:'readonly-label'}),/unsupported/);assert.throws(()=>requireDevnetGenerationSourcePermit(owner),error=>error.status===503);
 const context=requireDevnetGenerationAdmission(actual.generation).context;await assert.rejects(admitDevnetGenerationRelease(context),/Resident.*advance/);await assert.rejects(provisionDevnetGenerationMarkers({...context}),/Resident.*provision/);await assert.rejects(provisionDevnetGenerationMarkers(Object.create(context)),/Generation runtime cannot provision operator-owned markers/);assert.deepEqual(await readDevnetGenerationMarker(f.store),before);
});
test('resident cannot initialize missing generation markers or advance an unadmitted runtime release',async t=>{
 const f=await fixture(t,{admit:false}),before=await readDevnetGenerationMarker(f.store);assert.equal(before.active.releases.length,1);
 const options={policy:f.release.policy,env:f.release.residentEnv,store:f.store,rewardStore:f.rewardStore,connection:f.connection};await assert.rejects(initializeDevnetGenerationResident(options),/superseded/);assert.deepEqual(await readDevnetGenerationMarker(f.store),before);
 await f.control.query('DELETE FROM funded_private.generation_registry');await assert.rejects(initializeDevnetGenerationResident(options),/marker|missing/);assert.deepEqual(await readDevnetGenerationMarker(f.store),{});
});
test('resident missing or changed component configuration refuses before caller store and native getters',async t=>{
 const f=await generationSourceFixture(t);let touched=0;const options={policy:f.policy,env:profile(f),get store(){touched++;throw Error('STORE TOUCHED');},get rewardStore(){touched++;throw Error('FILE TOUCHED');},get connection(){touched++;throw Error('RPC TOUCHED');}};await assert.rejects(initializeDevnetGenerationResident(options),/configuration mismatch/);assert.equal(touched,0);
 const release=await f.nextRelease({residentEnv:profile(f)});options.policy=release.policy;options.env={...release.residentEnv,SOLANA_KEEPER_SECRET_KEY_FILE:'/other-reference'};await assert.rejects(initializeDevnetGenerationResident(options),/configuration mismatch/);assert.equal(touched,0);
});
test('resident refuses fake stores and real FILE method changes during native await before returning an owner',async t=>{
 const f=await fixture(t),options={policy:f.release.policy,env:f.release.residentEnv,store:{databaseUrl:f.env.DATABASE_URL},rewardStore:f.rewardStore,connection:f.connection};await assert.rejects(initializeDevnetGenerationResident(options),/owned/);options.store=f.store;
 const read=f.rewardStore.read,native=f.connection.getMultipleAccountsInfoAndContext;f.connection.getMultipleAccountsInfoAndContext=async(...args)=>{const result=await native(...args);f.rewardStore.read=async()=>({});return result;};try{await assert.rejects(initializeDevnetGenerationResident(options),/method changed|repository/);}finally{f.rewardStore.read=read;f.connection.getMultipleAccountsInfoAndContext=native;}
});
test('resident native bootstrap rechecks the exact component pin after RPC awaits',async t=>{
 const f=await fixture(t),options={policy:f.release.policy,env:f.release.residentEnv,store:f.store,rewardStore:f.rewardStore,connection:f.connection},native=f.connection.getMultipleAccountsInfoAndContext;f.connection.getMultipleAccountsInfoAndContext=async(...args)=>{const result=await native(...args);f.release.residentEnv.FUNDED_BUILD_ID='e'.repeat(40);return result;};await assert.rejects(initializeDevnetGenerationResident(options),/configuration mismatch/);
});
test('resident current checks revalidate component configuration after real PostgreSQL COMMIT acknowledgement',async t=>{
 const f=await fixture(t),connect=pg.Pool.prototype.connect,seen=new WeakSet();let armed=false;
 const wrap=client=>{if(!seen.has(client)){seen.add(client);const query=client.query.bind(client);client.query=(...args)=>{const result=query(...args);return armed&&args[0]==='COMMIT'?Promise.resolve(result).then(ack=>{armed=false;f.release.residentEnv.FUNDED_BUILD_ID='e'.repeat(40);return ack;}):result;};}return client;};
 pg.Pool.prototype.connect=function(...args){const callback=args.at(-1);return typeof callback==='function'?connect.call(this,(error,client,release)=>callback(error,error?client:wrap(client),release)):connect.call(this).then(wrap);};const store=createPostgresStore(f.env.DATABASE_URL,{policy:f.release.policy,env:f.release.residentEnv});t.after(()=>store.close());try{const owner=await initializeDevnetGenerationResident({policy:f.release.policy,env:f.release.residentEnv,store,rewardStore:f.rewardStore,connection:f.connection});armed=true;await assert.rejects(owner.assertCurrent(),/configuration mismatch/);}finally{pg.Pool.prototype.connect=connect;}
});
test('resident cannot accept a wiped FILE marker or changed PostgreSQL method and closed owner',async t=>{
 const f=await fixture(t),owner=await initializeDevnetGenerationResident({policy:f.release.policy,env:f.release.residentEnv,store:f.store,rewardStore:f.rewardStore,connection:f.connection}),read=f.store.read;f.store.read=async()=>({});try{await assert.rejects(owner.assertCurrent(),/method changed/);}finally{f.store.read=read;}
 const path=f.rewardFilePath;assert(path.startsWith('/tmp/generation-isolation-'));const before=await readFile(path),wiped=JSON.parse(before.toString('utf8'));delete wiped.devnetGeneration;await writeFile(path,JSON.stringify(wiped));await assert.rejects(owner.assertCurrent(),/marker/);await writeFile(path,before);await f.store.close();await assert.rejects(owner.assertCurrent(),/owned|closed/);
});
test('readonly resident marker validation latches actual PostgreSQL precommit durability for later native producer writes',async t=>{
 const f=await fixture(t),connect=pg.Pool.prototype.connect,seen=new WeakSet();let armed=false;
 const wrap=client=>{if(!seen.has(client)){seen.add(client);const query=client.query.bind(client);client.query=(...args)=>{const result=query(...args);return armed&&typeof args[0]==='string'&&args[0].startsWith('INSERT INTO funded_private.sealed_entities')?Promise.resolve(result).then(async value=>{armed=false;await query('SET LOCAL synchronous_commit=off');return value;}):result;};}return client;};
 pg.Pool.prototype.connect=function(...args){const callback=args.at(-1);return typeof callback==='function'?connect.call(this,(error,client,release)=>callback(error,error?client:wrap(client),release)):connect.call(this).then(wrap);};try{const writer=await f.release.openWriter(),store=writer.store;t.after(()=>store.close());await writer.resident.assertCurrent();armed=true;await assert.rejects(writer.generation.prepareTradeFeeQuote({trader:sourceKey(1),mint:sourceKey(8),side:'buy',quoteDecimals:9,quoteAmountRaw:'1000000000'}),/synchronous_commit|durability/);assert.equal(armed,false,'The actual private quote INSERT hook must execute.');assert.throws(()=>requirePostgresStoreIdentity(store),/uncertain/);assert.deepEqual((await f.store.read()).appTradeReferralQuotes,{});}finally{pg.Pool.prototype.connect=connect;}
});

test('independent resident key references must be primitive strings before config hashing can execute conversion hooks',async t=>{
 const f=await fixture(t),env=f.release.residentEnv,reference=env.SOLANA_KEEPER_SECRET_KEY_FILE;let reads=0;env.SOLANA_KEEPER_SECRET_KEY_FILE={toString(){reads++;return reference;}};
 await assert.rejects(initializeDevnetGenerationResident({policy:f.release.policy,env,store:f.store,rewardStore:f.rewardStore,connection:f.connection}),/data|string|reference/i);assert.equal(reads,0,'Key-reference object conversion must never execute.');
});
test('independent resident rejects all own accessors before namespace filtering and hashing',async t=>{
 const f=await fixture(t),env=f.release.residentEnv;let reads=0;Object.defineProperty(env,'UNRELATED_KEY_FILE',{enumerable:true,get(){reads++;throw Error('UNPINNED KEY REFERENCE GETTER EXECUTED');}});
 await assert.rejects(initializeDevnetGenerationResident({policy:f.release.policy,env,store:f.store,rewardStore:f.rewardStore,connection:f.connection}),/data|accessor/i);assert.equal(reads,0,'Ignored config names must not execute getters.');
});

test('independent resident current check refuses FILE marker removed during PostgreSQL commit await',async t=>{
 const f=await fixture(t),connect=pg.Pool.prototype.connect,seen=new WeakSet();let armed=false;
 const wrap=client=>{if(!seen.has(client)){seen.add(client);const query=client.query.bind(client);client.query=(...args)=>{const result=query(...args);return armed&&args[0]==='COMMIT'?Promise.resolve(result).then(async ack=>{armed=false;const file=JSON.parse(await readFile(f.rewardFilePath,'utf8'));delete file.devnetGeneration;await writeFile(f.rewardFilePath,JSON.stringify(file));return ack;}):result;};}return client;};
 pg.Pool.prototype.connect=function(...args){const callback=args.at(-1);return typeof callback==='function'?connect.call(this,(error,client,release)=>callback(error,error?client:wrap(client),release)):connect.call(this).then(wrap);};const store=createPostgresStore(f.env.DATABASE_URL,{policy:f.release.policy,env:f.release.residentEnv});t.after(()=>store.close());try{const owner=await initializeDevnetGenerationResident({policy:f.release.policy,env:f.release.residentEnv,store,rewardStore:f.rewardStore,connection:f.connection});armed=true;await assert.rejects(owner.assertCurrent(),/FILE|marker/i);}finally{pg.Pool.prototype.connect=connect;}
});
test('app current check refuses exact FILE marker changed during PostgreSQL acknowledgement without changing namespace',async t=>{
 const f=await fixture(t),connect=pg.Pool.prototype.connect,seen=new WeakSet();let armed=false;
 const wrap=client=>{if(!seen.has(client)){seen.add(client);const query=client.query.bind(client);client.query=(...args)=>{const result=query(...args);return armed&&args[0]==='COMMIT'?Promise.resolve(result).then(async ack=>{armed=false;const file=JSON.parse(await readFile(f.rewardFilePath,'utf8'));file.devnetGeneration.generation.baseline.slot++;await writeFile(f.rewardFilePath,JSON.stringify(file));return ack;}):result;};}return client;};
 pg.Pool.prototype.connect=function(...args){const callback=args.at(-1);return typeof callback==='function'?connect.call(this,(error,client,release)=>callback(error,error?client:wrap(client),release)):connect.call(this).then(wrap);};const store=createPostgresStore(f.release.appEnv.DATABASE_URL,{policy:f.release.policy,env:f.release.appEnv});t.after(()=>store.close());try{const generation=await initializeDevnetGeneration({policy:f.release.policy,env:f.release.appEnv,store,rewardStore:f.rewardStore,connection:f.connection});armed=true;await assert.rejects(generation.assertReleaseCurrent(),/FILE|marker/i);assert.equal(armed,false,'The actual PostgreSQL acknowledgement hook must execute.');}finally{pg.Pool.prototype.connect=connect;}
});
