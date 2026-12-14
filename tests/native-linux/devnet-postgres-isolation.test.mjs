import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import pg from 'pg';
import {devnetIsolationFixture,devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {assertDevnetPostgresIsolation} from '../../server/postgres/isolation.mjs';
import {getDevnetGenerationAdmission,requireDevnetGenerationAdmission} from '../../server/devnet-generation-admission.mjs';
import {requireOwnedCustodyReservationRepository,requireOwnedCustodyHistoryReader,requireOwnedWalletReferralIdentityRepository,requirePostgresStoreIdentity,requirePostgresStoreIsolation} from '../../server/postgres-store.mjs';
import {provisionDevnetGenerationMarkers} from '../../server/devnet-generation-registry.mjs';
import {initializeDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import * as postgresFactory from '../../server/postgres-store.mjs';
test('actual v3 SQL app and separate custody login satisfy pinned owner role and catalog isolation',async t=>{
 const f=await devnetIsolationFixture(t);
 if(process.env.DEVNET_ISOLATION_CAPTURE_VIEWS==='fixture-only'){const rows=(await f.control.query("SELECT c.relname,pg_catalog.pg_get_viewdef(c.oid,false) AS definition FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='funded_private' AND c.relkind='v'")).rows,hashes=Object.fromEntries(rows.map(row=>[row.relname,createHash('sha256').update(row.definition).digest('hex')]));await writeFile('/tmp/pgsocket/isolation-view-hashes.json',JSON.stringify(hashes,null,2)+'\n');}
 const app=await assertDevnetPostgresIsolation(f.app,{policy:f.policy,component:'app'}),writer=await assertDevnetPostgresIsolation(f.writer,{policy:f.policy,component:'custody'});assert.equal(app.databaseRole,'isolation_app');assert.equal(writer.databaseRole,'isolation_writer');assert.equal(app.databaseServerIdentitySha256,writer.databaseServerIdentitySha256);await assert.rejects(assertDevnetPostgresIsolation(f.control,{policy:f.policy,component:'custody'}),/session|binding/);
});
test('actual app SQL cannot erase custody history alias source quote or shadow sealed buckets',async t=>{
 const f=await devnetIsolationFixture(t);for(const sql of ['DELETE FROM funded_private.custody_reservations','TRUNCATE funded_private.custody_reservations CASCADE','UPDATE funded_private.custody_reservations SET revision=revision+1','SELECT payload FROM funded_private.custody_reservations','DELETE FROM funded_private.sealed_entities','INSERT INTO funded_private.sealed_entities VALUES(\'devnetGenerationSources\',\'fake\',\'{}\')','SET ROLE isolation_writer','CREATE TABLE public.shadow(id int)','CREATE TEMP TABLE custody_reservations(id int)','ALTER TABLE funded_private.custody_reservations DISABLE TRIGGER ALL'])await assert.rejects(f.app.query(sql),/permission|role|owner/i);
 await assert.rejects(f.app.query("INSERT INTO public.state_entities VALUES('devnetGenerationSources','fake','{}')"),/funded_private_no_shadow/);assert.deepEqual((await f.app.query('SELECT * FROM funded_private.custody_history')).rows,[]);
});
test('actual privilege and immutable guard drift refuses SQL authority despite unchanged caller labels',async t=>{
 const f=await devnetIsolationFixture(t);await f.control.query('GRANT UPDATE ON funded_private.custody_reservations TO isolation_app');await assert.rejects(assertDevnetPostgresIsolation(f.app,{policy:f.policy,component:'app'}),/Unexpected app UPDATE/);await f.control.query('REVOKE UPDATE ON funded_private.custody_reservations FROM isolation_app');await f.control.query('ALTER TABLE funded_private.custody_reservations DISABLE TRIGGER custody_history_guard');await assert.rejects(assertDevnetPostgresIsolation(f.writer,{policy:f.policy,component:'custody'}),/guard|enabled/i);
});
test('actual v3 custody initializer returns only primary writer identity while preserving app global and operator-only FILE markers',async t=>{
 const f=await devnetCustodyFixture(t);assert.equal(getDevnetGenerationAdmission(),f.appGeneration);assert.equal(requireDevnetGenerationAdmission(f.generation).store,f.writerStore);assert.notEqual(requirePostgresStoreIdentity(f.writerStore),requirePostgresStoreIdentity(f.appStore));assert.equal(f.writerStore.databaseUrl,null);assert(Object.isFrozen(requirePostgresStoreIsolation(f.writerStore)));assert.throws(()=>requireOwnedCustodyReservationRepository(f.appStore),/writer/);assert.throws(()=>requireOwnedCustodyHistoryReader(f.writerStore),/reader/);assert(requireOwnedCustodyHistoryReader(f.appStore));assert(requireOwnedCustodyReservationRepository(f.writerStore));assert(requireOwnedWalletReferralIdentityRepository(f.writerStore));await f.custodyOwner.assertCurrent();
 let touched=0;await assert.rejects(provisionDevnetGenerationMarkers({policy:f.policy,rewardStore:{transaction(){touched++;}}}),/operator|runtime/);assert.equal(touched,0);assert.equal(f.custodyOwner.publicDescriptor().financialAdmission,false);
});
test('malformed byte-pinned custody credential refuses without exposing its URL or password in errors',async t=>{
 const secret='malformed private synthetic credential password=DoNotExposeQaOnly',f=await devnetIsolationFixture(t,{custody:true,credentialText:secret});let error;try{await initializeDevnetGenerationCustodyResident({resident:f.resident});}catch(value){error=value;}assert(error);assert.match(error.message,/credential URL/);const serialized=JSON.stringify(error,Object.getOwnPropertyNames(error));assert(!serialized.includes(secret)&&!serialized.includes('DoNotExposeQaOnly')&&!Object.hasOwn(error,'input')&&!Object.hasOwn(error,'cause'));
});
test('actual SQL catalog refuses removed uniqueness or changed native column contract',async t=>{
 await t.test('message uniqueness removed',async sub=>{const f=await devnetIsolationFixture(sub);await f.control.query('ALTER TABLE funded_private.custody_reservations DROP CONSTRAINT custody_reservations_genesis_hash_authority_message_hash_key');await assert.rejects(assertDevnetPostgresIsolation(f.writer,{policy:f.policy,component:'custody'}),/constraint|index|column/i);});
 await t.test('native column precision changed',async sub=>{const f=await devnetIsolationFixture(sub);await f.control.query('ALTER TABLE funded_private.custody_reservations ALTER COLUMN maximum_authority_debit TYPE numeric(19,0)');await assert.rejects(assertDevnetPostgresIsolation(f.writer,{policy:f.policy,component:'custody'}),/constraint|index|column/i);});
});

test('actual unsigned preparation and wallet partial buckets stay private immutable and writer owned',async t=>{
 const f=await devnetCustodyFixture(t),buckets=['custodyPreparations','custodyPreparationAliases','custodyWalletPartials'];
 for(const bucket of buckets){
  await f.writer.query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',[bucket,'exact-message',JSON.stringify({messageBase64:'private-qa-bytes',signature:'private-qa-partial'})]);
  await assert.rejects(f.app.query('INSERT INTO public.state_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',[bucket,'shadow','{}']),/funded_private_no_shadow/);
  await assert.rejects(f.writer.query('UPDATE funded_private.sealed_entities SET payload=$1::jsonb WHERE bucket=$2',['{}',bucket]),/permission|cannot change/);
  await assert.rejects(f.writerStore.update(state=>{state[bucket]??={};state[bucket].forged={messageBase64:'caller JSON'};}),/fixed private producer/);
 }
 assert.deepEqual((await f.app.query('SELECT * FROM funded_private.app_sealed_state WHERE bucket=ANY($1::text[])',[buckets])).rows,[]);
 assert.equal(typeof postgresFactory.requireOwnedCustodyPreparationRepository,'function');
 assert(postgresFactory.requireOwnedCustodyPreparationRepository(f.writerStore));
 assert.throws(()=>postgresFactory.requireOwnedCustodyPreparationRepository(f.appStore),/writer/);
 assert.throws(()=>postgresFactory.requireOwnedCustodyPreparationRepository({...f.writerStore}),/owned/);
});

test('actual custody current check rereads exact FILE marker after its final SQL catalog await',async t=>{
 const f=await devnetCustodyFixture(t),query=pg.Pool.prototype.query;let checks=0;
 t.mock.method(pg.Pool.prototype,'query',function(...args){const result=query.apply(this,args),sql=typeof args[0]==='string'?args[0]:args[0]?.text;if(!sql?.includes('p.prosecdef AND'))return result;return Promise.resolve(result).then(async value=>{if(++checks===3){const path=f.residentEnv.AUTOMATIC_REWARD_STORE_PATH,file=JSON.parse(await readFile(path,'utf8'));delete file.devnetGeneration;await writeFile(path,JSON.stringify(file));}return value;});});
 await assert.rejects(f.custodyOwner.assertCurrent(),/FILE|marker/);assert.equal(checks,3);
});

test('actual strict operator login identity is catalog pinned separately from runtime roles',async t=>{
 const f=await devnetIsolationFixture(t);await f.control.query('ALTER ROLE isolation_provisioner NOLOGIN');await assert.rejects(assertDevnetPostgresIsolation(f.writer,{policy:f.policy,component:'custody'}),/operator|role/);
});
