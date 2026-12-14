import {createWorkerLifecycle} from './worker-lifecycle.mjs';
import { Connection, PublicKey, SystemProgram } from '@solana/web3.js';
import { NATIVE_MINT } from '@solana/spl-token';
import { PUMP_SDK, bondingCurvePda } from '@pump-fun/pump-sdk';
import { collectAndSettleTokenFees, convertTokenBudgetToSol, fundTokenHolderRewards, pendingTokenFees,
  payTokenProtocolBudget, approveTokenProtocolBudget, disburseTokenProtocolBudget,
  readDirectedTokenBudget } from './v3-token-keeper.mjs';
import { createOperationsPayoutPolicy } from './operations-payout-policy.mjs';
import { createRewardScheduler } from './reward-scheduler.mjs';
import { ensureMintAutomationV3 } from './mint-automation-v3.mjs';
import { pairedAutomationRecipients } from './paired-token-claims.mjs';
import { deriveAgencyPolicyV3 } from '../mint-router-v3-token.js';
import { QA_HOLDER_POLICY, qaHolderMinimums, qaShortHolderMintSelected } from './devnet-qa-minimums.mjs';
import { bonusQuoteAsset } from './daily-bonus-usd-score.mjs';
import { scanPairedBonusSettlements } from './daily-bonus-paired-scan.mjs';
import { processPairedBonusConversion } from './daily-bonus-paired-worker.mjs';
import { fundPairedBonusSources } from './daily-bonus-paired-funding.mjs';
import {requireGenerationBoundaryAdmission} from './devnet-generation-financial-boundary.mjs';
import {requireGenerationDailySource,generationDailyProducerContext} from './devnet-generation-daily-boundary.mjs';

// Devnet automation for coins paired with a token (USDC, xStocks, ...): collect
// Pump's paired-token creator fees into the coin's router, settle them across
// the category vaults, then release the creator-directed budget: the holders'
// part into the reward vault (paid by the holder scheduler in that token) and
// the creator wallet's part to the creator. Every amount is read back from the
// router's on-chain ledger, so a repeated tick never pays twice.
export function startV3PairedTokenWorker({ solanaCluster, solanaRpcUrl, store, automaticRewardStore, v3AuthorityKeypair,
  env = process.env, scheduleTimeout = setTimeout, scheduleInterval = setInterval,
  cancelTimeout = clearTimeout, cancelInterval = clearInterval,
  createConnection = url => new Connection(url, 'confirmed'), logger = console,generation }) {
  const admission=requireGenerationBoundaryAdmission(generation);
  if (solanaCluster !== 'devnet' || env.FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED !== 'true' || !store || !automaticRewardStore
    || !env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || !/^[a-f0-9]{64}$/i.test(String(env.FUNDED_V3_PROGRAM_DATA_SHA256 || ''))) return null;
  let keeper;
  if(!admission){try { keeper = v3AuthorityKeypair(); } catch { return null; }if (!keeper?.publicKey) return null;}
  const connection = createConnection(solanaRpcUrl);
  const finalizedConnection = new Connection(solanaRpcUrl, 'finalized');
  const programId = env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID;
  const scheduler = createRewardScheduler({ store: automaticRewardStore,applicationStore:store,generation, chain: {}, indexer: { capture: async () => { throw new Error('unused'); } } });
  const sourceScope=(launch,operation,intent={})=>({generation,store,rewardStore:automaticRewardStore,mint:launch.mint,operation,intentId:`paired-worker:${launch.mint}:${operation}`,intent:{launch,programId,...intent}});
  // On Mainnet, category 1 (operations) may only pay out a request an admin
  // approved via email OTP (see server/operations-payout-policy.mjs); the
  // top-level Devnet-only guard above means this never triggers today, but it
  // stays wired in for whenever this worker gains Mainnet support.
  const operationsPayouts = createOperationsPayoutPolicy({ store, env });
  const minimumCollect = BigInt(env.FUNDED_V3_PAIRED_MIN_COLLECT_UNITS || '1000');
  const minimumRelease = BigInt(env.FUNDED_V3_PAIRED_MIN_RELEASE_UNITS || '1000');
  const minimumProtocol = BigInt(env.FUNDED_V3_PAIRED_MIN_PROTOCOL_UNITS || '1');
  const minimumConvert = BigInt(env.FUNDED_V3_PAIRED_MIN_CONVERT_UNITS || '1000');
  const quotes = new Map();
  const quoteOf = async mint => {
    if (quotes.has(mint)) return quotes.get(mint);
    const account = await connection.getAccountInfo(bondingCurvePda(new PublicKey(mint)), 'confirmed');
    const curve = account ? PUMP_SDK.decodeBondingCurveNullable(account) : null;
    const quote = curve?.quoteMint && !curve.quoteMint.equals(NATIVE_MINT) && !curve.quoteMint.equals(SystemProgram.programId) ? curve.quoteMint.toBase58() : null;
    if (account) quotes.set(mint, quote);
    return quote;
  };

  async function ensureHolderProgram(launch, quoteMint) {
    await requireGenerationDailySource(sourceScope(launch,'fund',{quoteMint}));
    const state = await automaticRewardStore.read();
    const existing = state.programs?.[launch.mint];
    const qaMinimums = qaHolderMinimums(launch.mint, solanaCluster, env);
    const periodSeconds = qaShortHolderMintSelected(launch.mint, solanaCluster, env) ? 300 : 3600;
    const eligibilityPolicy = qaMinimums ? QA_HOLDER_POLICY : 'usd-20-hourly-v1';
    // Re-register when the Devnet QA period or minimums were switched on or off.
    if (existing?.asset === quoteMint && existing.periodSeconds === periodSeconds && existing.eligibilityPolicy === eligibilityPolicy
      && JSON.stringify(existing.qaMinimums || null) === JSON.stringify(qaMinimums)) return false;
    const [vault] = PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'), keeper.publicKey.toBuffer(), new PublicKey(launch.mint).toBuffer()], new PublicKey(programId));
    const now = Math.floor(Date.now() / 1000);
    await scheduler.register({ mint: launch.mint, asset: quoteMint, quoteMint, activatedAt: Number(launch.createdTimestamp || launch.blockTime || now),
      excludedWallets: [vault.toBase58()], eligibilityPolicy: qaMinimums ? QA_HOLDER_POLICY : 'usd-20-hourly-v1', qaMinimums,
      periodSeconds, sampleIntervalSeconds: periodSeconds === 300 ? 60 : 300, payoutDelaySeconds: 0,
      firstPeriodStart: Math.ceil(now / periodSeconds) * periodSeconds });
    return true;
  }

  // Automatic payouts need the coin's immutable automation record. Its protocol
  // recipients match the SOL payout path: the operations wallet and the coin's
  // referral upline (frozen at its first settlement, else the current one).
  const automationReady = new Map();
  async function ensureAutomation(launch, state) {
    const scope=sourceScope(launch,'reward-setup');await requireGenerationDailySource(scope);
    if (automationReady.has(launch.mint)) return automationReady.get(launch.mint);
    const recipients = pairedAutomationRecipients(launch, state, env);
    const guarded=generationDailyProducerContext({...scope,connection:finalizedConnection,authority:keeper});
    await ensureMintAutomationV3({ connection: guarded.connection, authority: guarded.authority, programId, mint: launch.mint, creator: launch.creatorWallet,
      policy: deriveAgencyPolicyV3(programId, launch.mint), recipients });
    automationReady.set(launch.mint, recipients);
    return recipients;
  }

  async function processLaunch(launch, state) {
    await requireGenerationDailySource(sourceScope(launch,'collect'));
    keeper ||=v3AuthorityKeypair();if(!keeper?.publicKey)throw Error('Paired worker authority unavailable.');
    const quoteMint = await quoteOf(launch.mint);
    if (!quoteMint) return null;
    const row = { mint: launch.mint, quoteMint };
    const pending = await pendingTokenFees({ connection, programId, mint: launch.mint, quoteMint });
    row.pending = String(pending.total); row.unallocated = String(pending.unallocated);
    if (pending.total >= minimumCollect || pending.unallocated > 0n) {
      const scope=sourceScope(launch,'collect',{quoteMint});await requireGenerationDailySource(scope);
      const guarded=generationDailyProducerContext({...scope,connection,authority:keeper});
      const result = await collectAndSettleTokenFees({ connection:guarded.connection, programId, keeper:guarded.authority, mint: launch.mint, quoteMint,
        collect:pending.total >= minimumCollect });
      if (BigInt(result.collected) > 0n) { row.collected = result.collected; row.collectSignature = result.collectSignature; }
      if (BigInt(result.settled) > 0n) { row.settled = result.settled; row.settleSignature = result.settleSignature; }
      if (BigInt(result.deferred) > 0n) row.deferred = result.deferred;
    }
    const budget = await readDirectedTokenBudget({ connection, programId, mint: launch.mint, quoteMint });
    if (!budget) return row;
    const creator = launch.creatorWallet || launch.feePayer;
    const holderDue = env.FUNDED_V3_HOLDER_WORKER_ENABLED === 'true' && budget.units[1] > 0n && budget.owed[1] >= minimumRelease;
    if (holderDue) await ensureAutomation(launch, state);
    if (env.FUNDED_V3_HOLDER_WORKER_ENABLED === 'true' && budget.units[1] > 0n) {
      row.holderProgramRegistered = await ensureHolderProgram(launch, quoteMint);
      const amount = budget.owed[1] < budget.available ? budget.owed[1] : budget.available;
      if (amount >= minimumRelease) {
        const scope=sourceScope(launch,'fund',{quoteMint,amount:String(amount)});await requireGenerationDailySource(scope);
        const guarded=generationDailyProducerContext({...scope,connection,authority:keeper});
        const funded = await fundTokenHolderRewards({ connection:guarded.connection, programId, keeper:guarded.authority, creator, mint: launch.mint, quoteMint, amount, scheduler });
        row.holderFunded = funded.amount; row.holderSignature = funded.signature;
        budget.available -= amount;
      }
    }
    // The creator wallet's share, the X share and the referral shares (categories 2-4) are
    // never pushed: they stay in the coin's vaults and keep adding up until each owner claims
    // them (server/routes/paired-token-claims.mjs). Only operations is paid automatically.
    // The program checks each recipient against the coin's immutable
    // automation record and consumes a matching approval in the same payment.
    if (env.FUNDED_V3_PAIRED_PROTOCOL_PAYOUT_ENABLED === 'true' && creator) {
      const recipients = await ensureAutomation(launch, state);
      for (const category of [1]) {
        const recipient = recipients[category - 1];
        const amount = budget.ledger.paid[category] - budget.ledger.withdrawn[category];
        if (!recipient || new PublicKey(recipient).equals(PublicKey.default) || amount < minimumProtocol) continue;
        if (category === 1 && solanaCluster === 'mainnet-beta') {
          // Approval and disbursement are separate transactions here: the
          // program's guardian review delay for the automation-bypass path
          // makes submitting them together impossible. This tick only
          // submits the approval; pendingProtocolDisbursements() below
          // retries the disbursement on later ticks once the delay has passed.
          const approved = await operationsPayouts.claim({ mint: launch.mint, quoteMint, category, recipient, amount: amount.toString() });
          if (!approved) continue;
          const onChainApproval = await approveTokenProtocolBudget({ connection: finalizedConnection, programId, keeper, creator,
            mint: launch.mint, quoteMint, category, recipient, amount });
          await operationsPayouts.recordOnChainApproval({ requestId: approved.id,
            withdrawalId: onChainApproval.withdrawalId, signature: onChainApproval.signature, creator });
          (row.protocolApproved ||= []).push(onChainApproval);
          continue;
        }
        const scope=sourceScope(launch,'payout',{quoteMint,category,recipient,amount:String(amount)});await requireGenerationDailySource(scope);
        const guarded=generationDailyProducerContext({...scope,connection:finalizedConnection,authority:keeper});
        const paid = await payTokenProtocolBudget({ connection: guarded.connection, programId, keeper:guarded.authority, creator,
          mint: launch.mint, quoteMint, category, recipient, amount });
        (row.protocolPaid ||= []).push(paid);
      }
    }
    // Buyback (6) and AI-agency (7) budgets are spent in SOL: convert them
    // through the router's pinned WSOL/<paired token> pool.
    if (env.FUNDED_V3_TOKEN_CONVERSION_ENABLED === 'true') {
      for (const category of [6, 7]) {
        const amount = budget.ledger.paid[category] - budget.ledger.withdrawn[category];
        if (amount < minimumConvert) continue;
        const scope=sourceScope(launch,'settle',{quoteMint,category,amount:String(amount)});await requireGenerationDailySource(scope);
        const guarded=generationDailyProducerContext({...scope,connection,authority:keeper});
        const converted = await convertTokenBudgetToSol({ connection:guarded.connection, programId, keeper:guarded.authority, mint: launch.mint, quoteMint, category, amount,
          cluster: solanaCluster, lookupTable: env.FUNDED_V3_TOKEN_CONVERSION_LOOKUP_TABLE || null });
        (row.converted ||= []).push({ category, spent: converted.spent, lamports: converted.receivedLamports,
          quotedLamports: converted.expectedLamports, balanceDeltaVerified: converted.balanceDeltaVerified, signature: converted.signature });
      }
    }
    if (env.FUNDED_DAILY_BONUS_PAIRED_ENABLED === 'true') {
      bonusQuoteAsset(quoteMint,solanaCluster);
      const scan=await scanPairedBonusSettlements({connection:finalizedConnection,store,cluster:solanaCluster,
        programId,mint:launch.mint,quoteMint,createdTimestamp:Number(launch.createdTimestamp||launch.blockTime),generation});
      row.bonusSourceScan=scan;
      if (scan.complete && env.FUNDED_V3_TOKEN_CONVERSION_ENABLED === 'true')
        row.bonusConversion=await processPairedBonusConversion({connection:finalizedConnection,store,programId,
          keeper,mint:launch.mint,quoteMint,cluster:solanaCluster,
          lookupTable:env.FUNDED_V3_TOKEN_CONVERSION_LOOKUP_TABLE||null,
          minQuoteRaw:BigInt(env.FUNDED_V3_PAIRED_BONUS_MIN_CONVERT_UNITS||'1'),generation});
      if (scan.complete) {
        await ensureAutomation(launch,state);
        row.bonusFunding=await fundPairedBonusSources({connection:finalizedConnection,store,programId,
          keeper,launch,expectedProgramDataSha256:env.FUNDED_V3_PROGRAM_DATA_SHA256,cluster:solanaCluster,generation});
      }
    }
    return row;
  }

  // Retries the disbursement half of every on-chain-approved category-1
  // request. Each attempt fails harmlessly (left pending for the next tick)
  // until the program's guardian review delay has elapsed since its approval.
  async function retryPendingOperationsDisbursements() {
    const disbursed = [];
    for (const pending of await operationsPayouts.pendingDisbursement()) {
      try {
        const scope=sourceScope({mint:pending.mint},'payout',{pending});await requireGenerationDailySource(scope);
        const guarded=generationDailyProducerContext({...scope,connection:finalizedConnection,authority:keeper});
        const paid = await disburseTokenProtocolBudget({ connection: guarded.connection, programId, keeper:guarded.authority,
          creator: pending.creator, mint: pending.mint, quoteMint: pending.quoteMint, category: pending.category,
          recipient: pending.recipient, amount: pending.amountLamports, withdrawalId: pending.withdrawalId });
        await operationsPayouts.recordOnChainDisbursement({ requestId: pending.id, signature: paid.signature });
        disbursed.push(paid);
      } catch (error) {
        logger.log(JSON.stringify({ event: 'v3_operations_disbursement_pending', requestId: pending.id,
          mint: pending.mint, reason: String(error.message || error).slice(0, 200) }));
      }
    }
    return disbursed;
  }
  const worker = createWorkerLifecycle({name:'paired-token-fees',scheduleTimeout,scheduleInterval,cancelTimeout,cancelInterval});
  let running = false;
  async function tick() {
    if (running) return { status: 'busy' };
    running = true;
    const rows = [], failures = [];
    try {
      const state = await store.read();
      const launches = Object.values(state.launches || {}).filter(launch => !launch.archivedAt && launch.onchainVerified
        && launch.cluster === 'devnet' && launch.pumpFeeRoute?.scope === 'per-mint-v3' && launch.pumpFeeRoute?.programId === programId);
      for (const launch of launches) {
        try { const row = await processLaunch(launch, state); if (row) rows.push(row); }
        catch (error) { failures.push({ mint: launch.mint, reason: String(error.message || error).slice(0, 200) }); }
      }
      const disbursed = solanaCluster === 'mainnet-beta' ? await retryPendingOperationsDisbursements() : [];
      logger.log(JSON.stringify({ event: 'v3_paired_token_tick', coins: rows.length, disbursed: disbursed.length,
        moved: rows.filter(row => row.collected || row.holderFunded || row.creatorPaid || row.protocolPaid || row.converted), failures }));
      return { status: failures.length ? 'degraded' : 'ready', rows, failures, disbursed };
    } finally { running = false; }
  }
  const intervalMs = Math.max(60_000, Number(env.FUNDED_V3_PAIRED_TOKEN_TICK_MS || 300_000));
  async function scheduledTick() {
    try { await tick(); }
    catch (error) { logger.error('Paired-token tick failed:', error); throw error; }
  }
  worker.timeout(scheduledTick, 20_000).unref?.();
  worker.interval(scheduledTick, intervalMs).unref?.();
  return {tick:() => worker.run(tick),stop:worker.stop,drain:worker.drain};
}
