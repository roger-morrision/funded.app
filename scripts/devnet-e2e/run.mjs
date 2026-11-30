#!/usr/bin/env node
// Devnet end-to-end driver for the 14 acceptance flows. Dry-run by default: it only
// reads. Pass --live (and set FUNDED_E2E_LIVE=devnet-ephemeral) to send transactions.
import { pathToFileURL } from 'node:url';
import { createContext, runFlows } from './harness.mjs';
import { selectFlows } from './flows/index.mjs';

export function parseArgs(argv) {
  const args = { live: false, flows: 'all' };
  for (const arg of argv) {
    if (arg === '--live') args.live = true;
    else if (arg === '--dry-run') args.live = false;
    else if (arg.startsWith('--flow=')) args.flows = arg.slice(7);
    else throw new Error(`Unknown argument ${arg}.`);
  }
  return args;
}

export function acceptanceSummary(report, {live}) {
  if (!live) return {status:'dry-run', accepted:false, exitCode:0};
  const flows = report.filter(item => item.id !== 'cleanup');
  const cleanup = report.find(item => item.id === 'cleanup');
  const accepted = flows.length > 0 && flows.every(item => item.outcome === 'passed')
    && Boolean(cleanup) && cleanup.refundFailures.length === 0;
  return {status:accepted ? 'passed-selected-flows' : 'incomplete', accepted, exitCode:accepted ? 0 : 1};
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const flows = selectFlows(args.flows);
  const ctx = await createContext({ env, live: args.live });
  const report = await runFlows({ flows, ctx });
  const acceptance = acceptanceSummary(report, args);
  const output = { mode: args.live ? 'live' : 'dry-run', acceptance, flows: report, budget: ctx.budget.summary() };
  console.log(JSON.stringify(output, (_key, value) => typeof value === 'bigint' ? String(value) : value, 2));
  return acceptance.exitCode;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().then(code => { process.exitCode = code; setTimeout(() => process.exit(code), 500); },
    error => { console.error(JSON.stringify({ status: 'refused', error: String(error.message || error) })); process.exit(2); });
}
