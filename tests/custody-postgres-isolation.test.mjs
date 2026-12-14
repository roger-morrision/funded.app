import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {createCustodyReservationRepository} from '../server/postgres/custody-reservations.mjs';
import {createPairedClaimRepository} from '../server/postgres/paired-claims.mjs';
import {createCustodyHistoryReader,requireCustodyHistoryRecord} from '../server/postgres/custody-history.mjs';

test('custody repositories require private SQL isolation checks before obtaining a connection',()=>{
 let touched=0;const options={pool:{connect(){touched++;throw Error('connection accessed');}},ensureReady:async()=>{},assertOwned(){},onPoison(){}};
 assert.throws(()=>createCustodyReservationRepository(options),/isolation/i);
 assert.throws(()=>createPairedClaimRepository(options),/isolation/i);
 assert.throws(()=>createCustodyHistoryReader(options),/isolated/i);assert.equal(touched,0);
});

test('readonly custody history omits custody material and rejects forged references and unsent signatures',async()=>{
 const authority=String(Keypair.fromSeed(new Uint8Array(32).fill(7)).publicKey),scope={reservationId:'a'.repeat(64),genesisHash:'devnet-genesis',generationId:'test-generation',authority};
 const row={reservation_id:scope.reservationId,genesis_hash:scope.genesisHash,generation_id:scope.generationId,authority,family:'paired',intent_id:'b'.repeat(64),intent_hash:'b'.repeat(64),phase:'funding',resource_key:'native-resource',message_hash:'c'.repeat(64),wire_hash:null,revision:'1',required_signer_public_keys:[authority],contribution_signer_public_keys:[],original_archived:false,transport_state:null,signature:null,terminal_outcome:null,terminal_slot:null,funding_event:null};
 const sql=[],checks=[],client={async query(text){sql.push(text);return text==='COMMIT'?{command:'COMMIT'}:text==='ROLLBACK'?{command:'ROLLBACK'}:{rows:text.startsWith('SELECT ')?[structuredClone(row)]:[]};},release(){}};
 const reader=createCustodyHistoryReader({pool:{connect:async()=>client},ensureReady:async()=>{},assertOwned(){},assertIsolation:async(_client,pins)=>checks.push({...pins,queries:sql.length})});
 const {record,reference}=await reader.read(scope);assert.equal(record.financialAdmission,false);assert.equal(checks.length,2);assert.equal(checks[0].queries,0);assert.equal(sql[0],'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');assert(sql[1].includes('FROM funded_private.custody_history'));assert(!sql[1].includes('payload'));assert.equal(checks[1].queries,2);
 assert(!['transactionBase64','contributions','request','quote','messageBase64'].some(k=>Object.hasOwn(record,k)));assert.throws(()=>requireCustodyHistoryRecord(reference,{store:{}}),/actual owned/i);assert.throws(()=>requireCustodyHistoryRecord({...reference},{store:{}}),/actual owned/i);
 row.signature='1'.repeat(64);await assert.rejects(reader.read(scope),/unsent custody signature/i);await assert.rejects(reader.read(scope),/uncertain/i);
});

test('readonly custody history refuses isolation drift and rolls back without issuing a reference',async()=>{
 let calls=0;const sql=[],client={async query(text){sql.push(text);return{command:text,rows:[]};},release(){}};
 const reader=createCustodyHistoryReader({pool:{connect:async()=>client},ensureReady:async()=>{},assertOwned(){},assertIsolation:async()=>{if(++calls===2)throw Error('actual ACL drift');}});
 await assert.rejects(reader.read({reservationId:'a'.repeat(64),genesisHash:'devnet',generationId:'generation',authority:String(Keypair.generate().publicKey)}),/ACL drift/);assert.equal(sql.at(-1),'ROLLBACK');assert(!sql.includes('COMMIT'));
});

test('readonly history rejects incomplete archive and terminal projections without exposing a status reference',async()=>{
 const authority=String(Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey),scope={reservationId:'a'.repeat(64),genesisHash:'devnet',generationId:'generation',authority},row={reservation_id:scope.reservationId,genesis_hash:scope.genesisHash,generation_id:scope.generationId,authority,family:'paired',intent_id:'b'.repeat(64),intent_hash:'b'.repeat(64),phase:'funding',resource_key:'native-resource',message_hash:'c'.repeat(64),wire_hash:null,revision:'1',required_signer_public_keys:[authority],contribution_signer_public_keys:[],original_archived:true,transport_state:null,signature:null,terminal_outcome:null,terminal_slot:null,funding_event:null};
 const reader=createCustodyHistoryReader({pool:{connect:async()=>({query:async text=>text.startsWith('SELECT ')?{rows:[row]}:{command:text},release(){}})},ensureReady:async()=>{},assertOwned(){},assertIsolation:async()=>{}});
 await assert.rejects(reader.read(scope),/archive.*projection|projection.*archive/i);
});
