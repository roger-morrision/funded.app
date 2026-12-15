import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {buildDailyBonusSnapshot} from '../server/daily-bonus.mjs';
import {dailyBonusWork} from '../server/daily-bonus-queue.mjs';
import {createDailyBonusRuntime} from '../server/daily-bonus-runtime.mjs';
import {BONUS_EVIDENCE_COVERAGE_VERSION} from '../server/daily-bonus-evidence-version.mjs';

const now=Date.parse('2026-12-15T00:00:00Z')/1000;
const mint=String(Keypair.fromSeed(new Uint8Array(32).fill(41)).publicKey);
const creator=String(Keypair.fromSeed(new Uint8Array(32).fill(42)).publicKey);
function retained(day,options={}){
 const blockTime=Date.parse(day+'T00:00:00Z')/1000;
 const snapshot=buildDailyBonusSnapshot({day,now,collections:[{signature:'collection:'+day,
  settlementSignature:'settlement:'+day,mint,creator,blockTime,amountLamports:'10000',
  communityLamports:'1000',dailyBonusVersion:1,finalized:true}],trades:[],coverage:[{mint,complete:true}]});
 return {snapshot,status:'snapshotted',evidenceCoverageVersion:BONUS_EVIDENCE_COVERAGE_VERSION,payouts:{},...options};
}
const queue=ledger=>dailyBonusWork({app:{launches:{}},ledger,now});

test('retained unpaid Daily obligations stay eligible without current launch discovery after restart',()=>{
 const ledger={dailyBonusSnapshots:{'2026-12-01':retained('2026-12-01')}};
 const before=JSON.stringify(ledger),restored=JSON.parse(before),work=queue(restored);
 assert.deepEqual(work,{missing:[],pending:['2026-12-01'],eligible:true});
 assert.equal(JSON.stringify(restored),before,'Queue must retain exact immutable rankings, sources and unfunded obligations.');
});

test('retained Daily work preserves the three-window bound and durable fair cursor without discovering new windows',()=>{
 const days=['2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05'];
 const ledger={dailyBonusSnapshots:Object.fromEntries(days.map(day=>[day,retained(day)]))};
 assert.deepEqual(queue(ledger).pending,days.slice(0,3));
 ledger.dailyBonusWorkCursor='2026-12-03';
 assert.deepEqual(queue(JSON.parse(JSON.stringify(ledger))).pending,['2026-12-04','2026-12-05','2026-12-01']);
 assert.deepEqual(queue(ledger).missing,[]);
});

test('retained Daily work excludes paid, reconciliation, future and foreign QA windows',()=>{
 const paid=retained('2026-12-01');paid.payouts[paid.snapshot.sources[0].collectionSignature]={status:'paid'};
 const future=retained('2026-12-14');future.snapshot.day='2026-12-15';
 const ledger={dailyBonusSnapshots:{'2026-12-01':paid,'2026-12-02':retained('2026-12-02',{status:'reconciliation-required'}),
  '2026-12-15':future,'qa5m:2026-12-01T00:00:00Z@aaaaaaaaaaaa':retained('2026-12-03')}};
 assert.deepEqual(queue(ledger),{missing:[],pending:[],eligible:false});
});

test('retained Daily work still rejects cross-network snapshots before scheduling',()=>{
 const row=retained('2026-12-01');row.snapshot.cluster='mainnet-beta';
 assert.throws(()=>queue({dailyBonusSnapshots:{'2026-12-01':row}}),/another network/);
});

test('Daily runtime reconciles retained work after restart without a new launch or replacement snapshot',async()=>{
 let ledger=JSON.parse(JSON.stringify({dailyBonusSnapshots:{'2026-12-01':retained('2026-12-01')}}));
 const saved=JSON.stringify(ledger.dailyBonusSnapshots),executed=[];
 const rewardStore={read:async()=>structuredClone(ledger),transaction:async fn=>{
  const draft=structuredClone(ledger),result=await fn(draft);ledger=JSON.parse(JSON.stringify(draft));return result;}};
 const runtime=createDailyBonusRuntime({solanaCluster:'devnet',solanaRpcUrl:'https://offline.invalid',now:()=>now,
  store:{read:async()=>({launches:{}})},rewardStore,v3AuthorityKeypair:()=>Keypair.fromSeed(new Uint8Array(32).fill(43)),
  env:{FUNDED_V3_FEE_ROUTER_PROGRAM_ID:mint,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64),FUNDED_DAILY_BONUS_PAYOUT_ENABLED:'true'},
  serviceFactory:()=>({capture:async()=>assert.fail('No new window may be discovered without a launch'),
   execute:async day=>{executed.push(day);}})});
 await runtime.tick();
 assert.deepEqual(executed,['2026-12-01']);
 assert.equal(ledger.dailyBonusWorkCursor,'2026-12-01');
 assert.equal(ledger.dailyBonusServiceStatus.status,'active');
 assert.equal(JSON.stringify(ledger.dailyBonusSnapshots),saved);
});
