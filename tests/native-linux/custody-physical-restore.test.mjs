// One dedicated W8 rehearsal. All signatures are synthetic fixture inputs.
// No provider, resident key read, live send, operational cutover or PITR.
import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import pg from 'pg';
import {custodyIsolatedNativeFixture} from '../helpers/custody-isolated-native-fixture.mjs';
import {rehearsePhysicalRestore} from '../helpers/w8-custody-physical-fixture.mjs';
import {createCustodyReservationJournal,consumeCustodyTransportReservation} from '../../server/custody-reservation-journal.mjs';
import {verifyCustodyNativeTransport} from '../../server/custody-native-transport.mjs';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';
import {assertDevnetPostgresIsolation} from '../../server/postgres/isolation.mjs';
import {createPostgresStore} from '../../server/postgres-store.mjs';

test('verified physical PG17 backup preserves pending custody originals, holds, FILE, grants and sequences without authorizing the restored endpoint',async t=>{
 assert.equal(process.env.FUNDED_QA_PHYSICAL_RESTORE,'disposable-pg17-v1','Dedicated physical restore runner required.');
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
 const {target,appUrl,writerUrl,evidence}=await rehearsePhysicalRestore(t,f);
 const rows=(await target.query('SELECT payload FROM funded_private.custody_reservations')).rows.map(r=>r.payload);
 assert.equal(rows.length,2);
 const signed=rows.find(r=>r.reservationId===a.row.reservationId),held=rows.find(r=>r.reservationId===b.row.reservationId);
 assert.deepEqual(signed.original,archived.row.original);
 assert.equal(decodeCustodyWire(signed.original.transactionBase64).wireHash,archived.row.original.wireHash);
 assert.equal(signed.transport.status,'uncertain');assert(signed.signing.consumed&&!signed.terminal);
 assert(held.signing.consumed&&!held.original&&!held.terminal);
 const heldLamports=rows.reduce((sum,r)=>sum+BigInt(r.maximumAuthorityDebitLamports),0n);
 assert.equal(heldLamports,12146n);
 const aliases=(await target.query('SELECT DISTINCT reservation_id FROM funded_private.custody_reservation_aliases')).rows;
 assert.deepEqual(aliases.map(r=>r.reservation_id).sort(),[a.row.reservationId,b.row.reservationId].sort());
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
 assert.equal(evidence.financialAdmission,false);assert.equal(evidence.liabilityClearance,false);
 await writeFile('/tmp/pgsocket/w8-evidence',JSON.stringify({...evidence,heldLamports:String(heldLamports),
  reservationCount:rows.length,oldAppCredentialRefused:true,physicalClusterVerified:true,pitr:false,atomicCutover:false}),
  {flag:'wx',mode:0o644});
}
