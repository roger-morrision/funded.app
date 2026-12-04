import assert from 'node:assert/strict';
import test from 'node:test';
import {isFinalizedNoFeeCollection} from '../server/v3-no-fee-collection.mjs';

const SIG='S'.repeat(88);
const base=(over={})=>({slot:10,transaction:{signatures:[SIG]},meta:{err:null,fee:5000,
  preBalances:[100000,5,7],postBalances:[95000,5,7],
  logMessages:['Program X invoke [1]','Program log: Instruction: CollectCreatorFeeV2','Program log: No creator fee to collect'],...over}});
const conn=tx=>({getTransaction:async()=>tx});

test('a finalized collect with no fee and only the network fee paid is recognized', async()=>{
  assert.deepEqual(await isFinalizedNoFeeCollection({connection:conn(base()),signature:SIG}),{slot:10});
});

test('a collect that moved SOL is not treated as empty', async()=>{
  const tx=base({postBalances:[95000,5,5007]});
  assert.equal(await isFinalizedNoFeeCollection({connection:conn(tx),signature:SIG}),false);
});

test('a failed or unrelated transaction is not treated as empty', async()=>{
  assert.equal(await isFinalizedNoFeeCollection({connection:conn(base({err:{}})),signature:SIG}),false);
  assert.equal(await isFinalizedNoFeeCollection({connection:conn(base({logMessages:['Program log: Instruction: Transfer']})),signature:SIG}),false);
  assert.equal(await isFinalizedNoFeeCollection({connection:conn(null),signature:SIG}),false);
});
