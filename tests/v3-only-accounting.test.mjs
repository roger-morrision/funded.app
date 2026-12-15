import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PublicKey} from '@solana/web3.js';
import {v3AllocationPlan} from '../server/v3-allocation-plan.mjs';
import {v3RewardExperience} from '../server/v3-reward-experience.mjs';
import {v3PublicMetrics} from '../server/v3-public-metrics.mjs';
import {financialOperations} from '../server/product-insights.mjs';

const address = n => new PublicKey(new Uint8Array(32).fill(n)).toBase58();
const source = 's'.repeat(64), paymentSignature = 't'.repeat(64);
const now = Date.parse('2026-12-15T00:00:00Z');

function fixture() {
  const launch = JSON.parse(readFileSync(new URL('./fixtures/v3-launch-carry.json', import.meta.url), 'utf8'));
  launch.creator = address(2);
  launch.creatorWallet = address(3);
  launch.pumpFeeRoute.router = launch.creator;
  const proof = {cluster:'devnet', mint:launch.mint, programId:launch.pumpFeeRoute.programId,
    collectionSignature:source, settlementSignature:'u'.repeat(64), expectedLamports:'253598',
    allocationModel:'carry', categoryLamports:['202878', '20287', '1521', '633', '380', '10143', '12679', '5071'],
    position:{creatorPoolBeforeLamports:'0', creatorPoolAfterLamports:'202878'}};
  const allocationPlan = v3AllocationPlan({launch, settlement:proof});
  const collection = {cluster:'devnet', mint:launch.mint, programId:launch.pumpFeeRoute.programId,
    router:launch.creator, signature:source, scope:'per-mint-v3', status:'collected',
    onchainVerified:true, collectedLamports:'253598'};
  return {launch, state:{launches:{[launch.mint]:launch}, collections:{[source]:collection},
    v3Settlements:{[source]:{...proof, status:'finalized', allocationPlan}}}};
}

test('V3 reward projection uses finalized category allocations and matching native creator payout proof', () => {
  const {launch, state} = fixture();
  state.v3CreatorWalletPayout = {[source]:{cluster:'devnet', status:'finalized',
    mint:launch.mint, programId:launch.pumpFeeRoute.programId, collectionSignature:source,
    category:0, recipient:launch.creatorWallet, amount:'126798', signature:paymentSignature,
    balanceDeltaVerified:true}};
  const result = v3RewardExperience(state, {}, 'devnet', launch.creatorWallet);
  assert.deepEqual(result.tokens[0].totals, {collected:'253598', allocated:'253598', creator:'126798',
    holder:'76079', x:'0', community:'10143', buyback:'12679'});
  assert.equal(result.wallet.rows[0].creatorWithoutPayoutProofLamports, '0');
  assert.equal(result.wallet.rows[0].payouts[0].amountLamports, '126798');
  assert.equal(result.wallet.rows[0].payouts[0].source, 'finalized-v3-creator-wallet-payout');
  assert.equal(result.tokens[0].holderPaidLamports, '0', 'an allocation is not a holder payment');
  state.v3CreatorWalletPayout[source].programId = address(9);
  const wrongProgram = v3RewardExperience(state, {}, 'devnet', launch.creatorWallet);
  assert.deepEqual(wrongProgram.wallet.rows[0].payouts, []);
  assert.equal(wrongProgram.wallet.rows[0].creatorWithoutPayoutProofLamports, '126798');
});

test('old launch and collection scopes cannot supply current reward totals', () => {
  const {launch, state} = fixture();
  state.collections[source].scope = 'per-mint-v2';
  let result = v3RewardExperience(state, {}, 'devnet');
  assert.equal(result.tokens[0].collectionCount, 0);
  assert.equal(result.tokens[0].totals.collected, '0');
  assert.deepEqual(result.events, []);
  state.collections[source].scope = 'per-mint-v3';
  launch.pumpFeeRoute.scope = 'per-mint-v2';
  result = v3RewardExperience(state, {}, 'devnet');
  assert.deepEqual(result.tokens, []);
  assert.deepEqual(result.events, []);
});

test('missing V3 allocation and reward ledger do not inherit old settlement amounts or payment success', () => {
  const {state} = fixture();
  delete state.v3Settlements;
  state.settlements = {[source]:{claimSignature:source, asset:'SOL', grossCreatorFees:'0.000253598',
    creatorDestinations:{creatorWallet:'0.000126798', holderAirdrop:'0.000076079'}}};
  const result = v3RewardExperience(state, null, 'devnet');
  assert.equal(result.tokens[0].totals.collected, '253598');
  assert.equal(result.tokens[0].totals.allocated, '0');
  assert.equal(result.tokens[0].availableHolderPoolLamports, null);
  assert.equal(result.evidence.status, 'partial');
  assert.equal(result.community.paidLamports, null);
  assert.deepEqual(result.events.map(row => row.kind), ['fee-collected']);
  const operations = financialOperations(state, null, 'devnet', now);
  assert.equal(operations.retryAttempts, null);
  assert.equal(operations.rewardLedgerAvailable, false);
  assert.equal(operations.reconciliation.status, 'unavailable');
});

test('financial operations exclude old or unverified launches and orders from another V3 program', () => {
  const {launch, state} = fixture();
  const oldMint = address(4), unscopedMint = address(5), unverifiedMint = address(6);
  state.launches[oldMint] = {...structuredClone(launch), mint:oldMint, creatorWallet:address(7)};
  state.launches[oldMint].pumpFeeRoute.scope = 'per-mint-v2';
  state.launches[unscopedMint] = {...structuredClone(launch), mint:unscopedMint, creatorWallet:address(8)};
  delete state.launches[unscopedMint].pumpFeeRoute.scope;
  state.launches[unverifiedMint] = {...structuredClone(launch), mint:unverifiedMint, onchainVerified:false};
  const current = {mint:launch.mint, programId:launch.pumpFeeRoute.programId, status:'failed',
    createdAt:'2026-12-14T23:59:00Z'};
  state.v3BuybackOrders = {current, old:{...current, mint:oldMint}, unscoped:{...current, mint:unscopedMint},
    unverified:{...current, mint:unverifiedMint}, wrongProgram:{...current, programId:address(9)}};
  const result = financialOperations(state, {}, 'devnet', now);
  assert.equal(result.logicalOperations, 1);
  assert.equal(result.pendingBuybackOperations, 1);
  assert.equal(result.failedRecordedOperations, 1);
  assert.equal(result.oldestPendingSeconds, 60);
  assert.deepEqual(result.creators.map(row => ({wallet:row.wallet, launches:row.launches})),
    [{wallet:launch.creatorWallet, launches:1}]);
});

test('processing timing requires the current V3 launch scope and matching source identity', () => {
  const {launch, state} = fixture();
  state.collections[source].recordedAt = '2026-12-14T23:59:00Z';
  state.v3Settlements[source].finalizedAt = '2026-12-14T23:59:30Z';
  assert.deepEqual(financialOperations(state, {}, 'devnet', now).timing.collectionToSettlement,
    {samples:1, medianSeconds:30, p95Seconds:30});
  for (const change of [
    candidate => { candidate.launches[launch.mint].pumpFeeRoute.scope = 'per-mint-v2'; },
    candidate => { delete candidate.launches[launch.mint].pumpFeeRoute.scope; },
    candidate => { candidate.collections[source].scope = 'per-mint-v2'; },
    candidate => { candidate.collections[source].programId = address(9); },
    candidate => { candidate.collections[source].router = address(9); },
  ]) {
    const candidate = structuredClone(state);
    change(candidate);
    const timing = financialOperations(candidate, {}, 'devnet', now).timing;
    assert.deepEqual(timing.collectionToSettlement, {samples:0, medianSeconds:null, p95Seconds:null});
    assert.deepEqual(timing.approvalBacklog, {count:0, oldestSeconds:null});
  }
});

test('current V3 public metrics retain finalized community holder claim coverage', () => {
  const {launch, state} = fixture();
  const rewards = {communityClaimIndex:{cluster:'devnet', commitment:'finalized', status:'verified',
    indexedAt:new Date().toISOString(), drops:[{mint:launch.mint}],
    payments:[{mint:launch.mint, recipient:address(4), payment:address(5), amountBaseUnits:'17'}]}};
  const community = v3PublicMetrics(state, {}, {}, rewards, 'devnet').feePayoutStats.fundedHolder;
  assert.equal(community.status, 'verified');
  assert.equal(community.claimCount, 1);
  assert.equal(community.top.recipient, address(4));
  assert.deepEqual(community.top.tokens, [{mint:launch.mint, symbol:null}]);
});
