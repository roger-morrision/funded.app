import test from 'node:test';
import assert from 'node:assert/strict';
import {createCustodyResidentService} from '../server/custody-resident-service.mjs';
test('resident runtime composition refuses caller stores and copied writer labels before any dependency getter',async()=>{
 let reads=0;const options={custodyResident:{}};Object.defineProperty(options,'env',{enumerable:true,get(){reads++;throw Error('Caller environment read');}});
 await assert.rejects(createCustodyResidentService(options),/exact/i);
 await assert.rejects(createCustodyResidentService({custodyResident:{get store(){reads++;throw Error('Caller writer read');}}}),/actual private isolated/i);assert.equal(reads,0);
});
