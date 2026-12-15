// Named-point recovery in disposable PG17. All signatures are synthetic fixture inputs.
// No provider, resident key read, live send, operational cutover or real reward payout.
import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import pg from 'pg';
import {custodyIsolatedNativeFixture} from '../helpers/custody-isolated-native-fixture.mjs';
import {recoverAtB} from '../helpers/w8-custody-pitr-fixture.mjs';
import {createCustodyReservationJournal,consumeCustodyTransportReservation} from '../../server/custody-reservation-journal.mjs';
import {verifyCustodyNativeTransport} from '../../server/custody-native-transport.mjs';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';
import {assertDevnetPostgresIsolation} from '../../server/postgres/isolation.mjs';
import {createPostgresStore} from '../../server/postgres-store.mjs';

test('archived WAL pauses PostgreSQL exactly at W8_B with three custody holds and the matching QA reward FILE checkpoint',async t=>{
 assert.equal(process.env.FUNDED_QA_PITR,'disposable-pg17-v1','Dedicated PITR runner required.');
 try{await exercise(t);}catch(error){
  // Only the first error code and bounded source locations may leave QA.
  const code=/^[A-Z0-9_]{1,36}$/.test(error.code)?error.code:null;
  const frames=String(error.stack||'').split('\n').filter(s=>/^ +at /.test(s))
   .map(s=>s.match(/\/work\/[A-Za-z0-9_.\/-]+:[0-9]+:[0-9]+/)?.[0]).filter(Boolean).slice(0,7).map(s=>s.slice(0,140));
  await writeFile('/tmp/pgsocket/w8-failure',JSON.stringify({code,frames}),{flag:'wx',mode:0o600}).catch(()=>{});
  throw error;
 }
});

async function exercise(t){
 const f=await custodyIsolatedNativeFixture(t,{residentReferences:{FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE:'/missing-w8-fixture-only/authority'}});
 const journal=createCustodyReservationJournal({store:f.store,generation:f.generation});
 const first=await f.prepare(22),second=await f.prepare(23);
 const a=await journal.reserve({request:first.request,quote:await f.quote(first)});
 const b=await journal.reserve({request:second.request,quote:await f.quote(second)});
 const archived=await a.archiveWriter.archive({transactionBase64:f.sign(first)});
 f.sign=()=>assert.fail('No additional signature during restore.');
 f.connection.sendRawTransaction=async()=>assert.fail('No submission during restore.');
 const preflight=await verifyCustodyNativeTransport({store:f.store,generation:f.generation,original:archived.original});
 assert(preflight);
 const transport=await journal.reserveTransport({original:archived.original,preflight});
 consumeCustodyTransportReservation(transport.permit,{store:f.store});
 await journal.recordTransportOutcome({permit:transport.permit,outcome:'uncertain'});
 await journal.drain();
 const {target,appUrl,writerUrl,third,fourth,finish}=await recoverAtB(t,f,journal);
 const rows=(await target.query('SELECT payload FROM funded_private.custody_reservations')).rows.map(r=>r.payload);
 assert.equal(rows.length,3);assert(!rows.some(r=>r.reservationId===fourth.reservationId));
 const signed=rows.find(r=>r.reservationId===a.row.reservationId),held=rows.find(r=>r.reservationId===b.row.reservationId);
 assert.deepEqual(signed.original,archived.row.original);
 assert.equal(decodeCustodyWire(signed.original.transactionBase64).wireHash,archived.row.original.wireHash);
 assert.equal(signed.transport.status,'uncertain');assert(signed.signing.consumed&&!signed.terminal);
 assert(held.signing.consumed&&!held.original&&!held.terminal);
 const heldLamports=rows.reduce((sum,r)=>sum+BigInt(r.maximumAuthorityDebitLamports),0n);
 const originals=[a.row,b.row,third];
 assert.equal(heldLamports,originals.reduce((sum,r)=>sum+BigInt(r.maximumAuthorityDebitLamports),0n));
 assert(heldLamports>12146n);
 assert.deepEqual(rows.find(r=>r.reservationId===third.reservationId),third);
 const aliases=(await target.query('SELECT DISTINCT reservation_id FROM funded_private.custody_reservation_aliases')).rows;
 assert.deepEqual(aliases.map(r=>r.reservation_id).sort(),originals.map(r=>r.reservationId).sort());
 const history=(await target.query('SELECT * FROM funded_private.custody_history WHERE reservation_id=$1',[signed.reservationId])).rows[0];
 assert.equal(history.signature,signed.original.signature);assert.equal(history.transport_state,'uncertain');assert.equal(history.terminal_outcome,null);
 // A physical copy shares the source system identifier and database name.
 // Catalog checks should still pass. The changed socket URL must fail the
 // original application policy before any new store can be constructed.
 for(const [component,connectionString] of [['app',appUrl],['custody',writerUrl]]){
  const client=new pg.Client({connectionString,connectionTimeoutMillis:2000});await client.connect();
  try{
   await assertDevnetPostgresIsolation(client,{policy:f.policy,component});
   if(component==='app')await assert.rejects(client.query('SELECT payload FROM funded_private.custody_reservations'),error=>error.code==='42501');
  }finally{await client.end();}
 }
 assert.throws(()=>createPostgresStore(appUrl,{policy:f.policy,env:f.appEnv}),/app reader credential differs/);
 const evidence=await finish();assert.equal(evidence.financialAdmission,false);assert.equal(evidence.liabilityClearance,false);
 await writeFile('/tmp/pgsocket/w8-evidence',JSON.stringify({...evidence,heldLamports:String(heldLamports),
  reservationCount:rows.length,oldAppCredentialRefused:true,physicalClusterVerified:true,pitr:true,atomicCutover:false}),
  {flag:'wx',mode:0o644});
}
