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

export async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const flows = selectFlows(args.flows);
  const ctx = await createContext({ env, live: args.live });
  const report = await runFlows({ flows, ctx });
  const output = { mode: args.live ? 'live' : 'dry-run', flows: report, budget: ctx.budget.summary() };
  console.log(JSON.stringify(output, (_key, value) => typeof value === 'bigint' ? String(value) : value, 2));
  return report.some(item => item.outcome === 'failed') ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().then(code => { process.exitCode = code; setTimeout(() => process.exit(code), 500); },
    error => { console.error(JSON.stringify({ status: 'refused', error: String(error.message || error) })); process.exit(2); });
}
