import test from 'node:test';
import assert from 'node:assert/strict';
import {xBatchId,xClaimPayoutExpectation,xScheduleClaims,xClaimScheduleId} from '../server/v3-x-claim-batch.mjs';

const sources=['A','B','C'];
const batchId=xBatchId(sources);
const claim=(key,amount)=>({amountLamports:amount,fundingSignature:`fund-${key}`,batchId});
const schedule={sourceId:batchId,batch:{sources:sources.map((source,i)=>({source,amount:String(10+i),fundingSignature:`fund-${source}`}))}};

test('batch id is stable for any order and differs for another member set', () => {
  assert.equal(xBatchId(['C','A','B']),batchId);
  assert.notEqual(xBatchId(['A','B']),batchId);
});

test('single claims expect their own amount and funding', () => {
  const single={amountLamports:'7',fundingSignature:'f'};
  assert.deepEqual(xClaimPayoutExpectation('A',single,{}),{ok:true,sourceId:'A',total:'7',fundingSignature:'f'});
  assert.equal(xClaimScheduleId('A',single),'direct:x:A');
});

test('batched claims expect the summed payout under the batch schedule', () => {
  assert.equal(xClaimScheduleId('B',claim('B','11')),`direct:x:${batchId}`);
  const result=xClaimPayoutExpectation('B',claim('B','11'),schedule);
  assert.deepEqual(result,{ok:true,sourceId:batchId,total:'33',fundingSignature:'fund-A'});
});

test('a batch record that disagrees with its member claim is rejected', () => {
  assert.equal(xClaimPayoutExpectation('B',claim('B','99'),schedule).ok,false);
  assert.equal(xClaimPayoutExpectation('B',{...claim('B','11'),fundingSignature:'other'},schedule).ok,false);
  assert.equal(xClaimPayoutExpectation('B',claim('B','11'),{...schedule,sourceId:'xbother'}).ok,false);
  assert.equal(xClaimPayoutExpectation('B',claim('B','11'),{sourceId:batchId,batch:{sources:[schedule.batch.sources[1],schedule.batch.sources[0],schedule.batch.sources[2]]}}).ok,false);
  assert.equal(xClaimPayoutExpectation('B',claim('B','11'),undefined).ok,false);
});

test('schedule claims resolve a single claim or every batch member', () => {
  const state={v3XClaims:{A:claim('A','10'),B:claim('B','11'),C:claim('C','12'),Z:{amountLamports:'5'}}};
  assert.equal(xScheduleClaims(state,{sourceId:batchId}).length,3);
  assert.deepEqual(xScheduleClaims(state,{sourceId:'Z'}),[state.v3XClaims.Z]);
  assert.deepEqual(xScheduleClaims(state,{sourceId:'missing'}),[]);
});
