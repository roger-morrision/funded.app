// Read-only quote of the selected candidate. Output must be a new file.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Connection} from '@solana/web3.js';
import {quoteSelectedMainnetBudget,writeBudgetQuote} from './mainnet-contract-budget.mjs';

export async function quoteMainnetContractBudget(args) {
  const flags=new Set(['--elf','--output','--ceiling-lamports','--budgets']);
  const options={};
  for(let i=0;i<args.length;i++) {
    const key=args[i];
    assert(flags.has(key)&&!Object.hasOwn(options,key)&&args[i+1]&&!args[i+1].startsWith('--'),
      'Use --elf EXACT_CANDIDATE.so --output NEW.json --ceiling-lamports AMOUNT [--budgets PUBLIC_BUDGETS.json].');
    options[key]=args[++i];
  }
  assert(options['--elf']&&options['--output']&&options['--ceiling-lamports'],
    'Exact ELF, new output and explicit funding ceiling are required.');
  const json=async path=>JSON.parse(await readFile(path,'utf8'));
  const candidate=await json('config/mainnet-review-candidate.json');
  const plan=await json('config/mainnet-deployment-plan.json');
  const binary=await readFile(resolve(options['--elf']));
  const budgets=options['--budgets']?await json(options['--budgets']):{};
  const connection=new Connection('https://api.mainnet-beta.solana.com',{commitment:'finalized',disableRetryOnRateLimit:true,
    fetch:(url,init)=>fetch(url,{...init,signal:AbortSignal.timeout(15000)})});
  const report=await quoteSelectedMainnetBudget({candidate,plan,binary,connection,budgets,
    maximumFundingLamports:options['--ceiling-lamports']});
  await writeBudgetQuote(resolve(options['--output']),report);
  return report;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  quoteMainnetContractBudget(process.argv.slice(2)).then(report=>{
    console.log(JSON.stringify(report,null,2));
    if(report.status!=='estimated-within-ceiling')process.exitCode=1;
  }).catch(()=>{
    console.error('Quote refused: verify exact candidate ELF, public budgets, fresh output path and read-only RPC. No transactions were signed or sent.');
    process.exitCode=1;
  });
}
