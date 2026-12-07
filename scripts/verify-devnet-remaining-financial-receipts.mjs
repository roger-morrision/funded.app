// Run inside the Devnet app environment. Never loads signer, OAuth or mail secrets.
// node scripts/verify-devnet-remaining-financial-receipts.mjs --output /tmp/audit.json [--protocol-sample 3]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { Connection, PublicKey, TransactionInstruction } from '@solana/web3.js';
import { DEVNET_GENESIS_HASH, readProgramDataEvidence, rewardAddresses } from '../server/automatic-reward-chain.mjs';
import { createAutomaticPayoutVerifier, loadAutomaticPayoutProof } from '../server/x-auto-payouts.mjs';
import { finalizedAdminTransfer } from '../server/admin-withdrawals.mjs';
import { loadFinalizedV3Buyback } from '../server/v3-buyback-proof.mjs';
import { rewardPayoutProof } from '../server/reward-payout-evidence.mjs';
import { rewardLedgerPath } from '../server/reward-ledger-path.mjs';
import { guardRpcFinancialResponse } from '../server/rpc-financial-integers.mjs';

const reason = error => String(error.message || error).replace(/https?:\/\/[^\s"']+/g, '[redacted-url]').slice(0, 300);
const instruction = row => new TransactionInstruction({ programId: new PublicKey(row.programId),
  data: Buffer.from(row.data, 'base64'), keys: row.keys.map(key => ({ ...key, pubkey: new PublicKey(key.pubkey) })) });

export function selectFinalizedRecords(bucket = {}, limit = null) {
  assert(limit === null || Number.isSafeInteger(limit) && limit >= 1 && limit <= 100);
  const entries = Object.entries(bucket);
  const finalized = entries.filter(([, row]) => row.status === 'finalized')
    .sort(([a, x], [b, y]) => (y.slot || 0) - (x.slot || 0) || a.localeCompare(b));
  return { selected: limit === null ? finalized : finalized.slice(0, limit), finalizedCount: finalized.length,
    pending: entries.filter(([, row]) => row.status !== 'finalized').map(([key, row]) => ({ key, status: row.status || 'unspecified' })) };
}

export function assertHistoricalXBinding({ schedule, recipient, payment, addresses, proof }) {
  const leaf = schedule.manifest.leaves.find(row => row.recipient === recipient);
  assert(leaf && payment.status === 'paid' && payment.finalized === true && payment.balanceDeltaVerified === true);
  assert.equal(String(addresses.cycle), schedule.cycle);
  assert.equal(String(addresses.payment), payment.payment);
  assert.equal(payment.amount, leaf.amount);
  assert.equal(proof?.signature, payment.signature);
  assert.equal(proof?.amount, leaf.amount);
  assert.equal(proof?.amountReceived, leaf.amount);
  assert.equal(proof?.balanceDeltaVerified, true);
}

export async function auditRemainingReceipts({ connection, programId, approvedHash, state, ledger, protocolSample = 3 }) {
  // Shared collection, batch and receipt reads are fetched once per audit.
  const originalConnection = connection, cached = Object.create(connection), reads = new Map();
  for (const method of ['getTransaction', 'getAccountInfo', 'getParsedTransaction', 'getSignatureStatuses']) {
    cached[method] = (...args) => {
      const key = method + JSON.stringify(args);
      if (!reads.has(key)) reads.set(key, originalConnection[method](...args));
      return reads.get(key);
    };
  }
  connection = cached;
  const program = new PublicKey(programId).toBase58();
  assert.match(approvedHash || '', /^[a-f0-9]{64}$/);
  assert.equal(await connection.getGenesisHash(), DEVNET_GENESIS_HASH);
  const deployed = await readProgramDataEvidence(connection, program);
  assert(deployed.account?.executable && deployed.sha256 === approvedHash, 'Devnet executable differs from approved hash.');
  const results = [], pending = [], selections = {}, verifiers = new Map();
  const launchFor = mint => {
    const launch = state.launches?.[mint];
    assert(launch?.cluster === 'devnet' && launch.onchainVerified === true);
    assert.equal(launch.pumpFeeRoute?.programId, program);
    return launch;
  };
  const verifierFor = launch => {
    const authority = launch.pumpFeeRoute.initialAuthority;
    if (!verifiers.has(authority)) verifiers.set(authority, createAutomaticPayoutVerifier({ connection,
      programId: program, authority, approvedHash, readProgram: async () => deployed }));
    return verifiers.get(authority);
  };
  const selected = (bucket, limit = null) => {
    const selection = selectFinalizedRecords(state[bucket], limit);
    selections[bucket] = { finalized: selection.finalizedCount, selected: selection.selected.length, limit };
    pending.push(...selection.pending.map(row => ({ bucket, ...row })));
    return selection.selected;
  };
  const audit = async (kind, key, work) => {
    try { results.push({ kind, key, status: 'verified', ...await work() }); }
    catch (error) { results.push({ kind, key, status: 'unverified', reason: reason(error) }); }
  };
  for (const [key, row] of Object.entries(state.adminAudit || {}).filter(([, row]) => row.action === 'wallet-withdrawal')) {
    await audit('admin-withdrawal', key, async () => {
      const proof = await finalizedAdminTransfer(connection, row.signature); assert(proof);
      assert.equal(proof.source, row.source); assert.equal(proof.destination, row.destination);
      assert.equal(String(proof.amount), row.amountLamports);
      return { signature: row.signature, slot: proof.tx.slot, amountLamports: String(proof.amount),
        feeLamports: String(proof.tx.meta.fee), scope: 'finalized-source-debit-destination-credit' };
    });
  }
  pending.push(...Object.entries(state.adminWithdrawalIntents || {}).filter(([, row]) => row.status !== 'finalized')
    .map(([key, row]) => ({ bucket: 'adminWithdrawalIntents', key, status: row.status })));
  for (const [id, schedule] of Object.entries(ledger.schedules || {}).filter(([, row]) => row.kind === 'x')) {
    if (schedule.status !== 'paid') { pending.push({ bucket: 'x-schedules', key: id, status: schedule.status }); continue; }
    const recipients = new Set([...Object.keys(schedule.payments || {}), ...(schedule.manifest?.leaves || []).map(row => row.recipient)]);
    if (!recipients.size) results.push({ kind: 'x-payout', key: id, status: 'unverified', reason: 'Paid X schedule has no recipients.' });
    for (const recipient of recipients) await audit('x-payout', id, async () => {
      const payment = schedule.payments?.[recipient]; assert(payment, 'Manifest recipient has no saved payment.');
      const launch = launchFor(schedule.mint), authority = launch.pumpFeeRoute.initialAuthority;
      let fullSourceVerification;
      try {
        await verifierFor(launch).verifyAutomaticPayout({ kind: 'x', mint: schedule.mint,
          scheduleId: id, recipient, signature: payment.signature }, { state, rewardState: ledger });
        fullSourceVerification = { status: 'verified' };
      } catch (error) { fullSourceVerification = { status: 'unavailable', reason: reason(error) }; }
      const addresses = rewardAddresses({ programId: program, authority, mint: schedule.mint,
        cycleId: schedule.manifest.cycleId, recipient });
      const tx = await connection.getTransaction(payment.signature, { commitment: 'finalized', maxSupportedTransactionVersion: 1 });
      assert(tx?.transaction?.signatures?.includes(payment.signature));
      const proof = rewardPayoutProof(tx, { program, cycle: addresses.cycle, vault: addresses.vault,
        manifest: schedule.manifest, leaf: schedule.manifest.leaves.find(row => row.recipient === recipient), bitmap: false });
      assertHistoricalXBinding({ schedule, recipient, payment, addresses, proof });
      const current = await connection.getAccountInfo(addresses.payment, 'finalized');
      let currentPdaVerification;
      try {
        await loadAutomaticPayoutProof({ connection, programId: program, authority, schedule, recipient });
        currentPdaVerification = { status: 'verified' };
      } catch (error) { currentPdaVerification = { status: 'unavailable', reason: reason(error) }; }
      return { signature: payment.signature, recipient, amountLamports: proof.amount,
        scope: 'historical-finalized-instruction-Merkle-proof-vault-debit-recipient-credit',
        currentPaymentPdaPresent: Boolean(current), currentPdaVerification, fullSourceVerification };
    });
  }
  for (const [bucket, kind] of [['v3OperationsPayout', 'operations'], ['v3CommunityFunding', 'community']]) {
    for (const [source, row] of selected(bucket, protocolSample)) await audit(kind, source, async () => {
      const proof = await verifierFor(launchFor(row.mint)).verifyAutomaticPayout({ kind, mint: row.mint,
        source, recipient: row.recipient, signature: row.signature }, { state, rewardState: ledger });
      return { signature: row.signature, amountLamports: proof.amountLamports, scope: 'collection-settlement-finalized-funding' };
    });
  }
  for (const [key, row] of selected('v3BuybackOrders')) await audit('buyback', key, async () => {
    const launch = launchFor(row.mint || row.sourceMint), route = launch.pumpFeeRoute;
    const proof = await loadFinalizedV3Buyback({ connection, signature: row.signature, programId: program,
      sourceMint: row.mint || row.sourceMint, creator: launch.creatorWallet, initialAuthority: route.initialAuthority,
      authority: route.initialAuthority, baseTokenProgram: row.baseTokenProgram, priceSigner: row.priceSigner,
      buybackId: Buffer.from(row.buybackId, 'hex'), spendableQuoteIn: row.spendableQuoteIn,
      minBaseAmountOut: row.minBaseAmountOut, maxTotalDebit: row.maxTotalDebit,
      pumpBuyInstruction: instruction({ programId: row.pumpProgram, data: row.pumpData, keys: row.pumpKeys }),
      curveCreatorVaultRentLamports: row.curveCreatorVaultRentLamports, split: route.protocolSplit });
    assert(proof?.balanceDeltaVerified && proof.vaultDebitVerified && proof.burnInstructionVerified);
    assert.equal(proof.signature, row.signature); assert.equal(proof.burnedBaseUnits, row.burnedBaseUnits);
    return { signature: proof.signature, burnedBaseUnits: proof.burnedBaseUnits, spentLamports: proof.spentLamports };
  });
  // Same production proof binding as verify-devnet-financial-records.mjs; pending executions are reported separately.
  for (const [key, saved] of selected('v3AgencyExecutions')) await audit('agency-buyback', key, async () => {
    const { intent, evidence } = saved, launch = launchFor(intent.mint); assert.equal(intent.programId, program);
    const proof = await loadFinalizedV3Buyback({ connection, signature: saved.signature, programId: program,
      sourceMint: intent.mint, creator: intent.creator, initialAuthority: intent.initialAuthority, authority: intent.initialAuthority,
      priceSigner: evidence.priceSigner, buybackId: createHash('sha256').update(`funded.agency.own-coin.v1:${intent.mint}:${intent.agent}`).digest(),
      agencyPolicy: true, agencyExecution: { ...evidence.agencyExecution, observationHash: Buffer.from(evidence.agencyExecution.observationHash, 'hex') },
      split: launch.pumpFeeRoute.protocolSplit, baseTokenProgram: evidence.baseTokenProgram,
      spendableQuoteIn: evidence.spendableQuoteIn, minBaseAmountOut: evidence.minBaseAmountOut,
      maxTotalDebit: evidence.maxTotalDebit, pumpBuyInstruction: instruction(evidence.pump) });
    assert(proof?.balanceDeltaVerified && proof.vaultDebitVerified && proof.burnInstructionVerified);
    for (const field of ['signature', 'receipt', 'pool', 'spentLamports', 'burnedBaseUnits']) assert.equal(proof[field], saved.proof?.[field]);
    assert.equal(proof.category, 7); assert.equal(proof.agent, intent.agent);
    return { signature: proof.signature, burnedBaseUnits: proof.burnedBaseUnits, spentLamports: proof.spentLamports };
  });
  return { schemaVersion: 1, checkedAt: new Date().toISOString(), scope: 'read-only-stored-Devnet-financial-receipts',
    programId: program, programDataSha256: deployed.sha256, transactionsSigned: 0, transactionsSubmitted: 0,
    selections, pending, results, unverifiedCount: results.filter(row => row.status === 'unverified').length,
    manualRemaining: ['Fresh X OAuth identity/claim journey', 'Fresh admin wallet/email-authorized withdrawal'],
    isolatedAdminJournal: { status: 'not-run', reason: 'Separate local Docker test; this audit creates no containers.' } };
}

export async function main(args = process.argv.slice(2), env = process.env) {
  let output, protocolSample = 3;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--output') output = args[++i];
    else if (args[i] === '--protocol-sample') protocolSample = Number(args[++i]);
    else throw Error('Usage: --output PATH [--protocol-sample 1..100]');
  }
  assert(output && !output.startsWith('--'), 'An explicit --output path is required.');
  assert(Number.isSafeInteger(protocolSample) && protocolSample >= 1 && protocolSample <= 100);
  assert.equal(env.SOLANA_CLUSTER, 'devnet');
  const protectedPaths = [rewardLedgerPath(env), env.DATABASE_URL_FILE, env.SOLANA_RPC_URL_FILE].filter(Boolean).map(path => resolve(path));
  assert(!protectedPaths.includes(resolve(output)), 'Output cannot overwrite the reward ledger or connection files.');
  const configured = async name => env[`${name}_FILE`] ? (await readFile(env[`${name}_FILE`], 'utf8')).trim() : env[name];
  const connection = new Connection(await configured('SOLANA_RPC_URL'), { commitment: 'finalized', disableRetryOnRateLimit: true,
    fetch: (url, options) => guardRpcFinancialResponse(fetch, url, { ...options, signal: AbortSignal.timeout(15000) }) });
  const db = new pg.Client({ connectionString: await configured('DATABASE_URL') }); await db.connect();
  let rows;
  try {
    await db.query('BEGIN READ ONLY');
    rows = (await db.query('SELECT bucket,entity_key,payload FROM state_entities WHERE bucket=ANY($1::text[])', [[
      'launches', 'collections', 'v3Settlements', 'v3CommunityFunding', 'v3OperationsPayout', 'v3CreatorRewardFunding',
      'v3HolderRewardFunding', 'v3CreatorWalletPayout', 'v3ReferralPayouts', 'v3XClaims', 'v3BuybackOrders',
      'v3AgencyExecutions', 'adminAudit', 'adminWithdrawalIntents']])).rows;
    await db.query('COMMIT');
  } catch (error) { await db.query('ROLLBACK'); throw error; } finally { await db.end(); }
  const state = {}; for (const row of rows) (state[row.bucket] ||= {})[row.entity_key] = row.payload;
  const ledger = JSON.parse(await readFile(rewardLedgerPath(env), 'utf8'));
  const report = await auditRemainingReceipts({ connection, programId: env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,
    approvedHash: env.FUNDED_V3_PROGRAM_DATA_SHA256, state, ledger, protocolSample });
  await mkdir(dirname(resolve(output)), { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ output: resolve(output), verified: report.results.length - report.unverifiedCount,
    unverified: report.unverifiedCount, pending: report.pending.length }));
  if (report.unverifiedCount) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(reason(error)); process.exitCode = 1; });
}
