import test from 'node:test';
import assert from 'node:assert/strict';
import {requireCustodySourceAdmissionInspection,requireCustodyJournalInspection,requireCustodyJournalMutation} from '../server/custody-reservation-journal.mjs';

test('serialized source inspection facts and caller work cannot obtain a journal capability',()=>{
 for(const value of [{},Object.freeze({}),{financialAdmission:true},{reservationId:'qa',quoteHash:'f'.repeat(64)},()=>({row:{}})]){
  assert.throws(()=>requireCustodySourceAdmissionInspection(value),/actual owned custody source admission inspection/i);
  assert.throws(()=>requireCustodyJournalInspection(value),/actual private custody source inspection/i);
  assert.throws(()=>requireCustodyJournalMutation(value),/actual private custody journal transition/i);
 }
});
