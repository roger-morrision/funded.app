import test from 'node:test';
import assert from 'node:assert/strict';
import * as journal from '../server/custody-reservation-journal.mjs';
import {readLockedCustodyMetadata} from '../server/postgres/custody-reservations.mjs';
const scope={genesisHash:'synthetic-genesis',authority:'synthetic-authority'};
const hold=kind=>({kind,preparationId:'a'.repeat(64),maximumAuthorityDebitLamports:'10000',mint:'synthetic-mint',signature:'synthetic-signature',binding:scope});
const metadata=rows=>readLockedCustodyMetadata(async sql=>{
 if(sql.includes('SELECT h.payload'))return{rows:rows.map(payload=>({payload}))};
 if(sql.includes('FROM funded_private.custody_reservations WHERE'))return{rows:[]};throw Error('Unexpected metadata query');
},scope,[scope.authority]);

test('promotion vault capacity refuses public generation balance and ready labels before admitting a hold',async()=>{
 assert.equal(typeof journal.inspectPromotionVaultBudget,'function');
 for(const generation of [{},{financialAdmission:true},{publicDescriptor:()=>({ready:true})}])
  await assert.rejects(journal.inspectPromotionVaultBudget({store:{},generation,balance:{authority:scope.authority,amountLamports:'9000000000'},maximumDebitLamports:10000}),/actual|private|generation/i);
 assert.throws(()=>journal.requireStandardVaultCapacity({maximumAuthorityDebitLamports:'10000'},{row:hold('promotion-v3-launch-send')}),/actual|vault|capacity/i);
});

test('locked launch metadata preserves distinct promotion and Standard holds for the common payer budget',async()=>{
 const standard=hold('standard-v3-launch-send'),promotion=hold('promotion-v3-launch-send'),rows=await metadata([standard,promotion]);
 assert.deepEqual(rows.map(r=>[r.family,r.reservationId]),[['standard-launch','standard-hold:'+standard.preparationId],['promotion-launch','promotion-hold:'+promotion.preparationId]]);
 assert.equal(rows[0].launchHold,standard);assert.equal(rows[1].launchHold,promotion);assert(rows.every(r=>r.terminalSlot===null&&r.maximumAuthorityDebitLamports==='10000'));
});

test('locked launch metadata refuses an unknown hold family instead of treating it as Standard',async()=>{
 await assert.rejects(metadata([hold('caller-approved-promotion')]),/kind|hold|family/i);
});
