// Synthetic FILE checkpoints exercise pairing only. This helper never
// promotes, resumes replay, changes operator policy or obtains an admission.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {open,readFile,writeFile,lstat,realpath,unlink,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import pg from 'pg';
import {captureCustodyRestoreBundle} from './w8-custody-restore-fixture.mjs';
import {parseBackupReceipt,refuseBackupFailure} from './w8-custody-physical-fixture.mjs';
import {CUSTODY_RESTORE_TABLES,verifyCustodyRestoreWitness} from '../../server/custody-restore-witness.mjs';
import {drainAutomaticRewardTransactions} from '../../server/automatic-reward-store.mjs';

const root='/tmp/pgsocket',sockets=root+'/w8-pitr',directory='/var/lib/postgresql/data/w8-pitr';
const sha=data=>createHash('sha256').update(data).digest('hex');
const hex=n=>n.toString(16).padStart(8,'0').toUpperCase();
function lsn(value){
 assert(typeof value==='string'&&/^[A-F0-9]{1,8}\/[A-F0-9]{1,8}$/.test(value));
 const [hi,lo]=value.split('/').map(v=>BigInt('0x'+v));
 return (hi<<32n)+lo;
}
export function checkReplayPoint(value,b){
 assert(lsn(b)>0n);
 assert.deepEqual(value,{directory,sockets,listen:'',version:170012,recovery:true,readOnly:'on',hot:'on',paused:'paused',
  receiver:false,lsn:b,target:'W8_B',action:'pause',timeline:'1'},'An isolated read-only recovery paused exactly at W8_B is required.');
}
export function checkWalCoverage({timeline,size,start,end,base,b,b2,before,after,fetched}){
 assert(timeline===1&&size===16777216&&lsn(start)>0n&&lsn(start)<lsn(end)&&lsn(end)<lsn(b)&&lsn(b)<lsn(b2));
 const count=0x100000000n/BigInt(size),name=n=>hex(timeline)+hex(n/count)+hex(n%count);
 const first=lsn(start)/BigInt(size),last=(lsn(b2)-1n)/BigInt(size),point=(lsn(b)-1n)/BigInt(size);
 assert(point<last&&last-first<16n&&base.length&&base.length<=16);
 assert(base.every((s,i)=>/^00000001[A-F0-9]{16}$/.test(s)&&s<name(point)&&(!i||s>base[i-1])));
 for(let n=first;n<=(lsn(end)-1n)/BigInt(size);n++)assert(base.includes(name(n)),'Base backup lacks required WAL.');
 assert(before.length>0&&before.length<=16&&same(before,after),'Archived WAL manifest changed.');
 const byName=new Map();
 for(const row of before){
  assert(/^00000001[A-F0-9]{16}$/.test(row.name)&&row.size===size&&/^[a-f0-9]{64}$/.test(row.sha256));
  const index=BigInt('0x'+row.name.slice(8,16))*count+BigInt('0x'+row.name.slice(16));
  assert(row.name===name(index)&&(!byName.size||byName.has(name(index-1n)))&&!byName.has(row.name),'WAL sequence is not contiguous.');
  byName.set(row.name,row.sha256);
 }
 for(let n=first;n<=last;n++)assert(byName.has(name(n)),'Required WAL segment missing.');
 assert(fetched.length>0&&fetched.length<=32&&fetched.every(row=>byName.has(row.name)&&byName.get(row.name)===row.sha256)
  &&fetched.some(row=>row.name===name(point)),'No exact archived WAL fetch at W8_B.');
 return {pointSegment:name(point),afterSegment:name(last),archiveSha256:sha(JSON.stringify(before))};
}

async function readSignal(name,limit){
 const path=join(root,name);
 let stat;
 try{stat=await lstat(path);}catch(error){if(error.code==='ENOENT')return null;throw error;}
 assert(stat.isFile()&&stat.nlink===1&&stat.uid===70&&stat.size>0&&stat.size<=limit);
 const bytes=await readFile(path);assert.equal(bytes.length,stat.size);return bytes;
}
async function healthy(){
 const error=await readSignal('w8-failed',32);if(error)refuseBackupFailure(error.toString('utf8'));
}
async function waitFile(name,limit){
 for(let n=0;n<1200;n++){
  await healthy();const value=await readSignal(name,limit);if(value)return value;
  await delay(100);
 }
 throw Error('PITR sidecar signal deadline exceeded.');
}
const signal=name=>writeFile(join(root,name),'',{flag:'wx',mode:0o600});
function walEntries(bytes,withSize){
 return bytes.toString('utf8').trimEnd().split('\n').map(line=>{
  const match=(withSize?/^([0-9A-F]{24}) ([0-9]+) ([0-9a-f]{64})$/:/^([0-9A-F]{24}) ([0-9a-f]{64})$/).exec(line);
  assert(match,'Malformed WAL manifest entry.');
  return {name:match[1],...(withSize?{size:Number(match[2])}:{}),sha256:match.at(-1)};
 });
}

// No concurrent app/worker exists in this network-none harness. Hold both
// writer fences across every witnessed cut. FILE and PG remain separate.
export async function withPitrCheckpointLock(f,journal,readCut){
 // All fixture FILE transactions are awaited before entering. The global
 // reward drain starts permanent shutdown, so it cannot fence a checkpoint.
 await journal.drain();
 const lockPath=join(f.directory,'rewards.json.lock'),lock=await open(lockPath,'wx',0o600);
 try{
  await lock.writeFile('pid='+process.pid+' host=isolated-pitr startedAt='+new Date().toISOString()+'\n');
  return await readCut();
 }finally{
  try{
   const a=await lock.stat(),b=await lstat(lockPath);assert(b.isFile()&&b.nlink===1&&a.dev===b.dev&&a.ino===b.ino);
   await unlink(lockPath);
  }finally{await lock.close();}
 }
}
async function checkpoint(f,journal,label,onCut){
 return withPitrCheckpointLock(f,journal,async()=>{
  const db=await f.control.connect();
  try{
   await db.query('BEGIN');await db.query("SET LOCAL lock_timeout='5s'");
   await db.query('LOCK TABLE '+CUSTODY_RESTORE_TABLES.join(',')+' IN SHARE MODE');
   const copy=await captureCustodyRestoreBundle(f);verifyCustodyRestoreWitness(copy);
   const path=join(f.directory,'pitr-files',label+'.json');
   await writeFile(path,copy.rewardFile,{flag:'wx',mode:0o600,flush:true});
   const mark=await onCut();
   const again=await captureCustodyRestoreBundle(f);
   assert(again.manifestBytes.equals(copy.manifestBytes),'Checkpoint changed while fenced.');
   return {copy,path,mark};
  }finally{try{await db.query('ROLLBACK');}finally{db.release();}}
 });
}
async function startBase(){
 await signal('w8-request');
 const backupManifest=parseBackupReceipt((await waitFile('w8-verified',77)).toString('utf8'));
 const bytes=await readSignal('w8-base-manifest',12*1024*1024);assert(bytes&&sha(bytes)===backupManifest);
 const ranges=JSON.parse(bytes)['WAL-Ranges'];assert.equal(ranges.length,1);
 const [{'Timeline':timeline,'Start-LSN':start,'End-LSN':end}]=ranges;
 const base=(await readSignal('w8-base-segments',1024)).toString('utf8').trimEnd().split('\n');
 assert(timeline===1&&lsn(end)>lsn(start)&&base.length>0);
 return {backupManifest,timeline,start,end,base};
}

const one=async(db,sql,args)=>(await db.query(sql,args)).rows[0];
const identity=db=>one(db,`SELECT oid,datname,datdba,datacl::text,
 (SELECT system_identifier::text FROM pg_control_system()) AS system FROM pg_database WHERE datname=current_database()`);
async function mark(db,name){
 assert(['W8_BASE_CLOSED','W8_B','W8_B2'].includes(name));
 const {point}=await one(db,'SELECT pg_create_restore_point($1)::text AS point',[name]);
 const info=await one(db,'SELECT pg_walfile_name($1::pg_lsn) AS file,pg_current_wal_insert_lsn()>=$1::pg_lsn AS inserted',[point]);
 assert(info.inserted&&/^00000001[A-F0-9]{16}$/.test(info.file)&&lsn(point)>0n);
 return {point,file:info.file};
}
async function switchAndArchive(db,point){
 await db.query('SELECT pg_switch_wal()');
 for(let n=0;n<300;n++){
  await healthy();
  const row=await one(db,'SELECT failed_count::int AS failures,last_archived_wal AS latest FROM pg_stat_archiver');
  assert.equal(row.failures,0,'Source failed to archive WAL.');
  if(/^00000001[A-F0-9]{16}$/.test(row.latest)&&row.latest>=point.file)return;
  await delay(100);
 }
 throw Error('WAL did not reach the closed segment.');
}
const replay=db=>one(db,`SELECT current_setting('data_directory') AS directory,current_setting('unix_socket_directories') AS sockets,
 current_setting('listen_addresses') AS listen,current_setting('server_version_num')::int AS version,pg_is_in_recovery() AS recovery,
 current_setting('transaction_read_only') AS "readOnly",current_setting('hot_standby') AS hot,pg_get_wal_replay_pause_state() AS paused,
 EXISTS(SELECT 1 FROM pg_stat_wal_receiver) AS receiver,pg_last_wal_replay_lsn()::text AS lsn,
 current_setting('recovery_target_name') AS target,current_setting('recovery_target_action') AS action,
 current_setting('recovery_target_timeline') AS timeline`);
async function connectPaused(t,point){
 const url=role=>'postgresql://'+role+'@localhost/funded_generation_isolation_test?host='+encodeURIComponent(sockets);
 const target=new pg.Pool({connectionString:url('postgres'),connectionTimeoutMillis:2000,statement_timeout:15000});
 t.after(()=>target.end());
 for(let n=0;n<150;n++){
  await healthy();
  try{
   const state=await replay(target);
   assert(state.recovery&&!state.receiver);
   if(state.paused==='paused'){
    checkReplayPoint(state,point);
    return {target,appUrl:url('isolation_app'),writerUrl:url('isolation_writer'),state};
   }
  }catch(error){if(!['ENOENT','ECONNREFUSED','57P03'].includes(error.code))throw error;}
  await delay(100);
 }
 throw Error('No paused recovery at the named checkpoint.');
}

// Only a nonfinancial QA annotation changes on FILE. The actual economic
// holds are created separately through the unchanged custody journal.
async function addHold(f,journal,seed,label){
 const preparation=await f.prepare(seed);
 const {row}=await journal.reserve({request:preparation.request,quote:await f.quote(preparation)});
 assert(row.signing.consumed&&!row.original&&!row.terminal&&!row.transport);
 await f.rewardStore.transaction(state=>{state.w8PitrCheckpoint={label,reservationId:row.reservationId};});
 return row;
}

export async function recoverAtB(t,f,journal){
 assert.equal(process.platform,'linux');assert.equal(process.geteuid(),0);
 assert.equal(process.env.DEVNET_GENERATION_TEST_DB_GO,'disposable-network-none-unix');
 assert.equal(process.env.FUNDED_QA_PITR,'disposable-pg17-v1');assert.equal(await realpath(root),root);
 const db=f.control,sourceIdentity=await identity(db);
 const settings=await one(db,`SELECT current_setting('data_directory') AS directory,pg_is_in_recovery() AS recovery,
  current_setting('server_version_num')::int AS version,current_setting('wal_level') AS level,current_setting('archive_mode') AS archive,
  current_setting('fsync') AS fsync,pg_size_bytes(current_setting('wal_segment_size'))::int AS size`);
 assert.deepEqual(settings,{directory:'/var/lib/postgresql/data',recovery:false,version:170012,level:'replica',archive:'on',fsync:'on',size:16777216});
 const folder=join(f.directory,'pitr-files');await mkdir(folder,{mode:0o700});assert.equal(await realpath(folder),folder);
 const base=await checkpoint(f,journal,'B0',startBase);
 await switchAndArchive(db,await mark(db,'W8_BASE_CLOSED'));
 const third=await addHold(f,journal,24,'B');
 const chosen=await checkpoint(f,journal,'B',()=>mark(db,'W8_B'));await switchAndArchive(db,chosen.mark);
 const fourth=await addHold(f,journal,25,'B2');
 // B2 is the last awaited FILE write. Only now verify shutdown durability.
 await drainAutomaticRewardTransactions();
 const later=await checkpoint(f,journal,'B2',()=>mark(db,'W8_B2'));await switchAndArchive(db,later.mark);
 const b=chosen.mark.point,b2=later.mark.point;
 assert(lsn(base.mark.end)<lsn(b)&&lsn(b)<lsn(b2)&&chosen.mark.file!==later.mark.file);
 assert(!base.mark.base.includes(chosen.mark.file)&&!base.mark.base.includes(later.mark.file));
 await signal('w8-recover');
 const before=walEntries(await waitFile('w8-wal-before',2048),true);
 const {target,appUrl,writerUrl,state}=await connectPaused(t,b);
 assert.notEqual(appUrl,f.appUrl);assert.notEqual(writerUrl,f.writerUrl);
 assert.deepEqual(await identity(target),sourceIdentity,'Physical source database identity differs.');
 const restored=await captureCustodyRestoreBundle(f,target,chosen.path);
 const facts=verifyCustodyRestoreWitness({...chosen.copy,relations:restored.relations,rewardFile:restored.rewardFile});
 assert.equal(facts.pendingOriginals,1);assert(restored.rewardFile.equals(chosen.copy.rewardFile));
 assert.deepEqual(JSON.parse(restored.rewardFile).w8PitrCheckpoint,{label:'B',reservationId:third.reservationId});
 const cuts=[base,chosen,later];
 for(const [i,cut] of cuts.entries()){
  const rows=JSON.parse(cut.copy.relations['funded_private.custody_reservations']);
  assert.equal(rows.length,i+2);assert.equal(rows.some(r=>r.reservation_id===third.reservationId),i>=1);
  assert.equal(rows.some(r=>r.reservation_id===fourth.reservationId),i===2);
  if(cut!==chosen){
   const wrong=await readFile(cut.path);assert(wrong.equals(cut.copy.rewardFile));
   assert.throws(()=>verifyCustodyRestoreWitness({...chosen.copy,relations:restored.relations,rewardFile:wrong}),/reward FILE differs/);
   assert.throws(()=>verifyCustodyRestoreWitness({...chosen.copy,relations:cut.copy.relations,rewardFile:restored.rewardFile}),/relation differs/);
  }
 }
 return{target,appUrl,writerUrl,third,fourth,async finish(){
  checkReplayPoint(await replay(target),b);
  await signal('w8-recheck');
  const after=walEntries(await waitFile('w8-wal-after',2048),true);
  const fetched=walEntries(await waitFile('w8-fetched',4096),false);
  const proof={...base.mark,b,b2,size:settings.size,before,after,fetched},coverage=checkWalCoverage(proof);
  assert.equal(coverage.pointSegment,chosen.mark.file);assert.equal(coverage.afterSegment,later.mark.file);
  const final=await replay(target);checkReplayPoint(final,b);
  return{...facts,proof,coverage,initial:state,final,databaseOid:sourceIdentity.oid,
   checkpoints:cuts.map(({copy})=>({witness:copy.expectedManifestSha256,file:sha(copy.rewardFile)})),
   qaOnlyFileCheckpoint:true,atomicCutover:false};
 }};
}
