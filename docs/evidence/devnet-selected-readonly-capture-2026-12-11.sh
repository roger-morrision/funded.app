set -eu
app=funded-vip-devnet-app-1
test "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}:{{index .Config.Labels "com.docker.compose.service"}}' "$app")" = funded-vip-devnet:app
test "$(docker inspect --format '{{.Image}}' "$app")" = sha256:2bf05ae80a8136ce6b8cd4fbcb68ee5c83ab58a4f2cc8caa8a6e3b28c20f869a
docker exec -i --user 1000:1000 -w /app "$app" node --input-type=module - <<'NODE'
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import pg from 'pg';
import { pgPoolConfig } from './server/db-config.mjs';
import { rewardLedgerPath } from './server/reward-ledger-path.mjs';
import { v3SourceAllocation } from './server/v3-residual-source.mjs';
import { expectedCreatorRewardAmount } from './server/v3-reward-funding-records.mjs';
import { v3BuybackNextOrder, v3BuybackSourceSpent } from './server/v3-buyback-orders.mjs';
import { qaSourceFinancialProjectionV4 } from './server/devnet-qa-source-contract-v4.mjs';
import { BUYBACK_QA_MINTS, eligibleQaBuybackSources } from './scripts/devnet-e2e/buyback-worker-acceptance.mjs';

const build = '728a9bfa676cb7648fa6260c51661cf183996ad7';
const program = '9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf';
const c5 = 'C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64';
const mintLabel = new Map([[BUYBACK_QA_MINTS[0], 'Cpo'], [BUYBACK_QA_MINTS[1], 'Bk'], [c5, 'C5']]);
const sig = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const positive = /^[1-9][0-9]*$/;
const keyHash = key => createHash('sha256').update(key).digest('hex');
const tally = (counts, key) => { counts[key] = (counts[key] || 0) + 1; };
const notPaid = new Set(['prepared', 'blocked', 'indexing', 'deferred', 'distributing', 'funded', 'ready', 'scheduled', 'active', 'payable', 'pending']);
const originalStates = new Set(['signed', 'submitted', 'verification-pending', 'reconciliation-pending',
  'retry-pending', 'signing', 'broadcast', 'broadcasting', 'sending', 'executing', 'prepared', 'preparing', 'processing',
  'awaiting-confirmation', 'funding', 'transport-intent', 'transport-pending']);
const isOriginalState = value => originalStates.has(value);
const signed = row => [row.signature, row.settlementSignature, row.fundingSignature,
  row.payoutSignature, row.closeSignature, row.closingSignature, row.transport?.signature,
  row.payment?.signature].some(value => typeof value === 'string' && sig.test(value));
const now = Date.now;
const tableNames = ['launches', 'collections', 'v3Settlements', 'v3MintAutomationInitializations', 'v3BuybackOrders', 'v3CommunityFunding',
  'v3CreatorRewardFunding', 'v3HolderRewardFunding', 'v3CreatorWalletPayout', 'v3ReferralPayouts',
  'v3OperationsPayout', 'v3XClaims', 'v3TokenBonusSources', 'v3TokenBonusConversions', 'communityExecutions',
  'v3AgencyExecutions', 'v3AgencyPromotions', 'alerts'];
const state = Object.fromEntries(tableNames.map(key => [key, Object.create(null)]));
let stage = 'scope';
try {
  assert(process.getuid() === 1000 && process.cwd() === '/app' && process.env.SOLANA_CLUSTER === 'devnet'
    && process.env.FUNDED_BUILD_ID === build && process.env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID === program);
  stage = 'postgres';
  const database = process.env.DATABASE_URL_FILE
    ? (await readFile(process.env.DATABASE_URL_FILE, 'utf8')).trim() : process.env.DATABASE_URL;
  const pool = new pg.Pool({ ...pgPoolConfig(database), max: 1, connectionTimeoutMillis: 5000,
    statement_timeout: 6000, query_timeout: 7000, options: '-c default_transaction_read_only=on' });
  let pgReadAt;
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { rows } = await client.query('SELECT bucket, entity_key, payload FROM state_entities WHERE bucket=ANY($1::text[]) LIMIT 20001', [tableNames]);
      assert(rows.length <= 20000);
      for (const row of rows) state[row.bucket][row.entity_key] = row.payload;
      pgReadAt = new Date().toISOString();
      await client.query('COMMIT');
    } finally { client.release(); }
  } finally { await pool.end(); }
  stage = 'exact projection shape';
  const earlySupported = new Set(['collections','v3Settlements','v3BuybackOrders','v3MintAutomationInitializations',
    'v3XClaims','v3CreatorRewardFunding','tickets','actors']);
  const historyProjection = Object.fromEntries(BUYBACK_QA_MINTS.map(mint => {
    const projection = qaSourceFinancialProjectionV4({ ...state, alerts: { ...state.alerts } }, mint);
    const groups = Object.entries(projection).filter(([name]) => !['launch','alert'].includes(name));
    const nonEmptyBuckets = Object.fromEntries(groups.filter(([, records]) => Object.keys(records).length)
      .map(([name, records]) => [name, Object.keys(records).length]));
    const automation = projection.v3MintAutomationInitializations[mint];
    return [mintLabel.get(mint), { selectionRows: Object.values(nonEmptyBuckets).reduce((sum,count)=>sum+count,0),
      nonEmptyBuckets, outsideSupportedBuckets: Object.entries(nonEmptyBuckets).filter(([name]) => !earlySupported.has(name)).map(([name,count])=>({name,count})),
      creatorFundingWithoutRequiredWalletContext: Object.values(projection.v3CreatorRewardFunding)
        .filter(row=>row.xWalletPreFunding?.context?.intent?.mint !== mint).length,
      automation: automation ? { state: automation.status ?? null, hasRetainedSignature: Boolean(automation.signature),
        hasRetainedWire: Boolean(automation.signedTransaction), hasIntent: Boolean(automation.intent) } : null,
      alertStatus: projection.alert?.status ?? null
    }];
  }));
  stage = 'buyback';
  const buyback = Object.fromEntries(BUYBACK_QA_MINTS.map(mint => [mintLabel.get(mint), {
    verifiedFinalizedSources: 0, remainingBelow10000: 0, remainingAtLeast10000: 0, blockedNextOrder: 0,
    maximumRecordedRemainingLamports: '0'
  }]));
  for (const [source, settlement] of Object.entries(state.v3Settlements)) {
    const collection = state.collections[source];
    const mint = settlement.mint;
    const launch = state.launches[mint];
    if (!BUYBACK_QA_MINTS.includes(mint) || launch?.cluster !== 'devnet' || launch.onchainVerified !== true
      || launch.pumpFeeRoute?.programId !== program || settlement.status !== 'finalized'
      || collection?.signature !== source || collection.mint !== mint || collection.cluster !== 'devnet'
      || collection.status !== 'collected' || collection.onchainVerified !== true) continue;
    const allocated = BigInt(settlement.allocationPlan?.protocol?.buybackLamports || 0);
    const remaining = allocated - v3BuybackSourceSpent(state, source, program);
    const next = v3BuybackNextOrder(state, source);
    const bucket = buyback[mintLabel.get(mint)];
    bucket.verifiedFinalizedSources++;
    if (remaining >= 10000n) {
      bucket.remainingAtLeast10000++;
      if (next.row && (next.row.signature || next.row.status !== 'queued')) bucket.blockedNextOrder++;
    } else bucket.remainingBelow10000++;
    if (remaining > BigInt(bucket.maximumRecordedRemainingLamports)) bucket.maximumRecordedRemainingLamports = String(remaining);
  }
  const eligible = eligibleQaBuybackSources({ state, qaMints: BUYBACK_QA_MINTS, programId: program });
  assert(eligible.length <= 60);
  stage = 'pg summary';
  const selectedPgOriginals = [];
  const allPgOriginalStatusCounts = {};
  for (const bucket of tableNames.filter(key => key !== 'launches')) {
    for (const [key, row] of Object.entries(state[bucket])) {
      const status = row.status || row.state;
      if (!isOriginalState(status) || (row.cluster && row.cluster !== 'devnet')) continue;
      const signedMarker = signed(row);
      tally(allPgOriginalStatusCounts, [bucket, status, signedMarker ? 'signature-field' : 'no-signature-field'].join('/'));
      const mint = row.mint ?? row.intent?.mint ?? state.collections[row.collectionSignature]?.mint;
      if (mintLabel.has(mint)) selectedPgOriginals.push({ bucket, status, mintLabel: mintLabel.get(mint), keyHash: keyHash(key), signedMarker });
    }
  }
  assert(selectedPgOriginals.length <= 100);
  const xPg = { fundingFinalizedNotRecordedPaid: 0, deferredFundingCandidates: 0, recordedPaid: 0 };
  const xCandidates = [];
  const goodX = (launch, collection, mint) => launch?.onchainVerified && launch.cluster === 'devnet'
    && launch.pumpFeeRoute?.scope === 'per-mint-v3' && Boolean(launch.xUserId)
    && collection?.mint === mint && collection.onchainVerified && collection.status === 'collected';
  for (const [key, funding] of Object.entries(state.v3CreatorRewardFunding)) {
    let source;
    try { source = v3SourceAllocation(state, key); } catch { continue; }
    const amount = source.allocation?.creatorDirected?.xLamports;
    const holder = source.allocation?.creatorDirected?.holderLamports;
    const settlement = state.v3Settlements[source.collectionSignature];
    const launch = state.launches[funding.mint];
    const row = state.v3XClaims[key];
    if (source.residualPlanHash && funding.residualPlanHash !== source.residualPlanHash) continue;
    if (funding.status !== 'finalized' || settlement?.status !== 'finalized' || settlement.mint !== funding.mint
      || !goodX(launch, state.collections[source.collectionSignature], funding.mint)
      || !positive.test(String(amount || '')) || !/^\d+$/.test(String(holder || ''))
      || funding.amount !== String(expectedCreatorRewardAmount(funding, source.allocation.creatorDirected))
      || (row && (String(row.xUserId) !== String(launch.xUserId) || row.mint !== funding.mint || row.amountLamports !== amount))) continue;
    const payment = row?.payment;
    if (row?.status === 'paid' && payment?.finalized === true && payment?.balanceDeltaVerified === true) xPg.recordedPaid++;
    else {
      xPg.fundingFinalizedNotRecordedPaid++;
      xCandidates.push({ key, claim: row, funding, settlement, claimant: launch.xUserId, type: 'funded' });
    }
  }
  for (const [key, settlement] of Object.entries(state.v3Settlements)) {
    if (!state.v3CreatorRewardFunding[key] && settlement.status === 'finalized'
      && settlement.allocationPlan?.status === 'allocated-not-funded'
      && goodX(state.launches[settlement.mint], state.collections[key], settlement.mint)
      && positive.test(String(settlement.allocationPlan?.creatorDirected?.xLamports || ''))) {
      xPg.deferredFundingCandidates++;
      xCandidates.push({ key, claim: state.v3XClaims[key], settlement, claimant: state.launches[settlement.mint].xUserId,
        type: 'deferred' });
    }
  }
  stage = 'reward file';
  const path = rewardLedgerPath();
  const identity = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
  assert(path.startsWith('/app/data/') && /(?:^|\.)automatic-rewards\.json$/.test(basename(path))
    && await realpath(dirname(path)) === dirname(path));
  const start = await lstat(path, { bigint: true });
  assert(start.isFile() && !start.isSymbolicLink() && start.size > 0n && start.size <= 64n * 1024n * 1024n);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let reward, fileReadAt;
  try {
    assert(identity(start) === identity(await handle.stat({ bigint: true })));
    const bytes = Buffer.alloc(Number(start.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      assert(bytesRead > 0);
      offset += bytesRead;
    }
    assert(identity(start) === identity(await handle.stat({ bigint: true }))
      && identity(start) === identity(await lstat(path, { bigint: true })));
    fileReadAt = new Date().toISOString();
    reward = JSON.parse(bytes.toString('utf8'));
  } finally { await handle.close(); }
  stage = 'reward summary';
  assert([1, 2].includes(reward.version) && reward.schedules && typeof reward.schedules === 'object');
  const fileReport = { scheduleCount: Object.keys(reward.schedules).length, selectedScheduleCounts: {}, x: {},
    selectedUnpaidManifests: [], selectedCommunity: [], selectedRetainedAttempts: [], globalLiveUnpaidManifests: {},
    communityCounts: { recorded: 0, activeGenuineManifest: 0, closedOrPastDeadline: 0, unknownDeadline: 0 },
    communityExecutionStatusCounts: {} };
  for (const [key, row] of Object.entries(reward.schedules)) {
    if (!row || typeof row !== 'object' || (row.cluster && row.cluster !== 'devnet')) continue;
    const label = mintLabel.get(row.mint);
    const classification = (row.kind || 'missing') + '/' + (row.status || 'missing');
    if (label) tally(fileReport.selectedScheduleCounts, label + '/' + classification);
    if (row.kind === 'x') tally(fileReport.x, (row.feePayerMode || 'legacy') + '/' + (row.status || 'missing'));
    const recipients = Array.isArray(row.manifest?.leaves) ? row.manifest.leaves.length : 0;
    const paidCount = recipients ? row.manifest.leaves.filter(leaf => {
      const payment = row.payments?.[leaf.recipient];
      return payment?.status === 'paid' && payment.finalized === true && payment.balanceDeltaVerified === true;
    }).length : 0;
    const expiresAt = row.manifest?.expiresAt ?? row.expiresAt;
    if (recipients && paidCount < recipients && notPaid.has(row.status)) {
      const deadlineAhead = Number.isSafeInteger(expiresAt) && expiresAt > Math.floor(now() / 1000);
      if (deadlineAhead) tally(fileReport.globalLiveUnpaidManifests, classification);
      if (label) fileReport.selectedUnpaidManifests.push({ mintLabel: label, keyHash: keyHash(key),
        kind: row.kind, status: row.status, recipientCount: recipients, recordedVerifiedPaid: paidCount,
        expiresAt: Number.isSafeInteger(expiresAt) ? expiresAt : null, deadlineAhead });
    }
    if (label) for (const journal of ['payoutAttempts', 'xWalletAttempts', 'bitmapPayoutAttempts', 'executionJournal', 'attempts']) {
      const attempts = Object.values(row[journal] || {}).filter(attempt => attempt && isOriginalState(attempt.status || attempt.state));
      if (attempts.length) fileReport.selectedRetainedAttempts.push({ mintLabel: label, keyHash: keyHash(key), kind: row.kind,
        scheduleStatus: row.status, journal, records: attempts.length, signedMarkers: attempts.filter(signed).length });
    }
  }
  for (const [mint, row] of Object.entries(reward.communityDrops || {})) {
    const label = mintLabel.get(mint) || mintLabel.get(row?.mint);
    if (!row || (row.cluster && row.cluster !== 'devnet')) continue;
    fileReport.communityCounts.recorded++;
    const expiresAt = row.manifest?.expiresAt;
    const deadlineAhead = Number.isSafeInteger(expiresAt) && expiresAt > Math.floor(now() / 1000);
    if (row.closed === true || row.closedAt || (Number.isSafeInteger(expiresAt) && !deadlineAhead)) {
      fileReport.communityCounts.closedOrPastDeadline++;
    } else if (!Number.isSafeInteger(expiresAt)) {
      fileReport.communityCounts.unknownDeadline++;
    } else if (row.snapshotBasis === 'pump-migration' && row.manifest?.leaves?.length) {
      fileReport.communityCounts.activeGenuineManifest++;
    }
    if (!label) continue;
    fileReport.selectedCommunity.push({ mintLabel: label, status: row.status ?? null,
      recipientCount: Array.isArray(row.manifest?.leaves) ? row.manifest.leaves.length : null,
      recordedPaidCount: typeof row.paidCount === 'number' ? row.paidCount : null,
      expiresAt: Number.isSafeInteger(expiresAt) ? expiresAt : null,
      deadlineAhead });
  }
  for (const row of Object.values(reward.communityExecutions || {})) {
    if (row && (!row.intent?.cluster || row.intent.cluster === 'devnet')) {
      tally(fileReport.communityExecutionStatusCounts, [row.status || 'missing', signed(row) ? 'signature-field' : 'no-signature-field'].join('/'));
    }
  }
  xPg.ownerPartitionCount = new Set(xCandidates.map(row => String(row.claimant))).size;
  xPg.listingDisposition = {};
  for (const candidate of xCandidates) {
    const { key, claim, funding, settlement, claimant, type } = candidate;
    const schedule = reward.schedules[`direct:x:${key}`] ?? (claim?.batchId && (
      reward.schedules[claim.batchId] ?? reward.schedules[`direct:x:${claim.batchId}`]));
    const hasProofFields = Array.isArray(funding?.xWalletFeeProofs) && funding.xWalletFeeProofs.length > 0;
    let disposition;
    if (schedule) disposition = (schedule.feePayerMode || 'legacy') + '/stored-schedule/' + schedule.status;
    else if (claim?.batchId) disposition = 'retained-batch-metadata';
    else if (type === 'funded') disposition = hasProofFields ? 'funded-with-wallet-fee-proof-fields' : 'funded-without-wallet-fee-proof-fields';
    else if (claim?.status === 'paid') disposition = 'prior-recorded-paid';
    else if (String(settlement.allocationPlan.creatorDirected?.xUserId) !== String(claimant)) disposition = 'allocation-identity-mismatch';
    else disposition = 'fresh-batch-enumeration-shape';
    tally(xPg.listingDisposition, type + '/' + disposition);
  }
  assert(fileReport.selectedRetainedAttempts.length <= 100 && fileReport.selectedUnpaidManifests.length <= 100);
  console.log(JSON.stringify({ build, pgReadAt, fileReadAt, readOnly: true, rpcCalls: 0, signatures: 0, mutations: 0,
    scope: 'Exact release PG read-only snapshot and separate stable FILE read; Cpo, Bk and C5 selected records; global PG marker and X counts are ancillary only.',
    buyback, eligibleBuybackRows: eligible, selectedPgOriginals, allPgOriginalStatusCounts, xPg, historyProjection,
    rewardFileBytes: Number(start.size), fileReport }));
} catch {
  console.error('Read-only Devnet collection stopped at ' + stage);
  process.exitCode = 1;
}
NODE
