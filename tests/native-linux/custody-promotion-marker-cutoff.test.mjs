// Real isolated PostgreSQL writer, transaction and payer lock. Only the
// producer and capacity guards use synthetic facts. No launch or RPC here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {devnetIsolationFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {markerFixture} from '../helpers/custody-promotion-marker-cutoff.mjs';

test('promotion marker cannot commit after a real PostgreSQL payer lock outlasts the sealed consent',async t=>{
 const {control,writer}=await devnetIsolationFixture(t);
 const now=async()=>Number((await control.query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS ms')).rows[0].ms);
 const seed=async f=>writer.query("INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES('custodyPreparations',$1,$2::jsonb)",[f.consent.preparationId,JSON.stringify(f.consent)]);
 const read=async id=>(await writer.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='custodyPreparations' AND entity_key=$1",[id])).rows[0]?.payload;
 const owner=await control.connect();
 let pending,blocked;
 try{
  await owner.query('BEGIN');
  const pid=(await owner.query('SELECT pg_backend_pid() AS id')).rows[0].id;
  const deadline=await now()+5000,f=markerFixture(writer,deadline),{genesisHash,authority}=f.marker.binding;
  await seed(f);
  await owner.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['custody-payer:'+genesisHash+':'+authority]);
  pending=f.submit();void pending.catch(()=>{});
  // Observe the writer actually blocked by our session before the cutoff.
  // A slow start must fail the test, not count as the intended lock race.
  while(await now()<deadline){
   const result=await control.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
    AND usename='isolation_writer' AND wait_event_type='Lock' AND $1=ANY(pg_blocking_pids(pid))`,[pid]);
   if(result.rowCount===1){blocked=result.rows[0].pid;break;}
   await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert(blocked&&f.times.length===1&&f.times[0]<deadline&&await now()<deadline,'Writer must reach the payer lock before expiry.');
  await owner.query('SELECT pg_sleep(greatest(0, $1::bigint/1000.0-extract(epoch FROM clock_timestamp()))::double precision)',[deadline]);
  assert(await now()>=deadline);
  await owner.query('COMMIT');
  await assert.rejects(pending,/promotion consent expired or changed before marker insertion/i);
  assert.equal(await read(f.marker.preparationId),undefined);
  assert.deepEqual(await read(f.consent.preparationId),f.consent);
 }finally{
  try{await owner.query('ROLLBACK');}finally{owner.release();await pending?.catch(()=>{});}
 }
 // A fresh, distinct approved original still inserts once through the same
 // writer permissions, and previous-row recovery is strictly read-only.
 const other=markerFixture(writer,await now()+60000,{label:'distinct'});
 await seed(other);await other.submit();await other.submit();
 assert.deepEqual(await read(other.marker.preparationId),other.marker);
 assert.deepEqual(await read(other.consent.preparationId),other.consent);
});
