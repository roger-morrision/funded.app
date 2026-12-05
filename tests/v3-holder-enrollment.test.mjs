import test from 'node:test';
import assert from 'node:assert/strict';
import {enrollHolderPools} from '../server/v3-holder-enrollment.mjs';

const make=()=>{
  const calls={register:[],pools:[]};
  const schedulerFactory=()=>({register:async input=>{calls.register.push(input);},recordFundedPool:async input=>{calls.pools.push(input);}});
  return {calls,schedulerFactory,rewardStore:{read:async()=>({programs:{}})}};
};
const base={mint:'M',recipient:'V',launch:{createdTimestamp:1_700_000_000},solanaCluster:'devnet',env:{},chain:{},total:'30'};

test('each member of a combined holder funding gets its own pool with the shared signature', async () => {
  const {calls,schedulerFactory,rewardStore}=make();
  await enrollHolderPools({...base,schedulerFactory,rewardStore,
    funded:{balanceDeltaVerified:true,amount:'30',recipient:'V',signature:'SIG',blockTime:1_700_000_500},
    members:[{ledgerKey:'A',amount:'10'},{ledgerKey:'B',amount:'20'}]});
  assert.equal(calls.register.length,1);
  assert.deepEqual(calls.pools.map(p=>[p.id,p.amount,p.fundingSignature,p.fundedAt]),
    [['v3:A','10','SIG',1_700_000_500],['v3:B','20','SIG',1_700_000_500]]);
});

test('an enrollment is refused unless the finalized transfer matches the combined total', async () => {
  const {schedulerFactory,rewardStore}=make();
  const run=funded=>enrollHolderPools({...base,schedulerFactory,rewardStore,funded,members:[{ledgerKey:'A',amount:'30'}]});
  await assert.rejects(run({balanceDeltaVerified:true,amount:'29',recipient:'V',signature:'S',blockTime:1_700_000_500}));
  await assert.rejects(run({balanceDeltaVerified:true,amount:'30',recipient:'X',signature:'S',blockTime:1_700_000_500}));
  await assert.rejects(run({balanceDeltaVerified:false,amount:'30',recipient:'V',signature:'S',blockTime:1_700_000_500}));
});
