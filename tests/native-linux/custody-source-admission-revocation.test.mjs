// Final source freshness must survive real SQL lock waits. No key/sign/send.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {custodyLaunchSetupFixture} from '../helpers/custody-launch-setup-fixture.mjs';
import {createCustodyReservationJournal} from '../../server/custody-reservation-journal.mjs';
import {verifyCustodyNativeQuote,custodyHash} from '../../server/custody-native-costs.mjs';
import {assertDevnetGenerationSourcePermit} from '../../server/devnet-generation-admission.mjs';
import pg from 'pg';

for(const mode of ['file','release'])test('actual source permit refuses '+mode+' revocation while final payer lock is pending',async t=>{
 const f=await custodyLaunchSetupFixture(t),journal=createCustodyReservationJournal({store:f.store,generation:f.generation});t.after(async()=>{journal.stop();await journal.drain();});
 const quote=await verifyCustodyNativeQuote({store:f.store,generation:f.generation,request:f.request});assert(quote);const saved=await journal.reserve({request:f.request,quote}),row=saved.row;
 const request={source:{kind:'protected-v3-launch-setup',mint:f.request.sources[0].mint},operation:'custody-sign',family:'reward',intentId:f.request.intentId,intentHash:f.request.intentHash,phase:'vault',messageHash:row.messageHash,reservationId:row.reservationId,quoteHash:custodyHash(row.quote),signerPublicKey:f.request.authority},permit=await f.generation.requireSource(request),lock=await f.control.connect();
 await lock.query('BEGIN');await lock.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['custody-payer:'+f.request.genesisHash+':'+f.request.authority]);let pending;
 try{
  pending=assertDevnetGenerationSourcePermit({generation:f.generation,permit,...request,store:f.store,rewardStore:f.rewardStore});void pending.catch(()=>{});
  let waiting=false;for(let n=0;n<250;n++){const result=await f.control.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename='isolation_writer' AND wait_event_type='Lock'");if(result.rows[0].n){waiting=true;break;}await new Promise(resolve=>setTimeout(resolve,20));}assert(waiting,'Final payer lock reached.');
  if(mode==='file'){const path=f.residentEnv.AUTOMATIC_REWARD_STORE_PATH,file=JSON.parse(await readFile(path,'utf8'));delete file.devnetGeneration;await writeFile(path,JSON.stringify(file));}
  else await f.control.query("UPDATE funded_private.generation_registry SET payload=jsonb_set(payload,'{activeRuntimeReleaseDigest}',to_jsonb($1::text)) WHERE entity_key='active'",['f'.repeat(64)]);
  await lock.query('COMMIT');await assert.rejects(pending,/FILE|marker|release|active|namespace/i);
  const retained=(await f.control.query('SELECT payload FROM funded_private.custody_reservations WHERE reservation_id=$1',[row.reservationId])).rows[0].payload;assert.deepEqual(retained,row);assert.equal(retained.signerInvocations,undefined);assert.equal(retained.original,undefined);
 }finally{await lock.query('ROLLBACK');lock.release();if(pending)await Promise.allSettled([pending]);}
});

test('final source inspection retains the shared operator release lock through its actual SQL finalizer',async t=>{
 const query=pg.Client.prototype.query,inspections=new WeakSet(),entered=Promise.withResolvers(),release=Promise.withResolvers();let armed=false;
 t.mock.method(pg.Client.prototype,'query',function(...args){const sql=typeof args[0]==='string'?args[0]:args[0]?.text;if(/^BEGIN/.test(sql||'')){inspections.delete(this);if(sql==='BEGIN READ ONLY')inspections.add(this);}if(sql==='COMMIT'&&inspections.has(this)&&armed){armed=false;entered.resolve();return release.promise.then(()=>query.apply(this,args));}return query.apply(this,args);});
 const f=await custodyLaunchSetupFixture(t),journal=createCustodyReservationJournal({store:f.store,generation:f.generation});t.after(async()=>{journal.stop();await journal.drain();});const quote=await verifyCustodyNativeQuote({store:f.store,generation:f.generation,request:f.request}),saved=await journal.reserve({request:f.request,quote}),row=saved.row;
 const request={source:{kind:'protected-v3-launch-setup',mint:f.request.sources[0].mint},operation:'custody-sign',family:'reward',intentId:f.request.intentId,intentHash:f.request.intentHash,phase:'vault',messageHash:row.messageHash,reservationId:row.reservationId,quoteHash:custodyHash(row.quote),signerPublicKey:f.request.authority},permit=await f.generation.requireSource(request),operator=await f.control.connect();let pending,exclusive;
 try{
  armed=true;pending=assertDevnetGenerationSourcePermit({generation:f.generation,permit,...request,store:f.store,rewardStore:f.rewardStore});void pending.catch(()=>{});await entered.promise;
  await operator.query('BEGIN');const pid=(await operator.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;assert.equal((await operator.query('SELECT pg_try_advisory_xact_lock(81730421) AS acquired')).rows[0].acquired,false,'Final inspection must still hold the shared release lock before COMMIT.');
  exclusive=operator.query('SELECT pg_advisory_xact_lock(81730421)');void exclusive.catch(()=>{});let waiting=false;for(let n=0;n<250;n++){const status=await f.control.query("SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1",[pid]);if(status.rows[0]?.wait_event_type==='Lock'){waiting=true;break;}await new Promise(resolve=>setTimeout(resolve,20));}assert(waiting,'Competing actual exclusive operator release lock must wait.');
  release.resolve();assert.equal(await pending,true);await exclusive;await operator.query('COMMIT');assert.deepEqual((await f.control.query('SELECT payload FROM funded_private.custody_reservations WHERE reservation_id=$1',[row.reservationId])).rows[0].payload,row);
 }finally{release.resolve();if(pending)await Promise.allSettled([pending]);if(exclusive)await Promise.allSettled([exclusive]);await operator.query('ROLLBACK');operator.release();}
});
