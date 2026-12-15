// Dedicated network-none fixture only. This copies logical SQL rows, not a
// production pg_dump/PITR backup, live credentials, or an operational cutover.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import pg from 'pg';
import {devnetGenerationDigests} from '../../server/devnet-generation-policy.mjs';
import {devnetIsolationOperatorSQL} from '../../server/postgres/isolation.mjs';
import {CUSTODY_RESTORE_TABLES,CUSTODY_RESTORE_RELATIONS,verifyCustodyRestoreWitness} from '../../server/custody-restore-witness.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const suffix='?host=%2Ftmp%2Fpgsocket',base='postgresql://postgres@localhost/';
const targetName='funded_w8_restore_test';
const qualified=name=>{assert(CUSTODY_RESTORE_RELATIONS.includes(name));return name.split('.').map(part=>'"'+part+'"').join('.');};
function reviewedContext(policy){
 const {generation:g}=policy,d=devnetGenerationDigests(policy),i=g.storage.isolation;
 return {generationId:g.generationId,generationIdentityDigest:d.generationIdentityDigest,runtimeReleaseDigest:d.runtimeReleaseDigest,
  genesisHash:g.genesisHash,databaseName:g.storage.databaseName,databaseServerIdentitySha256:g.storage.databaseServerIdentitySha256,
  ownerRole:i.ownerRole,appRole:i.appRole,custodyWriterRole:i.custodyWriterRole};
}
export async function captureCustodyRestoreBundle(f,control=f.control,rewardPath=join(f.directory,'rewards.json')){
 const client=await control.connect(),relations={};
 try{
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const names=(await client.query("SELECT n.nspname||'.'||c.relname AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN('public','funded_private') AND c.relkind IN('r','p','v','m','f') ORDER BY 1")).rows.map(row=>row.name);
  assert.deepEqual(names,[...CUSTODY_RESTORE_RELATIONS].sort(),'No unreviewed/missing SQL relation may disappear from the copy inventory.');
  for(const name of CUSTODY_RESTORE_RELATIONS){
   const rows=(await client.query('SELECT row_to_json(r)::text AS row FROM '+qualified(name)+' AS r ORDER BY row_to_json(r)::text COLLATE "C"')).rows;
   relations[name]=Buffer.from('['+rows.map(row=>row.row).join(',')+']');
  }
  await client.query('COMMIT');
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
 // Test callers have no background worker and drain their actual journal first.
 // This sequential fixture does not establish operational PG/FILE quiescence.
 const rewardFile=await readFile(rewardPath),expectedContext=reviewedContext(f.policy);
 const manifest={schemaVersion:1,kind:'custody-pending-original-copy-v1',reviewedContext:expectedContext,
  relations:Object.fromEntries(Object.entries(relations).map(([name,bytes])=>[name,{sha256:hash(bytes),rows:JSON.parse(bytes).length}])),
  rewardFileSha256:hash(rewardFile)};
 const manifestBytes=Buffer.from(JSON.stringify(manifest));
 return {manifestBytes,expectedManifestSha256:hash(manifestBytes),expectedContext,relations,rewardFile};
}
export async function restoreCustodyBundleIntoDistinctDatabase(t,f,bundle){
 assert.equal(process.platform,'linux');assert.equal(process.env.DEVNET_GENERATION_TEST_DB_GO,'disposable-network-none-unix');
 assert.notEqual(f.policy.generation.storage.databaseName,targetName);
 verifyCustodyRestoreWitness(bundle); // Never import a partial/stale copy first.
 const admin=new pg.Pool({connectionString:base+'postgres'+suffix,max:1}),target=new pg.Pool({connectionString:base+targetName+suffix,max:1});
 let oid;
 t.after(async()=>{
  await target.end();
  if(oid){const current=(await admin.query('SELECT oid FROM pg_catalog.pg_database WHERE datname=$1',[targetName])).rows[0];
   assert.equal(current?.oid,oid,'Refusing cleanup of a changed restore database.');await admin.query('DROP DATABASE '+targetName);}
  await admin.end();
 });
 assert.equal((await admin.query('SELECT 1 FROM pg_catalog.pg_database WHERE datname=$1',[targetName])).rowCount,0,'Restore target must be new, never an existing database.');
 await admin.query('CREATE DATABASE '+targetName+' OWNER isolation_owner');
 oid=(await admin.query('SELECT oid FROM pg_catalog.pg_database WHERE datname=$1',[targetName])).rows[0].oid;
 const client=await target.connect();
 try{
  await client.query('BEGIN');await client.query('ALTER SCHEMA public OWNER TO isolation_owner');
  await client.query('SET LOCAL ROLE isolation_owner');
  await client.query(await readFile('db/schema.sql','utf8'));await client.query(await readFile('db/discovery.sql','utf8'));
  await client.query(await devnetIsolationOperatorSQL(f.policy));await client.query('RESET ROLE');
  // discovery.sql initializes one read-model version in the fresh target.
  // Replace that known bootstrap seed with its exact witnessed source row;
  // never merge/UPSERT a pre-existing target or discard source history.
  assert.deepEqual((await client.query('SELECT name,version FROM public.read_model_versions ORDER BY name')).rows,[{name:'discovery-registry',version:1}]);
  assert.equal((await client.query("DELETE FROM public.read_model_versions WHERE name='discovery-registry' AND version=1")).rowCount,1);
  // Only this new disposable target's operator import session suppresses
  // derived counters/immutable guards. COMMIT restores normal guard execution.
  await client.query("SET LOCAL session_replication_role='replica'");
  for(const name of CUSTODY_RESTORE_TABLES)await client.query('INSERT INTO '+qualified(name)+' SELECT * FROM jsonb_populate_recordset(NULL::'+qualified(name)+',$1::jsonb)',[bundle.relations[name].toString('utf8')]);
  await client.query('COMMIT');
  assert.equal((await client.query('SHOW session_replication_role')).rows[0].session_replication_role,'origin');
  await client.query('REVOKE CREATE,TEMP ON DATABASE '+targetName+' FROM PUBLIC,isolation_app,isolation_writer');
  await client.query('GRANT CONNECT ON DATABASE '+targetName+' TO isolation_app,isolation_writer');
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
 const rewardPath=join(f.directory,'w8-restored-rewards.json');await writeFile(rewardPath,bundle.rewardFile,{flag:'wx',mode:0o600});
 const restored=await captureCustodyRestoreBundle(f,target,rewardPath),facts=verifyCustodyRestoreWitness({...bundle,relations:restored.relations,rewardFile:restored.rewardFile});
 return {control:target,databaseName:targetName,facts,restored,rewardPath,
  writerUrl:'postgresql://isolation_writer@localhost/'+targetName+suffix,
  appUrl:'postgresql://isolation_app@localhost/'+targetName+suffix};
}
