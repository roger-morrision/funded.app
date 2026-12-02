import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAutomaticRewardStore,REWARD_LEDGER_UNCHANGED} from '../../server/automatic-reward-store.mjs';
import {createRewardScheduler} from '../../server/reward-scheduler.mjs';
import {commitReviewedCycles} from '../../server/reward-cycle-commit.mjs';
import {expireUnpayableCycles} from '../../server/reward-cycle-expiry.mjs';
import {backfillPaymentSignatures} from '../../server/reward-signature-backfill.mjs';

test('actual scheduler, expiry, commitment and backfill selectors leave ledger state unchanged under their transaction lock',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'funded-projection-flows-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'ledger.json'),real=createAutomaticRewardStore(file);
  await real.transaction(s=>{
    s.programs.disabled={mint:'disabled',enabled:false};
    s.schedules.selected={id:'selected',status:'prepared',kind:'creator',periodStart:1,payoutAt:10000,manifest:{leaves:[]},payments:{}};
    s.schedules.other={id:'other',status:'prepared',kind:'creator',periodStart:2,payoutAt:10000,manifest:{leaves:[]},payments:{}};
    s.schedules.paid={id:'paid',status:'paid',periodStart:3,payments:{recipient:{status:'paid',bitmap:false,finalized:true,payment:'receipt'}}};
  });
  let reads=0,commits=0,backfills=0;
  const store={transaction:fn=>real.transaction(async s=>{
    const before=structuredClone(s),result=await fn(s);
    if(result===REWARD_LEDGER_UNCHANGED){assert.deepEqual(s,before);reads++;}
    return result;
  })};
  const chain={cluster:'mainnet-beta',cycleExpiryGraceSeconds:3600,
    readiness:async()=>({constrainedPayouts:false,reasons:['closed']}),
    ensureCycle:async plan=>{assert.equal(plan.id,'selected');commits++;return{address:'selected-cycle',signature:'commit-signature'};},
    expireCycle:async()=>{throw Error('No eligible expiry should submit');},
    paymentSignature:async address=>{assert.equal(address,'receipt');backfills++;return '1'.repeat(88);}};
  const scheduler=createRewardScheduler({store,chain,indexer:{capture:()=>{throw Error('Disabled program must not capture');}}});
  const before=await readFile(file);
  assert.deepEqual(await scheduler.captureDue(100),{captured:[],failures:[]});
  const status=await scheduler.status(new Date(100000));assert.equal(status.schedules.length,3);
  assert.equal(await expireUnpayableCycles({store,chain,now:100}),0);
  assert.deepEqual(await readFile(file),before);
  assert.deepEqual(await commitReviewedCycles({store,chain,cluster:'mainnet-beta',now:100,selected:new Set(['selected'])}),{committed:1});
  assert.equal(commits,1);
  const after=await real.read();assert.equal(after.schedules.selected.cycle,'selected-cycle');assert.equal(after.schedules.other.cycle,undefined);
  assert.deepEqual(await commitReviewedCycles({store,chain,cluster:'mainnet-beta',now:100,selected:new Set(['selected'])}),{committed:0});
  assert.equal(await backfillPaymentSignatures({store,chain}),1);
  assert.equal(await backfillPaymentSignatures({store,chain}),0);
  assert.equal(backfills,1);assert.equal((await real.read()).schedules.paid.payments.recipient.signature,'1'.repeat(88));
  assert.equal(reads,7);
});
