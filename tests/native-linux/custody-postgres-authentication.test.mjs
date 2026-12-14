// Dedicated disposable network-none cluster only. These public QA passwords
// exercise PostgreSQL authentication; they are never application credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
const database='funded_custody_authentication_test',operatorPassword='funded-auth-qa-operator-only',appPassword='funded-auth-qa-app-only',writerPassword='funded-auth-qa-writer-only';
const connection=(user,password,db=database)=>({host:'/tmp/pgsocket',user,password,database:db,connectionTimeoutMillis:2000,application_name:'isolated-auth-qa'});
async function withClient(config,work){const client=new pg.Client(config);try{await client.connect();return await work(client);}finally{await client.end();}}
let initialized;
async function fixture(){
 assert.equal(process.platform,'linux');assert.equal(process.env.CUSTODY_AUTHENTICATION_TEST_DB_GO,'disposable-network-none-scram');
 initialized??=withClient(connection('postgres',operatorPassword,'postgres'),async client=>{
  const rules=(await client.query('SELECT type,database,user_name,auth_method,error FROM pg_catalog.pg_hba_file_rules ORDER BY rule_number')).rows;assert(rules.length>0&&rules.every(r=>r.error===null&&['scram-sha-256','reject'].includes(r.auth_method)),'QA authentication requires strict SCRAM with no TRUST/peer fallback: '+JSON.stringify(rules.map(({type,auth_method,error})=>({type,auth_method,error}))));assert(rules.some(r=>r.type==='local'&&r.auth_method==='scram-sha-256'&&r.database.includes('all')&&r.user_name.includes('all')));
  await client.query("CREATE ROLE auth_operator NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS");await client.query("CREATE ROLE auth_app LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD 'funded-auth-qa-app-only'");await client.query("CREATE ROLE auth_writer LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD 'funded-auth-qa-writer-only'");
  const passwords=(await client.query("SELECT rolname,rolpassword LIKE 'SCRAM-SHA-256$%' AS scram FROM pg_catalog.pg_authid WHERE rolname IN('auth_app','auth_writer','postgres')")).rows;assert.equal(passwords.length,3);assert(passwords.every(r=>r.scram));await client.query('CREATE DATABASE '+database+' OWNER auth_operator');await client.query('REVOKE CREATE,TEMP ON DATABASE '+database+' FROM PUBLIC,auth_app,auth_writer');await client.query('GRANT CONNECT ON DATABASE '+database+' TO auth_app,auth_writer');await client.query('GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO auth_app,auth_writer');
 });await initialized;
}
async function refused(user,password){await assert.rejects(withClient(connection(user,password),()=>assert.fail('Unexpected authentication')),e=>['28P01','28000'].includes(e.code)||/password.*string|password authentication/i.test(e.message));}
test('actual local SCRAM authenticates distinct app and private writer credentials on the same physical PostgreSQL database',async()=>{
 await fixture();const inspect=client=>client.query('SELECT session_user::text AS session,current_user::text AS role,current_database() AS database,(SELECT system_identifier::text FROM pg_catalog.pg_control_system()) AS server');
 const app=(await withClient(connection('auth_app',appPassword),inspect)).rows[0],writer=(await withClient(connection('auth_writer',writerPassword),inspect)).rows[0];assert.equal(app.session,'auth_app');assert.equal(app.role,'auth_app');assert.equal(writer.session,'auth_writer');assert.equal(writer.role,'auth_writer');assert.equal(app.database,database);assert.equal(writer.database,database);assert.equal(writer.server,app.server);assert(/^\d+$/.test(writer.server));
});
test('actual local SCRAM refuses app credentials as writer or operator and refuses absent wrong or cross-role writer credentials',async()=>{
 await fixture();for(const [user,password]of [['auth_writer',appPassword],['postgres',appPassword],['auth_writer','incorrect-qa-password'],['auth_writer',''],['auth_writer',undefined],['auth_app',writerPassword],['auth_operator',appPassword]])await refused(user,password);
 await withClient(connection('auth_app',appPassword),async client=>{await assert.rejects(client.query('SET ROLE auth_writer'),/permission|role/i);await assert.rejects(client.query('SET SESSION AUTHORIZATION auth_writer'),/permission/i);});
});
test('actual local SCRAM reauthentication rejects a retired private writer password without changing the app credential',async()=>{
 await fixture();const rotated='funded-auth-qa-writer-rotated';await withClient(connection('postgres',operatorPassword,'postgres'),client=>client.query("ALTER ROLE auth_writer PASSWORD 'funded-auth-qa-writer-rotated'"));await refused('auth_writer',writerPassword);await withClient(connection('auth_writer',rotated),async client=>assert.equal((await client.query('SELECT current_user AS role')).rows[0].role,'auth_writer'));await withClient(connection('auth_app',appPassword),async client=>assert.equal((await client.query('SELECT current_user AS role')).rows[0].role,'auth_app'));
});
