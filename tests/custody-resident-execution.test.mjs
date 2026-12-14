import test from 'node:test';
import assert from 'node:assert/strict';
import {createCustodyResidentExecution} from '../server/custody-resident-execution.mjs';
test('custody execution refuses caller stores, transport callbacks and copied reader owners before access',async()=>{
 let touched=0;
 for(const name of ['store','connection','send','sign','journal','env']){
  const options={resident:{}};Object.defineProperty(options,name,{enumerable:true,get(){touched++;throw Error('Caller custody override read');}});
  await assert.rejects(createCustodyResidentExecution(options),/exact/i);
 }
 await assert.rejects(createCustodyResidentExecution({resident:{get store(){touched++;throw Error('Caller store read');}}}),/actual private isolated/i);
 assert.equal(touched,0);
});
