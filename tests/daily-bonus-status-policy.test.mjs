import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {buildDailyBonusSnapshot} from '../server/daily-bonus.mjs';
import {createDailyBonusService} from '../server/daily-bonus-service.mjs';
import {createDailyBonusRuntime} from '../server/daily-bonus-runtime.mjs';
import {createHeliusBonusPriceReader} from '../server/daily-bonus-helius-price.mjs';

const day='2026-12-01', now=Date.parse('2026-12-02T00:00:00Z')/1000;
const rule='three-level-full-fees-v1';
const base={day,now,collections:[],trades:[],coverage:[]};
const freeze=value=>{
  if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}
  return value;
};
function fixture(options={},ledger={}){
  freeze(ledger);
  const service=createDailyBonusService({cluster:'devnet',programId:Keypair.generate().publicKey.toBase58(),
    authority:Keypair.generate(),connection:{},now:()=>now,
    store:{read:async()=>({})},rewardStore:{read:async()=>ledger,transaction:async()=>assert.fail('Metadata must not write')},
    chainFactory:()=>({}),readPool:async()=>({status:'unavailable',categoryLamports:null}),...options});
  return service;
}

for(const [scoringBasis,metrics]of [
  ['common-usd-v2',{creators:'settled-creator-fee-usd-micros',referrals:'three-level-full-fees-usd-micros',traders:'finalized-trading-volume-usd-micros'}],
  ['lamports-v1',{creators:'settled-creator-fee-lamports',referrals:'three-level-full-fees-lamports',traders:'finalized-trading-volume-lamports'}],
])test(`status describes the active ${scoringBasis} three-level policy even with payouts disabled`,async()=>{
  const service=fixture({scoringBasis,payoutEnabled:false});
  const status=await service.status(),dashboard=await service.dashboard({});
  assert.equal(status.scoringBasis,dashboard.scoringBasis);
  assert.equal(status.referralScoring,dashboard.referralScoring);
  assert.equal(status.referralScoring,rule);
  assert.equal(status.policy.referralScoring,rule);
  assert.equal(status.policy.eligibilityBasis,'settlement-time-v1');
  assert.deepEqual(status.policy.metrics,metrics);
  assert.equal(status.payoutEnabled,false);
  assert.deepEqual(status.snapshots,[]);
});

test('status reports each frozen policy without relabeling historical snapshots or changing their bytes',async()=>{
  const legacy=buildDailyBonusSnapshot(base);
  const current=buildDailyBonusSnapshot({...base,day:'2026-11-30',eligibilityBasis:'settlement-time-v1',scoringBasis:'common-usd-v2',referralScoring:rule});
  const ledger={dailyBonusSnapshots:{[day]:{snapshot:legacy,status:'paid',payouts:{}},
    '2026-11-30':{snapshot:current,status:'snapshotted',payouts:{}}}};
  const bytes=JSON.stringify(ledger), service=fixture({scoringBasis:'common-usd-v2'},ledger);
  const status=await service.status();
  assert.deepEqual(status.snapshots.find(s=>s.day===day).policy,legacy.policy);
  assert.equal(status.snapshots.find(s=>s.day===day).policy.referralScoring,undefined);
  assert.equal(status.snapshots.find(s=>s.day==='2026-11-30').policy.referralScoring,rule);
  status.policy.metrics.referrals='altered';
  status.snapshots[0].policy.metrics.referrals='altered';
  assert.equal(JSON.stringify(ledger),bytes);
  const reread=await service.status();
  assert.equal(reread.policy.metrics.referrals,'three-level-full-fees-usd-micros');
  assert.deepEqual(reread.snapshots[0].policy,legacy.policy);
});

test('a missing historical policy is explicitly unavailable rather than inferred from current rules',async()=>{
  const snapshot=buildDailyBonusSnapshot(base);delete snapshot.policy;
  const service=fixture({}, {dailyBonusSnapshots:{[day]:{snapshot,status:'snapshotted',payouts:{}}}});
  assert.equal((await service.status()).snapshots[0].policy,null);
});

test('active QA policy reports its actual five-minute period while retained daily policies stay frozen',async()=>{
  const legacy=buildDailyBonusSnapshot(base);
  const service=fixture({schedule:{periodSeconds:300,mode:'qa5m',allMints:true}},
    {dailyBonusSnapshots:{[day]:{snapshot:legacy,status:'paid',payouts:{}}}});
  const status=await service.status();
  assert.equal(status.policy.periodSeconds,300);
  assert.equal(status.policy.qa,true);
  assert.equal(status.snapshots[0].policy.periodSeconds,86400);
  assert.equal(status.snapshots[0].policy.qa,undefined);
});

test('policy extraction preserves the existing legacy and current snapshot hashes',()=>{
  assert.equal(buildDailyBonusSnapshot(base).hash,'ad5537bc636a0e14e0c89801155e8e370d5a98cf780a7a7f58a259f7e26a7cb3');
  assert.equal(buildDailyBonusSnapshot({...base,eligibilityBasis:'settlement-time-v1',scoringBasis:'common-usd-v2',referralScoring:rule}).hash,
    'e08ccd08f4b9ad9f8834b859ce15a012889fe19f893ce70b939ad52cec17a779');
  assert.equal(buildDailyBonusSnapshot({...base,traderEligibility:'all-wallets-v1'}).hash,
    '47c675fc4498957e950a71353aabf8df61ae6f9e4fab5f2d56cab26b9a6ce39e');
});

test('unconfigured runtime remains unavailable without claiming an active configured scoring rule',async()=>{
  const runtime=createDailyBonusRuntime({store:{},rewardStore:{read:async()=>({})},solanaCluster:'devnet',env:{},
    v3AuthorityKeypair:()=>assert.fail('Unavailable runtime must not load an authority')});
  let response;
  await runtime.handle({method:'GET'},{setHeader(){}},new URL('https://fixture.invalid/api/daily-bonus'),
    {respond:(_res,status,data)=>{response={status,data};}});
  assert.equal(response.status,200);
  assert.equal(response.data.worker.status,'unavailable');
  assert.equal(response.data.payoutEnabled,false);
  assert.equal(response.data.scoringBasis,undefined);
  assert.deepEqual(response.data.snapshots,[]);
});

test('worker failure status keeps only sanitized historical price diagnostics through wrapped causes',async()=>{
  const privateText='private-provider-key-body-params';
  let priceError;
  const read=createHeliusBonusPriceReader({rpcUrl:`https://mainnet.helius-rpc.com/?api-key=${privateText}`,minIntervalMs:1,
    fetchImpl:async()=>Response.json({error:{code:-32005,message:privateText,data:{params:[privateText]}}})});
  try{await read({asset:'SOL',beforeTime:now});}catch(error){priceError=error;}
  assert.ok(priceError);
  const programId=Keypair.generate().publicKey.toBase58(),mint=Keypair.generate().publicKey.toBase58();
  for(const mode of ['capture','execute','blocked']){
    const ledger=mode==='execute'?{dailyBonusSnapshots:{[day]:{status:'snapshotted',
      snapshot:{sources:[{collectionSignature:'fixture-source',allocations:[{wallet:mint,amountLamports:'1'}]}]}}}}:{};
    const logs=[],fail=()=>{throw new Error(privateText,{cause:priceError});};
    const runtime=createDailyBonusRuntime({solanaCluster:'devnet',solanaRpcUrl:'https://offline.invalid',
      v3AuthorityKeypair:()=>Keypair.generate(),now:()=>now,logger:{error:value=>logs.push(value)},
      env:{FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64),
        FUNDED_DAILY_BONUS_PAYOUT_ENABLED:mode==='execute'?'true':'false'},
      store:{read:async()=>{
        if(mode==='blocked')fail();
        return {launches:{[mint]:{mint,cluster:'devnet',onchainVerified:true,createdTimestamp:now-86400,
          feeDistribution:{fixedFunded:{communityRewards:{dailyBonus:{version:1}}}}}}};
      }},
      rewardStore:{read:async()=>ledger,transaction:async update=>update(ledger)},
      serviceFactory:()=>({capture:async()=>mode==='capture'?fail():{status:'snapshotted'},execute:async()=>fail()})});
    await runtime.tick();
    const status=ledger.dailyBonusServiceStatus;
    assert.equal(status.status,mode==='blocked'?'blocked':'degraded',mode);
    if(mode!=='blocked')assert.equal(status.failures.length,1,mode);
    const failure=mode==='blocked'?status:status.failures[0];
    assert.equal(failure.priceRpc.method,'getGenesisHash');assert.equal(failure.priceRpc.httpStatus,200);
    assert.equal(failure.priceRpc.rpcCode,-32005);assert.equal(failure.priceRpc.attempts,1);
    assert.ok(Number.isSafeInteger(failure.priceRpc.elapsedMs));
    assert.equal(logs.length,mode==='blocked'?1:0);
    assert.doesNotMatch(JSON.stringify(status)+JSON.stringify(logs),/private-provider|https:|api-key|params/);
  }
});
