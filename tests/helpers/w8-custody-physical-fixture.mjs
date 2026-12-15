// An isolated PG17 physical-clone rehearsal. Nothing here grants a new
// source, signer, transport or authority to resume an operational database.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {createHash} from 'node:crypto';
import {open,readFile,lstat,unlink,writeFile,realpath,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import pg from 'pg';
import {captureCustodyRestoreBundle} from './w8-custody-restore-fixture.mjs';
import {CUSTODY_RESTORE_TABLES,verifyCustodyRestoreWitness} from '../../server/custody-restore-witness.mjs';
import {drainAutomaticRewardTransactions} from '../../server/automatic-reward-store.mjs';

const socket='/tmp/pgsocket',restoredSocket=socket+'/w8-restored',directory='/var/lib/postgresql/data/w8-restored';
const digest=value=>createHash('sha256').update(value).digest('hex');
export function checkPhysicalTarget(value){
 assert.deepEqual(value,{directory,sockets:restoredSocket,listen:'',recovery:false,version:170012},'Wrong physical target or recovery state.');
}
export function parseBackupReceipt(text){
 assert(typeof text==='string'&&text.length===77&&/^verified-v1 [a-f0-9]{64}\n$/.test(text),'Missing exact PG verification receipt.');
 return text.slice(12,76);
}
export function refuseBackupFailure(text){
 const match=typeof text==='string'&&text.length<=32&&/^failed-v1 (PREPARE|WAITING|COPYING|VERIFYING|STARTING) ([1-9][0-9]{0,2})\n$/.exec(text);
 if(!match||Number(match[2])>255)throw Object.assign(Error('Invalid backup failure signal.'),{code:'W8_INVALID_FAILURE'});
 throw Object.assign(Error('Physical backup sidecar failed.'),{code:'W8_'+match[1]+'_'+match[2]});
}
async function checkSidecar(){
 const path=socket+'/w8-failed';
 try{
  const stat=await lstat(path);
  assert(stat.isFile()&&stat.size<=32&&stat.nlink===1&&stat.uid===70);
  refuseBackupFailure(await readFile(path,'utf8'));
 }catch(error){if(error.code!=='ENOENT')throw error;}
}
export function checkCatalogParity(before,after){
 const groups=['database','roles','memberships','schemas','relations','columns','constraints','triggers','routines','defaults','sequences'];
 assert.deepEqual(Object.keys(before).sort(),groups.sort());
 for(const group of groups)assert(Array.isArray(before[group])&&(before[group].length||['defaults','memberships'].includes(group)),'Missing catalog group: '+group);
 assert(before.sequences.some(s=>s.schema==='w8_probe'&&s.name==='restore_seq'&&s.last_value==='41'&&s.is_called===true),'Missing exercised sequence.');
 assert(same(before,after),'Restored catalog/privileges or sequence state differs.');
 return digest(JSON.stringify(before));
}

// SQL structures may contain fixed test-role names but never passwords.
// Include every sequence in the application schemas, even when none are
// declared by the current DDL. A separate QA-only sequence exercises it.
const schemas="('public','funded_private','w8_probe')";
const classJoin=' FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace ';
const catalogQueries={
 database:`SELECT oid,datname,datdba,datacl::text,(SELECT system_identifier::text FROM pg_control_system()) AS system
  FROM pg_database WHERE datname=current_database()`,
 roles:`SELECT oid,rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolcanlogin,rolreplication,rolbypassrls,rolconnlimit
  FROM pg_roles WHERE rolname IN ('isolation_owner','isolation_app','isolation_writer','isolation_provisioner') ORDER BY oid`,
 memberships:'SELECT roleid,member,grantor,admin_option,inherit_option,set_option FROM pg_auth_members ORDER BY roleid,member,grantor',
 schemas:`SELECT oid,nspname,nspowner,nspacl::text FROM pg_namespace WHERE nspname IN ${schemas} ORDER BY oid`,
 relations:`SELECT c.oid,c.relname,c.relnamespace,c.relowner,c.relkind,c.relacl::text,c.reloptions,
  CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid,false) END AS definition
  ${classJoin} WHERE n.nspname IN ${schemas} ORDER BY c.oid`,
 columns:`SELECT c.oid,a.attnum,a.attname,a.atttypid,a.atttypmod,a.attnotnull,a.attidentity,a.attgenerated,a.attacl::text
  ${classJoin} JOIN pg_attribute a ON a.attrelid=c.oid WHERE n.nspname IN ${schemas} AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.oid,a.attnum`,
 constraints:`SELECT k.oid,k.conrelid,k.conname,k.convalidated,pg_get_constraintdef(k.oid) AS definition FROM pg_constraint k
  JOIN pg_namespace n ON n.oid=k.connamespace WHERE n.nspname IN ${schemas} ORDER BY k.oid`,
 triggers:`SELECT t.oid,t.tgrelid,t.tgenabled,pg_get_triggerdef(t.oid) AS definition
  ${classJoin} JOIN pg_trigger t ON t.tgrelid=c.oid WHERE n.nspname IN ${schemas} ORDER BY t.oid`,
 routines:`SELECT p.oid,p.proowner,p.proacl::text,pg_get_functiondef(p.oid) AS definition FROM pg_proc p
  JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ${schemas} AND p.prokind IN ('f','p') ORDER BY p.oid`,
 defaults:'SELECT oid,defaclrole,defaclnamespace,defaclobjtype,defaclacl::text FROM pg_default_acl ORDER BY oid',
 sequences:`SELECT n.nspname AS schema,c.relname AS name,c.oid,c.relowner,c.relacl::text AS acl,
  s.seqtypid,s.seqstart,s.seqincrement,s.seqmax,s.seqmin,s.seqcache,s.seqcycle
  ${classJoin} JOIN pg_sequence s ON s.seqrelid=c.oid WHERE n.nspname IN ${schemas} ORDER BY c.oid`
};
async function captureCatalog(db){
 const catalog={};
 for(const [name,sql] of Object.entries(catalogQueries))catalog[name]=(await db.query(sql)).rows;
 assert.equal(catalog.database.length,1);assert.equal(catalog.roles.length,4);
 for(const sequence of catalog.sequences){
  assert(/^[a-z_][a-z0-9_]*$/.test(sequence.name)&&['public','funded_private','w8_probe'].includes(sequence.schema));
  const result=await db.query('SELECT last_value::text,is_called FROM "'+sequence.schema+'"."'+sequence.name+'"');
  assert.equal(result.rowCount,1);Object.assign(sequence,result.rows[0]);
 }
 return catalog;
}

async function waitForBackup(){
 const receipt=socket+'/w8-verified';
 for(let attempt=0;attempt<1200;attempt++){
  await checkSidecar();
  try{
   const stat=await lstat(receipt);
   assert(stat.isFile()&&stat.size===77&&stat.nlink===1&&stat.uid===70);
   return parseBackupReceipt(await readFile(receipt,'utf8'));
  }catch(error){if(error.code!=='ENOENT')throw error;}
  await delay(100);
 }
 throw Error('No verified physical backup within the rehearsal limit.');
}
async function connectTarget(){
 const database='funded_generation_isolation_test',connectionString=role=>'postgresql://'+role+'@localhost/'+database+'?host='+encodeURIComponent(restoredSocket);
 const options=role=>({connectionString:connectionString(role),connectionTimeoutMillis:2000,statement_timeout:15000});
 const target=new pg.Pool(options('postgres'));
 try{
  let ready=false;
  for(let n=0;n<150;n++){
   await checkSidecar();
   try{
    const facts=(await target.query(`SELECT current_setting('data_directory') AS directory,
     current_setting('unix_socket_directories') AS sockets,current_setting('listen_addresses') AS listen,
     pg_is_in_recovery() AS recovery,current_setting('server_version_num')::int AS version`)).rows[0];
    checkPhysicalTarget(facts);ready=true;break;
   }catch(error){if(!['ENOENT','ECONNREFUSED','57P03'].includes(error.code))throw error;}
   await delay(100);
  }
  assert(ready,'Verified target cluster did not become ready.');
  return{target,appUrl:connectionString('isolation_app'),writerUrl:connectionString('isolation_writer')};
 }catch(error){await target.end();throw error;}
}

// Both stores have been drained in this dedicated worker. Before signaling
// the sidecar, block table DML and new FILE transactions. No other worker
// exists here. This is not a distributed crash-atomic cutover protocol.
export async function rehearsePhysicalRestore(t,f){
 assert.equal(process.platform,'linux');assert.equal(process.geteuid(),0);
 assert.equal(process.env.DEVNET_GENERATION_TEST_DB_GO,'disposable-network-none-unix');
 assert.equal(process.env.FUNDED_QA_PHYSICAL_RESTORE,'disposable-pg17-v1');
 assert.equal(await realpath(socket),socket);
 const source=(await f.control.query("SELECT current_setting('data_directory') AS path,current_setting('server_version_num')::int AS version")).rows[0];
 assert.equal(source.version,170012);assert.equal(source.path,'/var/lib/postgresql/data');
 await drainAutomaticRewardTransactions();
 await f.control.query('CREATE SCHEMA w8_probe');
 await f.control.query('CREATE SEQUENCE w8_probe.restore_seq AS bigint CACHE 1');
 await f.control.query('GRANT SELECT ON SEQUENCE w8_probe.restore_seq TO isolation_owner');
 await f.control.query("SELECT setval('w8_probe.restore_seq',41,true)");
 await f.control.query('CHECKPOINT');
 const lockPath=join(f.directory,'rewards.json.lock'),targetDirectory=join(f.directory,'w8-restored'),rewardPath=join(targetDirectory,'rewards.json');
 await mkdir(targetDirectory,{mode:0o700});assert.equal(await realpath(targetDirectory),targetDirectory);
 const fileLock=await open(lockPath,'wx',0o600);
 let sourceCopy,sourceCatalog,backupManifest;
 try{
  await fileLock.writeFile('pid='+process.pid+' host=isolated-w8 startedAt='+new Date().toISOString()+'\n');
  const guard=await f.control.connect();
  try{
   await guard.query('BEGIN');await guard.query("SET LOCAL lock_timeout='5s'");
   await guard.query('LOCK TABLE '+CUSTODY_RESTORE_TABLES.join(',')+' IN SHARE MODE');
   sourceCopy=await captureCustodyRestoreBundle(f);verifyCustodyRestoreWitness(sourceCopy);
   sourceCatalog=await captureCatalog(f.control);
   await writeFile(rewardPath,sourceCopy.rewardFile,{flag:'wx',mode:0o600,flush:true});
   const request=socket+'/w8-request';
   // An empty, exclusive, root-owned signal cannot carry command text.
   await writeFile(request,'',{flag:'wx',mode:0o600});
   backupManifest=await waitForBackup();
   const after=await captureCustodyRestoreBundle(f);
   assert(after.manifestBytes.equals(sourceCopy.manifestBytes),'Source changed during physical backup.');
   checkCatalogParity(sourceCatalog,await captureCatalog(f.control));
  }finally{try{await guard.query('ROLLBACK');}finally{guard.release();}}
 }finally{
  try{
   const held=await fileLock.stat(),present=await lstat(lockPath);
   assert(present.isFile()&&present.nlink===1&&present.dev===held.dev&&present.ino===held.ino,'Reward lock identity changed.');
   await unlink(lockPath);
  }finally{await fileLock.close();}
 }
 const {target,appUrl,writerUrl}=await connectTarget();t.after(()=>target.end());
 assert.notEqual(appUrl,f.appUrl);assert.notEqual(writerUrl,f.writerUrl);
 const copy=await captureCustodyRestoreBundle(f,target,rewardPath),catalog=await captureCatalog(target);
 const catalogSha256=checkCatalogParity(sourceCatalog,catalog);
 const facts=verifyCustodyRestoreWitness({...sourceCopy,relations:copy.relations,rewardFile:copy.rewardFile});
 for(const [name,bytes] of Object.entries(sourceCopy.relations))assert(copy.relations[name].equals(bytes),'Physical relation differs: '+name);
 assert(copy.rewardFile.equals(sourceCopy.rewardFile));assert.equal(facts.pendingOriginals,1);
 return{target,appUrl,writerUrl,evidence:{backupManifest,catalogSha256,sequences:catalog.sequences.length,
  databaseOid:catalog.database[0].oid,rewardFileSha256:digest(copy.rewardFile),...facts}};
}
