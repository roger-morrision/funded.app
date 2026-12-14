import test from 'node:test';
import assert from 'node:assert/strict';
import {createCustodyPreparationProducer,requireCustodyPreparationMutation} from '../server/custody-preparation-producer.mjs';
test('typed custody preparation refuses caller grants, native readers and cloned writer owners before getters',()=>{
 let reads=0;for(const name of ['store','quote','connection','build','env']){
  const input={custodyResident:{}};Object.defineProperty(input,name,{enumerable:true,get(){reads++;throw Error('Caller preparation callback read');}});
  assert.throws(()=>createCustodyPreparationProducer(input),/exact/i);
 }
 assert.throws(()=>createCustodyPreparationProducer({custodyResident:{get store(){reads++;throw Error('Copied writer read');}}}),/actual private isolated/i);
 assert.throws(()=>requireCustodyPreparationMutation(()=>({financialAdmission:true})),/actual private/i);assert.equal(reads,0);
});
