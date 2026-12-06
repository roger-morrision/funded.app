import test from 'node:test';
import assert from 'node:assert/strict';
import {agencyPublicSummary} from '../server/agency-public-summary.mjs';
import {agencySelectionMask} from '../agency-mint-router-v3.js';
import {agencyRowStatus,agencyWaitReason,agencyCheckAge,agencyMilestoneProgress} from '../src/features/marketing/agency-token-table.js';

const programId='9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',approvedHash='a'.repeat(64),build='b'.repeat(40),now=Date.parse('2026-12-06T10:00:00Z');
const mints=['Mint1111111111111111111111111111111111111','Mint2222222222222222222222222222222222222','Mint3333333333333333333333333333333333333','Mint4444444444444444444444444444444444444'];
const selectedAgents=['buyback-100k','buyback-300k'];
const launch=mint=>({mint,symbol:mint.slice(4,8),cluster:'devnet',onchainVerified:true,marketingAgency:{selectedAgents},
  pumpFeeRoute:{programId,protocolSplit:{agencyPercent:10}}});
const budget=(mint,ageMs,extra={})=>({mint,programId,approvedHash,build,verified:true,scope:'finalized-pump-sources-and-agency-vault',slot:5,
  policyFingerprint:'c'.repeat(64),paidLamports:'1000',spentLamports:'200',selectedMask:agencySelectionMask(selectedAgents),completedMask:0,
  rules:{marketCapUsd:[1,2]},milestoneChecks:[{agent:1,status:'awaiting-funding'},{agent:2,status:'below-threshold'}],
  checkedAt:new Date(now-ageMs).toISOString(),...extra});

test('coins checked earlier keep their last verified check, marked stale; only fresh checks count toward totals', () => {
  const state={launches:Object.fromEntries(mints.map(mint=>[mint,launch(mint)])),adminSettings:{agencyBudgets:{
    [mints[0]]:budget(mints[0],60_000),
    [mints[1]]:budget(mints[1],40*60_000),
    [mints[2]]:budget(mints[2],2*24*3600_000),
    [mints[3]]:budget(mints[3],60_000,{approvedHash:'d'.repeat(64)})}}};
  const summary=agencyPublicSummary({state,programId,approvedHash,build,now});
  const byMint=Object.fromEntries(summary.launches.map(row=>[row.mint,row]));
  assert.equal(byMint[mints[0]].status,'worker-verified-snapshot');
  assert.equal(byMint[mints[1]].status,'worker-snapshot-stale');
  assert.equal(byMint[mints[1]].ageSeconds,2400);
  assert.equal(byMint[mints[1]].paidLamports,'1000');
  assert.equal(byMint[mints[2]].status,'awaiting-fresh-finalized-snapshot');
  assert.equal(byMint[mints[3]].status,'awaiting-fresh-finalized-snapshot');
  assert.equal(byMint[mints[2]].paidLamports,undefined);
  assert.equal(summary.funding.status,'partial');
  assert.equal(summary.funding.collectedLamports,null);
});

test('a check from the previous build is shown as stale, not dropped', () => {
  const state={launches:{[mints[0]]:launch(mints[0])},adminSettings:{agencyBudgets:{[mints[0]]:budget(mints[0],30_000,{build:'e'.repeat(40)})}}};
  const [row]=agencyPublicSummary({state,programId,approvedHash,build,now}).launches;
  assert.equal(row.status,'worker-snapshot-stale');
});

test('the table says why each coin waits and how old its check is', () => {
  const row={...budget(mints[0],0),status:'worker-snapshot-stale',ageSeconds:2400};
  assert.equal(agencyWaitReason(row),'Awaiting funding, Below milestone');
  assert.equal(agencyRowStatus(row,{exact:true}),'Awaiting funding, Below milestone · checked 40 min ago');
  assert.equal(agencyRowStatus({...row,status:'worker-verified-snapshot'},{exact:true}),'Awaiting funding, Below milestone');
  assert.equal(agencyRowStatus({...row,completedMask:row.selectedMask},{exact:true}),'Actions completed · checked 40 min ago');
  assert.equal(agencyRowStatus({...row,milestoneChecks:[],paidLamports:'0',spentLamports:'0'},{exact:true}),'Awaiting funding · checked 40 min ago');
  assert.equal(agencyRowStatus({mint:mints[0],status:'awaiting-fresh-finalized-snapshot'},{exact:false}),'Awaiting first check');
  assert.equal(agencyCheckAge(30),'30 s ago');
  assert.equal(agencyCheckAge(3*3600),'3 h ago');
  assert.equal(agencyMilestoneProgress({targets:[1,2],completedMask:2},0),'Completed');
  assert.equal(agencyMilestoneProgress({targets:[1,2],completedMask:2},1),'$2 · market cap unavailable');
});
