import test from'node:test';import assert from'node:assert/strict';import{mkdtemp,rm,realpath}from'node:fs/promises';import{tmpdir}from'node:os';import{join,dirname}from'node:path';
import{createAutomaticRewardStore}from'../server/automatic-reward-store.mjs';import{createAutomaticRewardChain}from'../server/automatic-reward-chain.mjs';import{xWalletChainFixture}from'./helpers/x-wallet-chain-fixture.mjs';
test('actual production chain creates missing reserve/cycle and pays X with wallet fees, unchanged gross and exact original restart',async t=>{
 t.mock.method(globalThis,'fetch',async()=>assert.fail('No external network.'));const f=xWalletChainFixture(),base=await realpath(tmpdir()),dir=await mkdtemp(join(base,'x-wallet-chain-'));t.after(async()=>{const p=await realpath(dir);assert.equal(dirname(p),base);await rm(p,{recursive:true});});
 const store=createAutomaticRewardStore(join(dir,'ledger.json'));await store.transaction(s=>{s.schedules[f.plan.id]=structuredClone(f.plan);});
 const make=signer=>createAutomaticRewardChain({connection:f.connection,programId:f.program,authority:signer,cluster:'devnet',expectedProgramDataSha256:f.context.programDataSha256,
  xWalletClaim:{plan:f.plan,store,requestApproval:f.approve,assertCurrent:async()=>{}}});
 const result=await make(f.signer).executeWalletX(f.plan);
 assert.equal(result.amount,'200000');assert.equal(result.grossRewardLamports,'200000');assert.equal(result.walletNetworkFeesLamports,'30000');assert.equal(result.netClaimLamports,'170000');assert.equal(f.sends,3);assert.equal(f.signs,3);
 assert.deepEqual(f.approvals.map(x=>x.phase),['reserve','cycle','payout']);assert(f.approvals.every(x=>x.feePayer===f.context.wallet&&x.accountRentPayer===f.context.authority));
 const state=await store.read();assert.equal(state.schedules[f.plan.id].status,'paid');assert.equal(state.schedules[f.plan.id].payments[f.context.wallet].grossRewardLamports,'200000');
 const prior=f.wires.map(w=>w.toString('base64'));
 const after=await make({publicKey:f.authority.publicKey,remoteSign:async()=>assert.fail('No new signature.')}).executeWalletX(f.plan);
 assert.equal(after.signature,result.signature);assert.equal(f.sends,3);assert.equal(f.signs,3);assert.deepEqual(f.wires.map(w=>w.toString('base64')),prior);
});
