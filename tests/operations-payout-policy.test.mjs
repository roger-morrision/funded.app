import test from 'node:test';
import assert from 'node:assert/strict';
import {createOperationsPayoutPolicy} from '../server/operations-payout-policy.mjs';

const MINT='So11111111111111111111111111111111111111112',RECIPIENT='BgWBgNSFTQDreBwTHrWdmjNkkiZfA9QgDHrWwnZvJFWz';
function setup(env={}){
  const state={},clock={at:Date.parse('2026-12-18T00:00:00Z')};
  const store={read:async()=>structuredClone(state),update:async change=>change(state)};
  return {state,clock,policy:createOperationsPayoutPolicy({store,env,now:()=>clock.at})};
}
const ask=(policy,extra={})=>policy.request({admin:'admin-a',mint:MINT,category:1,recipient:RECIPIENT,amount:1_000_000,...extra});

test('only the category-1 operations budget can be requested, within the per-request cap', async()=>{
  const {policy}=setup();
  await assert.rejects(ask(policy,{category:2}),{status:400});
  await assert.rejects(ask(policy,{amount:0}),{status:400});
  await assert.rejects(ask(policy,{amount:5_000_000_001}),{status:409});
  const row=await ask(policy,{amount:5_000_000_000});
  assert.equal(row.status,'pending');
  assert.equal(row.amountLamports,'5000000000');
});

test('a configured cap replaces the 5 SOL default and an invalid one fails closed', async()=>{
  await assert.rejects(ask(setup({FUNDED_OPERATIONS_PAYOUT_MAX_LAMPORTS:'1000'}).policy),{status:409});
  await assert.rejects(ask(setup({FUNDED_OPERATIONS_PAYOUT_MAX_LAMPORTS:'1.5'}).policy),{status:503});
});

test('one open request per mint', async()=>{
  const {policy}=setup();
  const first=await ask(policy);
  await assert.rejects(ask(policy),{status:409});
  await policy.cancel({admin:'admin-a',requestId:first.id});
  assert.equal((await ask(policy)).status,'pending');
});

test('the requesting admin cannot approve their own request', async()=>{
  const {policy}=setup();
  const row=await ask(policy);
  await assert.rejects(policy.approve({admin:'admin-a',requestId:row.id}),{status:403});
  const approved=await policy.approve({admin:'admin-b',requestId:row.id});
  assert.equal(approved.status,'approved');
  assert.equal(approved.approvedBy,'admin-b');
  await assert.rejects(policy.approve({admin:'admin-c',requestId:row.id}),{status:409});
});

test('a request expires after seven days', async()=>{
  const {policy,clock}=setup();
  const row=await ask(policy);
  clock.at+=7*24*60*60*1000;
  assert.equal((await policy.list())[0].expired,true);
  await assert.rejects(policy.approve({admin:'admin-b',requestId:row.id}),{status:409});
});

test('the worker consumes only an approved request with the exact mint, recipient and amount, once', async()=>{
  const {policy}=setup();
  const row=await ask(policy);
  const exact={mint:MINT,category:1,recipient:RECIPIENT,amount:'1000000'};
  assert.equal(await policy.claim(exact),null,'pending is not approved');
  await policy.approve({admin:'admin-b',requestId:row.id});
  assert.equal(await policy.claim({...exact,amount:'1000001'}),null);
  assert.equal(await policy.claim({...exact,recipient:MINT}),null);
  assert.equal((await policy.claim(exact)).status,'consumed');
  assert.equal(await policy.claim(exact),null,'approval is single use');
});

test('on-chain approval and disbursement follow the consumed request in order', async()=>{
  const {policy}=setup();
  const row=await ask(policy);
  await assert.rejects(policy.recordOnChainApproval({requestId:row.id,withdrawalId:1,signature:'a'}),{status:409});
  await policy.approve({admin:'admin-b',requestId:row.id});
  await policy.claim({mint:MINT,category:1,recipient:RECIPIENT,amount:'1000000'});
  await assert.rejects(policy.recordOnChainDisbursement({requestId:row.id,signature:'b'}),{status:409});
  await policy.recordOnChainApproval({requestId:row.id,withdrawalId:1,signature:'a'});
  assert.deepEqual((await policy.pendingDisbursement()).map(item=>item.id),[row.id]);
  assert.equal((await policy.recordOnChainDisbursement({requestId:row.id,signature:'b'})).status,'onchain_disbursed');
  assert.deepEqual(await policy.pendingDisbursement(),[]);
});
