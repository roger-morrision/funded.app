import { readFile } from 'node:fs/promises';
import { Connection, Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import { DEVNET_GENESIS_HASH, loadConfig } from './config.mjs';
import { assertLiveAllowed } from './guard.mjs';
import { createBudget } from './budget.mjs';
import { createWalletManager } from './wallets.mjs';
import { createApi } from './api.mjs';
import { createChain } from './chain.mjs';
import { createResults } from './results.mjs';
import { FlowBlockedError, FlowScheduledError } from './flow.mjs';

const readKey = async file => Keypair.fromSecretKey(bs58.decode((await readFile(file, 'utf8')).trim()));

export async function createContext({ env = process.env, live = false, fetchImpl, connection, chain, readKeyImpl = readKey } = {}) {
  const config = loadConfig(env);
  // A 429 is refused before processing, so opting into client retries cannot duplicate a send.
  const conn = connection || new Connection(config.rpcUrl, { commitment: 'finalized', disableRetryOnRateLimit: env.FUNDED_E2E_RPC_RETRY_429 !== 'true' });
  const theChain = chain || createChain(conn);
  if (live) await assertLiveAllowed({ env, connection: conn });
  if (live && !config.funderKeyFile) throw new Error('Live mode needs FUNDED_E2E_FUNDER_KEY_FILE.');
  const token = live && config.apiTokenFile ? (await readFile(config.apiTokenFile, 'utf8')).trim() : null;
  const funder = live ? await readKeyImpl(config.funderKeyFile) : null;
  const budget = createBudget({ capLamports: config.capLamports });
  return {
    config, dryRun: !live, genesis: DEVNET_GENESIS_HASH, env, chain: theChain, budget, funder, state: {},
    api: createApi({ origin: config.appOrigin, fetchImpl, dryRun: !live, token }),
    results: createResults({ outDir: config.outDir, dryRun: !live }),
    wallets: createWalletManager({ chain: theChain, funder, budget,
      keyDir: live ? (env.FUNDED_E2E_WALLET_KEY_DIR || `.secrets/e2e-run/wallets/${new Date().toISOString().replace(/[:.]/g, '-')}`) : null }),
  };
}

export async function runFlows({ flows, ctx }) {
  const report = [];
  try {
    for (const flow of flows) {
      const base = { id: flow.id, status: flow.status, needs: flow.needs, budgetLamports: String(flow.budgetLamports) };
      if (ctx.dryRun) {
        const preconditions = await flow.preconditions(ctx);
        report.push({ ...base, mode: 'dry-run', steps: flow.steps, preconditions });
        await ctx.results.record(flow.id, report.at(-1));
        continue;
      }
      const entry = { ...base, mode: 'live' };
      if (!flow.hasRun) {
        const reason = await flow.run(ctx).catch(error => String(error.message || error));
        report.push({ ...entry, outcome: 'blocked', detail: reason });
        await ctx.results.record(flow.id, report.at(-1));
        continue;
      }
      const pre = await flow.preconditions(ctx);
      const failedPre = pre.filter(item => !item.ok);
      if (failedPre.length) {
        report.push({ ...entry, outcome: 'skipped', detail: `Preconditions failed: ${failedPre.map(i => i.name).join(', ')}` });
        await ctx.results.record(flow.id, report.at(-1));
        continue;
      }
      try {
        const result = await flow.run(ctx);
        entry.verification = await flow.verify(ctx, result);
        // Observation-only and partial flows cannot satisfy financial acceptance.
        entry.outcome = flow.status === 'complete' ? 'passed' : 'partial';
      } catch (error) {
        entry.outcome = error instanceof FlowBlockedError ? 'blocked' : error instanceof FlowScheduledError ? 'scheduled' : 'failed';
        entry.detail = String(error.message || error);
        if (error.dueAt) entry.dueAt = error.dueAt;
        if (error.info) entry.info = error.info;
      }
      report.push(entry);
      await ctx.results.record(flow.id, entry);
      if (entry.outcome === 'failed') {
        // Retain complete requested coverage without invoking later financial
        // callbacks after a failure. Missing rows must not look like acceptance.
        for(const remaining of flows.slice(report.length)) {
          const blocked={id:remaining.id,status:remaining.status,needs:remaining.needs,
            budgetLamports:String(remaining.budgetLamports),mode:'live',outcome:'blocked',
            detail:`Not executed after failed flow ${entry.id}.`};
          report.push(blocked);await ctx.results.record(remaining.id,blocked);
        }
        break;
      }
    }
  } finally {
    if (!ctx.dryRun) {
      report.push({ id: 'cleanup', refundFailures: await ctx.wallets.refundAll(), wallets: ctx.wallets.log(), budget: ctx.budget.summary() });
    }
  }
  return report;
}
