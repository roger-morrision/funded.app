import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PublicKey} from '@solana/web3.js';
import {allocateIncrement,advanceCeiling,carryInvariantHolds} from '../allocation-remainder.js';
import {decodeAgencyPolicyV3,agencyCategoryTargets} from '../agency-mint-router-v3.js';

const fixture=JSON.parse(readFileSync(new URL('./fixtures/agency-policy-v3-carry-663.json',import.meta.url),'utf8'));
const account=data=>({owner:new PublicKey(fixture.programId),executable:false,data});
const options=()=>({programId:fixture.programId,mint:fixture.mint,creator:fixture.creator,initialAuthority:fixture.initialAuthority,
  credited:fixture.credited.map(BigInt)});
const fresh=()=>Buffer.from(fixture.dataBase64,'base64');
const PAID=140,REMAINDER=383,CREDIT_BASE=447,DIRECTED_CEILING=511,AGENT_CEILING=567;
const put=(data,offset,index,value)=>{data.writeBigUInt64LE(BigInt(value),offset+index*8);return data;};

test('increments sum to the delta plus carried backlog and never pay out more than was put in',()=>{
  let remainder=[0n,0n],totalIn=0n,totalOut=0n;
  for(const delta of [1n,1n,2n,7n,1n,100n,3n,1n,1n,1n,5n,9999n,1n,1n]){
    const result=allocateIncrement(delta,[3,2],5,remainder);remainder=result.remainder;
    totalIn+=delta;totalOut+=result.increments[0]+result.increments[1];assert.ok(totalOut<=totalIn);
  }
  assert.ok(totalIn-totalOut-remainder.reduce((a,b)=>a+b,0n)/5n<=1n);
});
test('many one-lamport settlements still pay a one-in-five category',()=>{
  let remainder=[0n,0n],paid=[0n,0n];
  for(let n=0;n<10;n+=1){const r=allocateIncrement(1n,[1,4],5,remainder);remainder=r.remainder;paid=paid.map((v,i)=>v+r.increments[i]);}
  assert.ok(paid[0]>=1n);assert.equal(paid[0]+paid[1]+remainder.reduce((a,b)=>a+b,0n),10n);
});
test('units that do not sum to the unit total are rejected',()=>assert.throws(()=>allocateIncrement(10,[1,1],3,[0,0]),/sum to the unit total/));
test('a ceiling never decreases even where boundary recomputation would',()=>{
  let state={poolBase:0n,remainder:[0n,0n],ceiling:[0n,0n]};
  state=advanceCeiling(2,[2,3],5,state);const afterTwo=state.ceiling;
  state=advanceCeiling(3,[2,3],5,state);
  state.ceiling.forEach((value,index)=>assert.ok(value>=afterTwo[index]));
  assert.throws(()=>advanceCeiling(2,[2,3],5,state),/cannot shrink/);
});
test('the carry invariant holds for any batching of the same total and fails when state is altered',()=>{
  const units=[8000000,800000,60000,25000,15000,400000,500000,200000];
  for(const batches of [[253598n],[1n,253597n],[100000n,100000n,53598n],[7n,11n,13n,253567n]]){
    let remainder=units.map(()=>0n),allocated=units.map(()=>0n),total=0n;
    for(const delta of batches){const r=allocateIncrement(delta,units,10000000,remainder);remainder=r.remainder;allocated=allocated.map((v,i)=>v+r.increments[i]);total+=delta;}
    assert.ok(carryInvariantHolds(total,units,10000000,allocated,remainder));
    assert.ok(!carryInvariantHolds(total,units,10000000,allocated.map((v,i)=>i===1?v+1n:v),remainder));
  }
});

test('the real on-chain policy written by the carry-allocation program verifies',()=>{
  const policy=decodeAgencyPolicyV3(account(fresh()),options());
  assert.equal(policy.verified,true);
  assert.deepEqual(policy.paidLamports.map(String),['202878','20287','1521','633','380','10143','12679','5071']);
  // The old cumulative-boundary formula expects 1 lamport more in several categories; that mismatch is the regression this guards.
  assert.notDeepEqual(agencyCategoryTargets(policy.settledLamports,policy.protocolUnits).map(String),policy.paidLamports.map(String));
  assert.deepEqual(policy.directedCeilings.map(String),['126798','76079','0']);
  assert.deepEqual(policy.agentTargets.map(String),['0','2535','2535']);
});
test('altered allocation state is rejected',()=>{
  const reject=data=>assert.throws(()=>decodeAgencyPolicyV3(account(data),options()),/immutable rates, selections or released counters differ/);
  reject(put(fresh(),PAID,1,20288));
  reject(put(fresh(),REMAINDER,2,0));
  reject(put(fresh(),REMAINDER,0,10_000_000));
  reject(put(fresh(),CREDIT_BASE,3,1));
  reject(put(fresh(),DIRECTED_CEILING,0,126799));
  reject(put(fresh(),AGENT_CEILING,1,1));
});
test('spending or releasing past the projected ceiling is rejected',()=>{
  const spent=fresh();put(spent,305,1,2536);put(spent,204,7,2536);
  assert.throws(()=>decodeAgencyPolicyV3(account(spent),options()),/differ/);
  const released=fresh();put(released,280,0,126799);put(released,204,0,126799);
  assert.throws(()=>decodeAgencyPolicyV3(account(released),options()),/differ/);
  const within=fresh();put(within,280,0,126798);put(within,204,0,126798);
  assert.equal(decodeAgencyPolicyV3(account(within),options()).verified,true);
});
test('a credit base above the credited total is rejected and a lower one is accepted when the books balance',()=>{
  const data=fresh();put(data,CREDIT_BASE,1,5);put(data,PAID,1,20287+5);
  assert.throws(()=>decodeAgencyPolicyV3(account(data),options()),/differ/);
  const credited={...options(),credited:[0n,5n,0n,0n,0n,0n,0n,0n]};
  assert.equal(decodeAgencyPolicyV3(account(data),credited).verified,true);
});
test('a 663-byte policy with zeroed carry state and cumulative-boundary totals still verifies',()=>{
  const data=fresh();
  for(let i=0;i<8;i+=1){put(data,REMAINDER,i,0);put(data,CREDIT_BASE,i,0);}
  for(let i=0;i<3;i+=1){put(data,DIRECTED_CEILING,i,0);put(data,511+24,i,0);put(data,AGENT_CEILING,i,0);put(data,591,i,0);}
  put(data,559,0,0);put(data,615,0,0);
  agencyCategoryTargets(253598n,[800000,60000,25000,15000,400000,500000,200000]).forEach((value,i)=>put(data,PAID,i,value));
  assert.equal(decodeAgencyPolicyV3(account(data),options()).verified,true);
});

import {createHash} from 'node:crypto';
import {decodeTokenLedgerV3} from '../mint-router-v3-token.js';
function tokenLedger(length){
  const data=Buffer.alloc(length);
  createHash('sha256').update('account:MintTokenLedgerV3').digest().subarray(0,8).copy(data);
  new PublicKey(fixture.mint).toBuffer().copy(data,8);new PublicKey(fixture.programId).toBuffer().copy(data,40);
  data.writeBigUInt64LE(1000n,72);data.writeBigUInt64LE(800n,80);data[232]=254;
  if(length>=353){data.writeBigUInt64LE(7n,233);data.writeBigUInt64LE(640n,297);data.writeBigUInt64LE(5n,321);data.writeBigUInt64LE(800n,345);}
  return data;
}
test('a token ledger with the carry layout exposes its remainders and directed ceiling state',()=>{
  const ledger=decodeTokenLedgerV3(tokenLedger(361));
  assert.equal(ledger.settled,1000n);assert.equal(ledger.paid[0],800n);assert.equal(ledger.bump,254);
  assert.deepEqual({r:ledger.carry.remainder[0],c:ledger.carry.directedCeiling[0],dr:ledger.carry.directedRemainder[0],base:ledger.carry.directedPoolBase},{r:7n,c:640n,dr:5n,base:800n});
});
test('a token ledger from an older program has no carry state',()=>{
  assert.equal(decodeTokenLedgerV3(tokenLedger(233)).carry,null);
});

import {claimAllocationWithinCarry} from '../allocation-remainder.js';
import {v3AllocationPlan} from '../server/v3-allocation-plan.mjs';
const launchFixture=JSON.parse(readFileSync(new URL('./fixtures/v3-launch-carry.json',import.meta.url),'utf8'));
const proof=(extra={})=>({cluster:'devnet',mint:launchFixture.mint,programId:launchFixture.pumpFeeRoute.programId,collectionSignature:'c',settlementSignature:'s',
  expectedLamports:'253598',categoryLamports:['202878','20287','1521','633','380','10143','12679','5071'],
  position:{creatorPoolBeforeLamports:'0',creatorPoolAfterLamports:'202878'},...extra});
test('a claim may differ from the collected amount by fewer than one lamport per category',()=>{
  assert.ok(claimAllocationWithinCarry(253592n,253598n,8));
  assert.ok(claimAllocationWithinCarry(253598n,253598n,8));
  assert.ok(claimAllocationWithinCarry(253604n,253598n,8));
  assert.ok(!claimAllocationWithinCarry(253590n,253598n,8));
  assert.ok(!claimAllocationWithinCarry(253606n,253598n,8));
});
test('a carry-model settlement is allocated with the program directed ceilings',()=>{
  const plan=v3AllocationPlan({launch:launchFixture,settlement:proof({allocationModel:'carry'})});
  assert.deepEqual({w:plan.creatorDirected.walletLamports,h:plan.creatorDirected.holderLamports,x:plan.creatorDirected.xLamports},{w:'126798',h:'76079',x:'0'});
  assert.equal(plan.agency.amountLamports,'5071');
});
test('without the carry tag the exact-sum rule still applies to older settlements',()=>{
  assert.throws(()=>v3AllocationPlan({launch:launchFixture,settlement:proof()}),/do not reconcile to the settled fee amount/);
});
test('a carry settlement whose categories are far from the collected amount is rejected',()=>{
  assert.throws(()=>v3AllocationPlan({launch:launchFixture,settlement:proof({allocationModel:'carry',categoryLamports:['202878','20287','1521','633','380','10143','12679','5000']})}),/do not reconcile/);
});
test('the decoder tags the real on-chain policy as carry-allocated',()=>{
  assert.equal(decodeAgencyPolicyV3(account(fresh()),options()).allocationModel,'carry');
});
