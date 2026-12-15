import test from 'node:test';
import assert from 'node:assert/strict';
import {requireCustodySourceAdmissionInspection,requireCustodyJournalInspection,requireCustodyJournalMutation} from '../server/custody-reservation-journal.mjs';

test('custody capability constructors reject labels copied stores forwarding facades and callbacks',async()=>{
 const {createCustodyReservationJournal,requireCustodyReservation,requireArchivedCustodyOriginal,requireCustodySignerInvocation,requireArchivedCustodyContribution,requireCustodyTransportReservation}=await import('../server/custody-reservation-journal.mjs');
 const read=async()=>({}),update=async fn=>fn({});
 for(const store of [{read,update,databaseUrl:'postgresql://fake'},{read:()=>read(),update:fn=>update(fn)},{financialAdmission:true,pool:{query:async()=>({rows:[]})}}])assert.throws(()=>createCustodyReservationJournal({store}),/actual|owned|repository/i);
 for(const fake of [{archived:true},{commitAcknowledged:true},Object.freeze({nativeVerified:true}),()=>true]){
  assert.throws(()=>requireCustodyReservation(fake,{}),/actual|owned|custody|reservation/i);assert.throws(()=>requireArchivedCustodyOriginal(fake,{}),/actual|owned|original|archive/i);
  for(const validate of [requireCustodySignerInvocation,requireArchivedCustodyContribution,requireCustodyTransportReservation])assert.throws(()=>validate(fake,{}),/actual|owned|custody/i);
 }
});

test('serialized source inspection facts and caller work cannot obtain a journal capability',()=>{
 for(const value of [{},Object.freeze({}),{financialAdmission:true},{reservationId:'qa',quoteHash:'f'.repeat(64)},()=>({row:{}})]){
  assert.throws(()=>requireCustodySourceAdmissionInspection(value),/actual owned custody source admission inspection/i);
  assert.throws(()=>requireCustodyJournalInspection(value),/actual private custody source inspection/i);
  assert.throws(()=>requireCustodyJournalMutation(value),/actual private custody journal transition/i);
 }
});
