// Prepared isolated SQL engineering cases only. Running them requires the real
// primary-store outbox getter; no substitute factory or provider observation.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import * as factory from '../../server/postgres-store.mjs';
import {assertDevnetPostgresOperatorIsolation} from '../../server/postgres/isolation.mjs';
import {renderAgencyDeliveryOutboxOperatorSQL} from '../../server/postgres/agency-delivery-outbox-operator.mjs';
import {requireAgencyDeliveryOutboxSnapshot} from '../../server/postgres/agency-delivery-outbox.mjs';

const scope=Object.freeze({accountId:'fundedvip',eventId:'agency:isolated-synthetic-mint:0:0'});
const event=Object.freeze({id:scope.eventId,kind:'agency_promotion',cluster:'devnet',text:'Isolated synthetic outbox observation only'});
const result=Object.freeze({id:'123456',url:'https://x.com/i/web/status/123456'});
const quoteIdentifier=value=>{assert(/^[a-z][a-z0-9_]{2,62}$/.test(value));return '"'+value+'"';};

async function preparedFixture(t,{grant}){
 assert.equal(typeof factory.requireOwnedAgencyDeliveryOutboxRepository,'function','Actual owned-store outbox getter must be integrated before qualification.');
 const f=await devnetCustodyFixture(t),rendered=renderAgencyDeliveryOutboxOperatorSQL(f.policy),binding=rendered.binding;
 assert.equal(f.policy.version,3);assert.equal(f.policy.generation.storage.isolation.version,2);
 assert.deepEqual(f.policy.generation.storage.isolation,{version:2,ownerRole:'isolation_owner',appRole:'isolation_app',
  custodyWriterRole:'isolation_writer',provisionerRole:'isolation_provisioner',schema:'funded_private'});
 assert.equal(binding.databaseName,'funded_generation_isolation_test');
 assert.equal(binding.provisionerRole,'isolation_provisioner');
 // Explicit disposable Unix socket and typed policy identities. This test
 // connection is not a runtime substitute pool or a host credential assertion.
 const operator=new pg.Client({host:'/tmp/pgsocket',port:5432,database:binding.databaseName,user:binding.provisionerRole,
  password:'isolated-unused-trust-authentication',ssl:false,options:'-c search_path=pg_catalog,public,pg_temp',
  application_name:'isolated-outbox-operator',connectionTimeoutMillis:3000,statement_timeout:3000});
 let began=false;
 try{
  await operator.connect();await operator.query('BEGIN');began=true;
  await assertDevnetPostgresOperatorIsolation(operator,{policy:f.policy});
  await operator.query('SET LOCAL ROLE '+quoteIdentifier(binding.ownerRole));
  await operator.query(`CREATE TABLE public.x_post_outbox (
   account_id text NOT NULL,event_id text NOT NULL,payload jsonb NOT NULL,
   status text NOT NULL CHECK(status IN ('pending','sending','posted','uncertain','failed')),
   result jsonb,secret_decoy text NOT NULL,PRIMARY KEY(account_id,event_id))`);
  await operator.query('INSERT INTO public.x_post_outbox(account_id,event_id,payload,status,result,secret_decoy) VALUES($1,$2,$3::jsonb,$4,$5::jsonb,$6)',
   [scope.accountId,scope.eventId,JSON.stringify(event),'posted',JSON.stringify(result),'synthetic-column-must-remain-unreadable']);
  await assertDevnetPostgresOperatorIsolation(operator,{policy:f.policy});
  if(grant){
   assert.equal(rendered.sql,'GRANT SELECT (account_id,event_id,payload,status,result) ON TABLE public.x_post_outbox TO '+quoteIdentifier(binding.custodyWriterRole)+';');
   assert.equal((await operator.query(rendered.sql)).command,'GRANT');
  }
  await assertDevnetPostgresOperatorIsolation(operator,{policy:f.policy});
  assert.equal((await operator.query('COMMIT')).command,'COMMIT');began=false;
 }catch(error){if(began)await operator.query('ROLLBACK');throw error;}
 finally{await operator.end();}
 return{...f,repository:factory.requireOwnedAgencyDeliveryOutboxRepository(f.writerStore)};
}

test('actual agency outbox owner refuses missing SELECT and poisons private ownership without substitute access',async t=>{
 const f=await preparedFixture(t,{grant:false});
 assert.throws(()=>factory.requireOwnedAgencyDeliveryOutboxRepository(f.appStore),/primary|writer|custody/i);
 assert.throws(()=>factory.requireOwnedAgencyDeliveryOutboxRepository({...f.writerStore}),/actual|owned/i);
 await assert.rejects(f.repository.read(scope),error=>error.code==='42501');
 assert.throws(()=>factory.requirePostgresStoreIdentity(f.writerStore),/ownership|owned|uncertain/i);
 assert.throws(()=>factory.requireOwnedAgencyDeliveryOutboxRepository(f.writerStore),/ownership|owned|uncertain/i);
 await assert.rejects(f.repository.read(scope),/ownership|unavailable|uncertain|stopped/i);
});

test('actual agency outbox owner reads exact clock-bound originals after only an operator-validated five-column grant',async t=>{
 const f=await preparedFixture(t,{grant:true}),clock=async()=>Number((await f.writer.query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now_ms')).rows[0].now_ms);
 const before=await clock(),read=await f.repository.read(scope),snapshot=requireAgencyDeliveryOutboxSnapshot(read.receipt,f.repository),after=await clock();
 assert.deepEqual(snapshot.row,{event,status:'posted',result});assert.deepEqual(read.row,snapshot.row);
 assert(Object.isFrozen(snapshot)&&Object.isFrozen(snapshot.row)&&Object.isFrozen(snapshot.row.event)&&Object.isFrozen(snapshot.row.result));
 assert(Number.isSafeInteger(snapshot.databaseNow)&&snapshot.databaseNow>0);
 assert(before<=snapshot.databaseNow&&snapshot.databaseNow<=after);
 assert.equal(factory.requireOwnedAgencyDeliveryOutboxRepository(f.writerStore),f.repository);
 const absent=await f.repository.read({...scope,eventId:scope.eventId+':absent'}),next=requireAgencyDeliveryOutboxSnapshot(absent.receipt,f.repository);
 assert.equal(next.row,null);assert(next.databaseNow>=snapshot.databaseNow);
 const permissions=(await f.writer.query(`SELECT
  has_table_privilege(current_user,'public.x_post_outbox','SELECT') AS whole_table,
  has_column_privilege(current_user,'public.x_post_outbox','secret_decoy','SELECT') AS secret,
  has_column_privilege(current_user,'public.x_post_outbox','payload','SELECT') AS payload`)).rows[0];
 assert.deepEqual(permissions,{whole_table:false,secret:false,payload:true});
 for(const sql of [
  'SELECT secret_decoy FROM public.x_post_outbox',
  'SELECT * FROM public.x_post_outbox',
  "UPDATE public.x_post_outbox SET status='failed'",
  'DELETE FROM public.x_post_outbox',
  'TRUNCATE public.x_post_outbox',
  'ALTER TABLE public.x_post_outbox ADD COLUMN forbidden text',
  'DROP TABLE public.x_post_outbox',
  'CREATE TABLE public.outbox_forbidden(value text)',
 ])await assert.rejects(f.writer.query(sql),error=>error.code==='42501');
 await assert.rejects(f.writer.query('INSERT INTO public.x_post_outbox(account_id,event_id,payload,status,result,secret_decoy) VALUES($1,$2,$3::jsonb,$4,$5::jsonb,$6)',
  [scope.accountId,'forbidden','{}','pending','null','synthetic']),error=>error.code==='42501');
 await assert.rejects(f.app.query('SELECT payload FROM public.x_post_outbox'),error=>error.code==='42501');
 assert.deepEqual(requireAgencyDeliveryOutboxSnapshot(read.receipt,f.repository),snapshot);
 await f.writerStore.close();
 assert.throws(()=>requireAgencyDeliveryOutboxSnapshot(read.receipt,f.repository),/closed|owned|unavailable|stopped/i);
});

test('actual promotion quotes stay private immutable and require their fixed primary producer',async t=>{
 const f=await devnetCustodyFixture(t),bucket='launchPromotionQuotes';
 assert(factory.requireOwnedLaunchPromotionQuoteRepository(f.writerStore));
 assert.throws(()=>factory.requireOwnedLaunchPromotionQuoteRepository(f.appStore),/primary|writer|custody/i);
 assert.throws(()=>factory.requireOwnedLaunchPromotionQuoteRepository({...f.writerStore}),/actual|owned/i);
 await f.writer.query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',
  [bucket,'retained-original',JSON.stringify({privatePrice:'synthetic-native-evidence',payer:'synthetic-private-payer'})]);
 assert.equal((await f.writerStore.read())[bucket]['retained-original'].privatePrice,'synthetic-native-evidence');
 assert.equal(Object.hasOwn(await f.appStore.read(),bucket),false);
 assert.deepEqual((await f.app.query('SELECT * FROM funded_private.app_sealed_state WHERE bucket=$1',[bucket])).rows,[]);
 await assert.rejects(f.app.query('SELECT payload FROM funded_private.sealed_entities WHERE bucket=$1',[bucket]),error=>error.code==='42501');
 await assert.rejects(f.app.query('INSERT INTO public.state_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',[bucket,'shadow','{}']),/funded_private_no_shadow/);
 await assert.rejects(f.writer.query('UPDATE funded_private.sealed_entities SET payload=$1::jsonb WHERE bucket=$2',['{}',bucket]),error=>error.code==='42501');
 await assert.rejects(f.writerStore.update(state=>{state[bucket].forged={price:'caller-price'};}),/fixed private producer/);
 await assert.rejects(f.appStore.update(state=>{state[bucket]={forged:{price:'caller-price'}};}),/sealed SQL authority/);
 await f.writerStore.close();
 assert.throws(()=>factory.requireOwnedLaunchPromotionQuoteRepository(f.writerStore),/owned|closed|uncertain/i);
});
