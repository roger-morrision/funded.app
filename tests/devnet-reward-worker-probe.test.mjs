import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {quoteProbeBudget,requireProbeSpec,guardPayoutBroadcast,attemptIdentity,setupInstructionRent} from '../scripts/devnet-e2e/reward-worker-acceptance.mjs';
import {createAutomaticRewardStore} from '../server/automatic-reward-store.mjs';
import {requirePayoutAttempt} from '../server/reward-payout-journal.mjs';
import {createAutomaticRewardChain} from '../server/automatic-reward-chain.mjs';
import {recoverSavedRewardPayouts} from '../server/reward-payout-recovery.mjs';
import {denySigner,probeAuthority} from '../scripts/devnet-e2e/reward-worker-runtime.mjs';

const publicKey=()=>String(Keypair.generate().publicKey);
const spec=()=>({version:1,cluster:'devnet',runId:'a'.repeat(24),asset:'SOL',amount:'1000000',
  authority:publicKey(),programId:publicKey(),programDataSha256:'b'.repeat(64),mint:publicKey(),recipient:publicKey(),
  maximumAuthorityDebitLamports:'12000000'});

test('only explicit live authority getter loads the production file-backed environment before resolving its signer',()=>{
 const input=spec(),order=[],authority={publicKey:Keypair.generate().publicKey};input.authority=String(authority.publicKey);
 assert.equal(probeAuthority(input,{loadEnvironment:()=>order.push('load'),createService:()=>{
  order.push('service');return{v3AuthorityKeypair:()=>{order.push('authority');return authority;}};}}),authority);
 assert.deepEqual(order,['load','service','authority']);
 assert.equal(String(denySigner(input.authority).publicKey),input.authority);assert.deepEqual(order,['load','service','authority']);
});

test('financial runner refuses ambiguous modes or incomplete public plans and child refuses standalone execution before RPC',()=>{
  for(const [file,args,pattern]of [
    ['reward-worker-probe.mjs',[],/Choose exactly/],
    ['reward-worker-probe.mjs',['--prepare'],/Preparation requires/],
    ['reward-worker-probe.mjs',['--live'],/requires --plan/],
    ['reward-worker-probe.mjs',['--prepare','--live'],/Choose exactly/],
    ['reward-worker-child.mjs',[],/requires a parent IPC/],
  ]){
    const result=spawnSync(process.execPath,['scripts/devnet-e2e/'+file,...args],{encoding:'utf8',timeout:5000});
    assert.equal(result.status,1);assert.match(result.stderr,pattern);
  }
});

test('probe budget counts all setup/payout rent, five fees and SOL entitlement and preserves the 3 SOL floor',async()=>{
  const rents={73:1398960,81:1454640,174:2101920,100:1586880,165:2039280};
  const connection={getMinimumBalanceForRentExemption:async n=>rents[n],getBalance:async()=>3020000000};
  const sol=await quoteProbeBudget(connection,spec());
  assert.equal(sol.maximumAuthorityDebitLamports,'7592400');
  assert.equal(sol.maximumTransactions,5);assert.equal(sol.maximumFeePerTransactionLamports,10000);
  const usdc=await quoteProbeBudget(connection,{...spec(),asset:'USDC',amount:'1',maximumAuthorityDebitLamports:'20000000'});
  assert.equal(usdc.maximumAuthorityDebitLamports,'10670960');assert.equal(usdc.tokenDebitUnits,'1');
  // Both cycle variants initialize 174 bytes. The distinct 100-byte allocation
  // belongs to payout RewardPayment, so it must not enter a setup instruction.
  for(const [budget,cycle,extra]of [[sol,'create_reward_cycle',1000000],[usdc,'create_reward_cycle_token',2*rents[165]]]){
    const setup=['initialize_reward_vault','initialize_reward_reserve',cycle].reduce((n,name)=>n+setupInstructionRent(name,budget),0);
    assert.equal(setup+extra+rents[100]+5*budget.maximumFeePerTransactionLamports,Number(budget.maximumAuthorityDebitLamports));
    assert.equal(setupInstructionRent(cycle,budget),rents[174]);assert.notEqual(setupInstructionRent(cycle,budget),rents[100]);
  }
  assert.throws(()=>setupInstructionRent('payout_reward_sol',sol),/Unapproved/);
  await assert.rejects(quoteProbeBudget({...connection,getBalance:async()=>3001000000},spec()),/3 SOL/);
  await assert.rejects(quoteProbeBudget(connection,{...spec(),maximumAuthorityDebitLamports:'1'}),/budget/);
});

test('probe spec refuses unapproved networks, amounts, aliases and larger budgets',()=>{
  assert.equal(requireProbeSpec(spec()).asset,'SOL');
  for(const patch of [{cluster:'mainnet-beta'},{amount:'1000001'},{maximumAuthorityDebitLamports:'12000001'},
    {asset:'BTC'},{runId:'shared'},{recipient:null}])assert.throws(()=>requireProbeSpec({...spec(),...patch}));
  const same=spec();same.mint=same.programId;assert.throws(()=>requireProbeSpec(same),/distinct/);
  assert.throws(()=>requireProbeSpec({...spec(),asset:'USDC',amount:'1000001',maximumAuthorityDebitLamports:'20000000'}));
});

test('broadcast gate rereads durable wire before the real transport and preserves the original attempt on mismatch',async()=>{
  const wire=Buffer.from('signed-public-fixture'),attempt={signature:'sig',messageHash:'hash',transactionBase64:wire.toString('base64'),state:'prepared'};
  let sends=0,verified=0;
  const store={read:async()=>({schedules:{p:{payoutAttempts:{recipient:attempt}}}})};
  const send=guardPayoutBroadcast({store,planId:'p',recipient:'recipient',verify:()=>verified++,
    broadcast:async bytes=>{assert.deepEqual(bytes,wire);sends++;return 'sig';}});
  assert.equal(await send(wire), 'sig');assert.equal(verified,1);assert.equal(sends,1);
  await assert.rejects(send(wire),/one broadcast/);assert.equal(sends,1);
  const bad=guardPayoutBroadcast({store,planId:'p',recipient:'recipient',verify:()=>{},broadcast:async()=>sends++});
  await assert.rejects(bad(Buffer.from('different')),/durable signed wire/);assert.equal(sends,1);
  assert.equal(attempt.state,'prepared');assert.equal(attemptIdentity(attempt).signature,'sig');
});

test('offline synthetic bank: production chain journals before submission, catches lost acknowledgement, and a fresh store reconciles without signing',
  {skip:!process.env.FUNDED_OFFLINE_USDC_SELL_CAPTURE,timeout:10000},async t=>{
  const {historicalPayoutFixture}=await import('./readiness/reward-payout-fixture.mjs');
  const f=historicalPayoutFixture(),dir=await mkdtemp(join(tmpdir(),'reward-probe-offline-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));const path=join(dir,'ledger.json'),store=createAutomaticRewardStore(path);
  await store.transaction(s=>{s.schedules[f.plan.id]=f.plan;});
  const options={programId:f.program,currentAuthority:f.operator,cluster:'devnet',expectedProgramDataSha256:f.release.programDataSha256};
  const transport=f.connection.sendRawTransaction.bind(f.connection);let acknowledged;
  const acknowledgement=new Promise(resolve=>{acknowledged=resolve;});
  const gate=guardPayoutBroadcast({store,planId:f.plan.id,recipient:String(f.recipient),
    verify:(attempt,plan)=>requirePayoutAttempt(attempt,{...options,plan,leaf:f.leaf}),
    broadcast:transport});
  f.connection.sendRawTransaction=async(wire,opts)=>{
    await gate(wire,opts);throw Error('Injected network timeout after acknowledged submission.');
  };
  const statuses=f.connection.getSignatureStatuses;let blockedConfirmationPolls=0;
  f.connection.getSignatureStatuses=async()=>{blockedConfirmationPolls++;acknowledged();return new Promise(()=>{});};
  const pending=f.chain().submitLeaf(f.plan,f.leaf,{store});void pending.catch(acknowledged);
  await acknowledgement;
  const saved=(await store.read()).schedules[f.plan.id].payoutAttempts[String(f.recipient)];
  assert.equal(saved.state,'prepared');assert.equal(f.sends,1);assert.equal(blockedConfirmationPolls,1);
  const identity=attemptIdentity(saved),latest=f.latestCalls;
  f.connection.sendRawTransaction=async()=>{throw Error('Forbidden recovery broadcast');};
  f.connection.getLatestBlockhash=async()=>{throw Error('Forbidden recovery fresh blockhash');};
  f.connection.getSignatureStatuses=statuses;
  const reopened=createAutomaticRewardStore(path),chain=createAutomaticRewardChain({connection:f.connection,
    programId:f.program,authority:denySigner(f.operator),expectedProgramDataSha256:f.release.programDataSha256,cluster:'devnet'});
  assert.equal(await recoverSavedRewardPayouts({store:reopened,chain}),1);
  assert.equal(await recoverSavedRewardPayouts({store:reopened,chain}),0);
  const result=(await reopened.read()).schedules[f.plan.id];
  assert.equal(result.payoutAttempts[String(f.recipient)].state,'verified');
  assert.equal(result.payments[String(f.recipient)].status,'paid');
  assert.deepEqual(attemptIdentity(result.payoutAttempts[String(f.recipient)]),identity);
  assert.equal(f.sends,1);assert.equal(f.latestCalls,latest);
});
