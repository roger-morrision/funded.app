import test from 'node:test';
import assert from 'node:assert/strict';
import {readStatus} from '../src/features/growth/status-page.js';

const now=new Date().toISOString();
const healthy={
  '/api/status':{cluster:'devnet',build:'8baa94dbc2eb',observedAt:now,settlementVerified:true,
    checks:[{id:'storage',status:'operational'},{id:'network',status:'operational'}]},
  '/api/indexer/status':{status:'ready',indexedLaunches:27,lastIndexedAt:now},
  '/api/buyback/status':{refreshing:false,dashboard:{status:'verified'}},
  '/api/daily-bonus/dashboard?category=all&page=1':{scoringBasis:'common-usd-v2',serverTime:now,snapshots:650,
    pool:{status:'awaiting-finalized-common-usd'},worker:{status:'active',failures:[]},unavailableReceipts:0,unavailableSnapshots:0},
  '/api/analytics/summary':{freshness:now},
};
async function rows(overrides={}){
  const data={...healthy,...overrides};
  return Object.fromEntries((await readStatus(async path=>data[path]??null)).map(([name,state,detail])=>[name,{state,detail}]));
}

test('a healthy Devnet reads Operational on every row', async()=>{
  const result=await rows();
  assert.deepEqual(Object.values(result).map(row=>row.state),Array(7).fill('ok'));
  assert.match(result['Launch indexer'].detail,/newest/);
});

test('USD-scored daily bonus is judged by its payout worker, not the pool status', async()=>{
  const bonus=healthy['/api/daily-bonus/dashboard?category=all&page=1'];
  assert.equal((await rows({'/api/daily-bonus/dashboard?category=all&page=1':{...bonus,worker:{status:'active',failures:['rpc']}}}))['Daily bonus data'].state,'degraded');
  assert.equal((await rows({'/api/daily-bonus/dashboard?category=all&page=1':{...bonus,worker:{status:'stopped',failures:[]}}}))['Daily bonus data'].state,'degraded');
  assert.equal((await rows({'/api/daily-bonus/dashboard?category=all&page=1':{...bonus,unavailableReceipts:1}}))['Daily bonus data'].state,'degraded');
  assert.equal((await rows({'/api/daily-bonus/dashboard?category=all&page=1':{...bonus,scoringBasis:'lamports-v1',pool:{status:'verified'}}}))['Daily bonus data'].state,'ok');
  assert.equal((await rows({'/api/daily-bonus/dashboard?category=all&page=1':{...bonus,scoringBasis:'lamports-v1'}}))['Daily bonus data'].state,'degraded');
});

test('settlement proofs: rechecking after a verified result is fine, a real failure is degraded', async()=>{
  const status=healthy['/api/status'];
  const at=evidence=>rows({'/api/status':{...status,settlementVerified:false,settlementEvidence:evidence}});
  assert.equal((await at({status:'pending',lastVerified:{verified:true}}))['Fee settlement proofs'].state,'ok');
  assert.equal((await at({status:'pending'}))['Fee settlement proofs'].state,'checking');
  assert.equal((await at({status:'unavailable',reason:'verification-timeout'}))['Fee settlement proofs'].state,'checking');
  assert.equal((await at({status:'unavailable',reason:'settlement-proof-unavailable'}))['Fee settlement proofs'].state,'degraded');
});

test('buyback stays Operational while verified custody refreshes in the background', async()=>{
  assert.equal((await rows({'/api/buyback/status':{refreshing:true,dashboard:{status:'verified'}}}))['Buyback data'].state,'ok');
  assert.equal((await rows({'/api/buyback/status':{refreshing:true,dashboard:{status:'pending'}}}))['Buyback data'].state,'checking');
  assert.equal((await rows({'/api/buyback/status':{refreshing:false,dashboard:{status:'pending'}}}))['Buyback data'].state,'degraded');
});

test('a failed read shows Unavailable, never a guess', async()=>{
  const result=await rows({'/api/status':null,'/api/indexer/status':null,'/api/buyback/status':null,
    '/api/daily-bonus/dashboard?category=all&page=1':null,'/api/analytics/summary':null});
  assert.deepEqual(Object.values(result).map(row=>row.state),Array(7).fill('unknown'));
});
