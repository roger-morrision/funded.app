import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {quoteProbeBudget,requireProbeSpec,guardPayoutBroadcast,attemptIdentity,setupInstructionRent,BITMAP_PROBE_RECIPIENTS,probePayoutMaximumDebit,DEVNET_USDC,guardBitmapPayoutBroadcast,bitmapProbeAttempt,probeSetupRentCosts,sha256} from '../scripts/devnet-e2e/reward-worker-acceptance.mjs';
import {createAutomaticRewardStore} from '../server/automatic-reward-store.mjs';
import {requirePayoutAttempt} from '../server/reward-payout-journal.mjs';
import {createAutomaticRewardChain} from '../server/automatic-reward-chain.mjs';
import {recoverSavedRewardPayouts} from '../server/reward-payout-recovery.mjs';
import {denySigner,probeAuthority,executeProbeScheduler,instrumentProbeSigner} from '../scripts/devnet-e2e/reward-worker-runtime.mjs';

const publicKey=()=>String(Keypair.generate().publicKey);
const spec=()=>({version:1,cluster:'devnet',runId:'a'.repeat(24),asset:'SOL',amount:'1000000',
  authority:publicKey(),programId:publicKey(),programDataSha256:'b'.repeat(64),mint:publicKey(),recipient:publicKey(),
  maximumAuthorityDebitLamports:'12000000'});
const bitmapSpec=(asset='SOL')=>({...spec(),executionMode:'default-bitmap-batch',asset,amount:asset==='SOL'?'1000000':'2',
 recipient:BITMAP_PROBE_RECIPIENTS[0],recipients:[...BITMAP_PROBE_RECIPIENTS],usdcMint:DEVNET_USDC,
 recipientPreflight:BITMAP_PROBE_RECIPIENTS.map(recipient=>({recipient,ataExists:true})),maximumAuthorityDebitLamports:asset==='SOL'?'12000000':'20000000'});

test('bitmap probes require the exact approved two-recipient split and invoke execute with no selected ID',async()=>{
 for(const asset of ['SOL','USDC']){
  const input=bitmapSpec(asset);assert.equal(requireProbeSpec(input).recipients.length,2);
  let args;await executeProbeScheduler({execute:async(...values)=>{args=values;}},input);assert.deepEqual(args,[]);
  for(const patch of [{recipients:[input.recipient,input.recipient]},{recipients:[input.recipient,publicKey()]},
   {amount:asset==='SOL'?'500000':'1'},{executionMode:'other'},{recipient:publicKey()}])assert.throws(()=>requireProbeSpec({...input,...patch}));
 }
 let args;const legacy={...spec(),plan:{id:'legacy'}};await executeProbeScheduler({execute:async(...values)=>{args=values;}},legacy);
 assert.equal(args.length,2);assert.deepEqual(args[1],[legacy.plan.id]);
});

test('actual bitmap budget charges 179-byte cycle and existing-recipient fee only, never legacy payment rent',async()=>{
 const rents={73:1398960,81:1454640,179:2136720,165:2039280};
 const connection={getMinimumBalanceForRentExemption:async bytes=>{assert(bytes!==100&&bytes!==174);return rents[bytes];},getBalance:async()=>3100000000};
 for(const asset of ['SOL','USDC']){
  const input=bitmapSpec(asset),budget=await quoteProbeBudget(connection,input);input.budget=budget;
  assert.equal(budget.rents.filter(row=>row.bytes===179).length,1);assert(!budget.rents.some(row=>row.bytes===100||row.bytes===174));
  assert.equal(probePayoutMaximumDebit(input),10000);
  assert.equal(setupInstructionRent(asset==='SOL'?'create_bitmap_cycle':'create_bitmap_cycle_token',budget),rents[179]);
  assert.equal(budget.tokenDebitUnits,asset==='USDC'?'2':'0');assert.equal(budget.maximumTransactions,5);
 }
});

test('one approved missing canonical USDC ATA adds only its real rent to the retained payout cap',async()=>{
 const input=bitmapSpec('USDC');input.recipientPreflight[1].ataExists=false;
 const rents={73:517575,81:538175,179:790525,165:754475};
 const connection={getMinimumBalanceForRentExemption:async n=>rents[n],getBalance:async()=>7828319978};
 input.budget=await quoteProbeBudget(connection,input);
 assert.equal(input.budget.maximumAuthorityDebitLamports,'3405225');assert.equal(probePayoutMaximumDebit(input),764475);
 assert.equal(input.budget.rents.filter(row=>row.bytes===165).length,2);assert(!input.budget.rents.some(row=>row.bytes===100));
 input.recipientPreflight[0].ataExists=false;await assert.rejects(quoteProbeBudget(connection,input),/one|approved/i);
});

test('setup transport quotes only the current asset and receipt mode, with no legacy174 lookup for bitmap plans',()=>{
 for(const [asset,mode,cycle,bytes]of [['SOL',true,'create_bitmap_cycle',179],['USDC',true,'create_bitmap_cycle_token',179],
  ['SOL',false,'create_reward_cycle',174],['USDC',false,'create_reward_cycle_token',174]]){
  const input=mode?bitmapSpec(asset):{...spec(),asset};input.budget={rents:[{bytes:73,lamports:517575},{bytes:81,lamports:538175},{bytes,lamports:790525}]};
  const costs=probeSetupRentCosts(input),disc=name=>sha256('global:'+name).slice(0,16);
  assert.deepEqual([...costs.keys()],[disc('initialize_reward_vault'),disc('initialize_reward_reserve'),disc(cycle)]);
  assert.equal(costs.get(disc(cycle)),790525);assert.equal(costs.size,3);
 }
});

test('only explicit live authority getter loads the production file-backed environment before resolving its signer',()=>{
 const input=spec(),order=[],authority={publicKey:Keypair.generate().publicKey};input.authority=String(authority.publicKey);
 assert.equal(probeAuthority(input,{loadEnvironment:()=>order.push('load'),createService:()=>{
  order.push('service');return{v3AuthorityKeypair:()=>{order.push('authority');return authority;}};}}),authority);
 assert.deepEqual(order,['load','service','authority']);
 assert.equal(String(denySigner(input.authority).publicKey),input.authority);assert.deepEqual(order,['load','service','authority']);
});

test('probe signer runs its bounded read-only pre-sign guard before accessing the existing local key or counting a signature',async()=>{
 let reads=0,guarded=0;const counter={signingCalls:0},authority={publicKey:Keypair.generate().publicKey,get secretKey(){reads++;throw Error('Private key must not be reached.');}};
 const signer=instrumentProbeSigner(authority,counter,{beforeSign:async()=>{guarded++;throw Error('Pre-sign bound refused.');}});
 await assert.rejects(signer.remoteSign(Buffer.from('message'),'legacy'),/Pre-sign bound/);
 assert.equal(guarded,1);assert.equal(reads,0);assert.equal(counter.signingCalls,0);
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

test('bitmap broadcast gate requires the actual durable whole group and identical original-wire references for both members',async()=>{
 const wire=Buffer.from('signed-bitmap-public-fixture'),leaves=BITMAP_PROBE_RECIPIENTS.map(recipient=>({recipient,amount:'500000'}));
 const attempt={version:1,mode:'bitmap',state:'prepared',leaves,signature:'original',messageHash:'batch',transactionBase64:wire.toString('base64')};
 const plan={manifest:{leaves},bitmapPayoutAttempts:{batch:attempt},payoutAttempts:Object.fromEntries(leaves.map(({recipient})=>[recipient,
  {version:2,mode:'bitmap',state:'prepared',batchId:'batch',messageHash:'batch',signature:'original'}]))};
 let sends=0,verified=0;
 const make=saved=>guardBitmapPayoutBroadcast({store:{read:async()=>({schedules:{p:saved}})},planId:'p',manifest:plan.manifest,verify:()=>verified++,broadcast:async()=>{sends++;return'original';}});
 const gate=make(plan);assert.equal(await gate(wire),'original');assert.equal(sends,1);assert.equal(verified,1);await assert.rejects(gate(wire),/one broadcast/);
 for(const mutate of [x=>{delete x.bitmapPayoutAttempts;},x=>{delete x.payoutAttempts[leaves[1].recipient];},
  x=>{x.payoutAttempts[leaves[1].recipient].signature='replacement';},x=>{x.bitmapPayoutAttempts.batch.leaves=x.bitmapPayoutAttempts.batch.leaves.slice(0,1);},
  x=>{x.manifest.leaves[0].amount='1';}]){const saved=structuredClone(plan);mutate(saved);await assert.rejects(make(saved)(wire));}
 assert.equal(sends,1);assert.equal(bitmapProbeAttempt(plan),attempt);
});

test('offline synthetic bank: production chain journals before submission, catches lost acknowledgement, and a fresh store reconciles without signing',
  {timeout:10000},async t=>{
  let networkCalls=0;t.mock.method(globalThis,'fetch',()=>{networkCalls++;throw Error('Offline synthetic bank forbids external network.');});
  const {createPayoutFixture}=await import('./readiness/reward-payout-fixture-core.mjs');
  const {devnetPayoutContext}=await import('./readiness/devnet-payout-context.mjs');
  const f=createPayoutFixture(devnetPayoutContext()),dir=await mkdtemp(join(tmpdir(),'reward-probe-offline-'));f.plan.id='synthetic-payout-probe';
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
  assert.equal(f.sends,1);assert.equal(f.latestCalls,latest);assert.equal(networkCalls,0);
});
