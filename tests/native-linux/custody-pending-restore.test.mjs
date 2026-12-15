import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,access} from 'node:fs/promises';
import {join} from 'node:path';
import pg from 'pg';
import {Keypair} from '@solana/web3.js';
import {custodyIsolatedNativeFixture} from '../helpers/custody-isolated-native-fixture.mjs';
import {captureCustodyRestoreBundle,restoreCustodyBundleIntoDistinctDatabase} from '../helpers/w8-custody-restore-fixture.mjs';
import {createCustodyReservationJournal,consumeCustodyTransportReservation} from '../../server/custody-reservation-journal.mjs';
import {verifyCustodyNativeTransport} from '../../server/custody-native-transport.mjs';
import {decodeCustodyWire,custodyHash} from '../../server/custody-native-costs.mjs';
import {assertDevnetPostgresIsolation} from '../../server/postgres/isolation.mjs';
import {createPostgresStore} from '../../server/postgres-store.mjs';
import {bindCustodyResidentRole,assertCustodyResidentRoleCurrent} from '../../server/custody-resident-role.mjs';

const missingAuthority='/missing-w8-fixture-only/authority';
const scope=row=>({genesisHash:row.request.genesisHash,authority:row.request.authority,reservationId:row.reservationId});
async function pendingFixture(t){
 const f=await custodyIsolatedNativeFixture(t,{residentReferences:{FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE:missingAuthority}});
 const first=await f.prepare(22),second=await f.prepare(23),journal=createCustodyReservationJournal({store:f.store,generation:f.generation});
 const a=await journal.reserve({request:first.request,quote:await f.quote(first)}),quoteB=await f.quote(second),b=await journal.reserve({request:second.request,quote:quoteB});
 const archived=await a.archiveWriter.archive({transactionBase64:f.sign(first)}),preflight=await verifyCustodyNativeTransport({store:f.store,generation:f.generation,original:archived.original});
 assert(preflight,'Actual original native preflight required.');
 const transport=await journal.reserveTransport({original:archived.original,preflight});consumeCustodyTransportReservation(transport.permit,{store:f.store});
 await journal.recordTransportOutcome({permit:transport.permit,outcome:'uncertain'});await journal.drain();
 const events={execute:0,sign:0,send:0};f.sign=()=>{events.sign++;assert.fail('Restore cannot obtain another synthetic signature.');};
 f.connection.sendRawTransaction=async()=>{events.send++;assert.fail('Restore cannot send.');};
 return {f,journal,first,second,a,b,archived,events,quoteB};
}

test('actual isolated PG pending-original and unsigned holds survive a distinct database copy with exact history and no renewed transport',async t=>{
 const {f,journal,a,b,archived,events}=await pendingFixture(t),bundle=await captureCustodyRestoreBundle(f),restored=await restoreCustodyBundleIntoDistinctDatabase(t,f,bundle);
 assert.equal(restored.facts.pendingOriginals,1);assert.equal(restored.facts.financialAdmission,false);assert.equal(restored.facts.liabilityClearance,false);
 for(const name of Object.keys(bundle.relations))assert.deepEqual(restored.restored.relations[name],bundle.relations[name],name);
 const rows=(await restored.control.query('SELECT payload FROM funded_private.custody_reservations ORDER BY reservation_id')).rows.map(r=>r.payload);
 assert.equal(rows.length,2);assert.equal(rows.reduce((sum,r)=>sum+BigInt(r.maximumAuthorityDebitLamports),0n),12146n);
 const original=rows.find(r=>r.reservationId===a.row.reservationId),unsigned=rows.find(r=>r.reservationId===b.row.reservationId);
 assert.deepEqual(original.original,archived.row.original);assert.equal(original.transport.status,'uncertain');assert(original.signing.consumed);
 assert.equal(unsigned.original,undefined);assert(unsigned.signing.consumed);
 assert.equal(decodeCustodyWire(original.original.transactionBase64).wireHash,archived.row.original.wireHash);
 const history=(await restored.control.query('SELECT * FROM funded_private.custody_history WHERE reservation_id=$1',[a.row.reservationId])).rows[0];
 assert.equal(history.signature,original.original.signature);assert.equal(history.transport_state,'uncertain');assert.equal(history.terminal_outcome,null);
 const writer=new pg.Client({connectionString:restored.writerUrl});await writer.connect();
 try{await assert.rejects(assertDevnetPostgresIsolation(writer,{policy:f.policy,component:'custody'}),/session\/database\/server binding differs/);}finally{await writer.end();}
 assert.throws(()=>createPostgresStore(restored.appUrl,{policy:f.policy,env:f.appEnv}),/credential differs/);
 const recovered=await journal.recoverOriginal(scope(a.row));assert.deepEqual(recovered.row.original,original.original);
 const fresh=await verifyCustodyNativeTransport({store:f.store,generation:f.generation,original:recovered.original});assert(fresh);
 assert.equal((await journal.reserveTransport({original:recovered.original,preflight:fresh})).permit,undefined);
 assert.deepEqual(events,{execute:0,sign:0,send:0});
 t.diagnostic(JSON.stringify({scope:'network-none-logical-PG-copy-synthetic-native-original',relations:33,reservations:2,heldLamports:'12146',targetAdmission:false,liveAcceptance:false}));
});

test('actual current custody role refuses an unpinned signer and replaced credential bytes while copied pending originals remain unchanged',async t=>{
 const {f,journal,a,b,events,quoteB}=await pendingFixture(t),bundle=await captureCustodyRestoreBundle(f),restored=await restoreCustodyBundleIntoDistinctDatabase(t,f,bundle);
 const binding=await bindCustodyResidentRole({resident:f.custodyOwner,signerPublicKey:a.row.request.authority});
 await assert.rejects(access(missingAuthority));
 await assert.rejects(bindCustodyResidentRole({resident:f.custodyOwner,signerPublicKey:String(Keypair.fromSeed(new Uint8Array(32).fill(99)).publicKey)}),/pinned resident key reference/);
 const path=join(f.directory,'credential','database-url'),before=await readFile(path);
 try{
  await writeFile(path,restored.writerUrl+'\n');
  await assert.rejects(assertCustodyResidentRoleCurrent(binding),/credential|pin|current/i);
  const input={scope:{...scope(b.row),requestHash:b.row.requestHash,messageHash:b.row.messageHash,quoteHash:custodyHash(b.row.quote)},
   quote:quoteB,operation:'custody-sign',signerPublicKey:b.row.request.authority};
  await assert.rejects(journal.inspectSourceAdmission(input),/credential|pin|current/i);
 }finally{await writeFile(path,before);}
 await assertCustodyResidentRoleCurrent(binding);
 const after=await captureCustodyRestoreBundle(f,restored.control,restored.rewardPath);
 for(const name of Object.keys(bundle.relations))assert.deepEqual(after.relations[name],bundle.relations[name]);
 assert.deepEqual(events,{execute:0,sign:0,send:0});await assert.rejects(access(missingAuthority));
 t.diagnostic(JSON.stringify({scope:'fixture-only-mounted-credential-byte-drift-and-public-role-binding',realPasswordRotation:false,realAuthorityRotation:false,keyOpens:0,liveAcceptance:false}));
});
