import test from 'node:test';
import assert from 'node:assert/strict';
import {createCustodyPreparedExecution} from '../server/custody-prepared-execution.mjs';
test('prepared execution refuses caller transaction builders and unowned writer labels before any callbacks',async()=>{
 let reads=0;for(const name of ['prepare','store','sign','send','quote','env']){
  const options={custodyResident:{}};Object.defineProperty(options,name,{enumerable:true,get(){reads++;throw Error('Caller prepared-execution callback read');}});
  await assert.rejects(createCustodyPreparedExecution(options),/exact/i);
 }
 await assert.rejects(createCustodyPreparedExecution({custodyResident:{get store(){reads++;throw Error('Caller writer read');}}}),/actual private isolated/i);assert.equal(reads,0);
});
