import assert from 'node:assert/strict';
import test from 'node:test';
import {createReserveLoader} from '../src/features/rewards/reserve-loader.js';
test('partial directory coverage keeps verified scoped rows usable without claiming the directory is ready',async()=>{
  const app={apiRequest:async()=>({available:true,data:{cluster:'devnet',coverage:{complete:false,total:2,checked:1,pendingMints:['slow']},
    reserves:[{mint:'fast',verified:true},{mint:'slow',verified:false,status:'unavailable'}]}})};
  await createReserveLoader(app,()=>{})();
  assert.equal(app.communityReserveStatus,'partial');
  assert.equal(app.communityReserveStates.get('fast'),'ready');
  assert.equal(app.communityReserveStates.get('slow'),'unavailable');
});
