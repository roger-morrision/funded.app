import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../',import.meta.url));
const require=createRequire(import.meta.url);
const {yaml}=require(join(dirname(require.resolve('playwright-core/package.json')),'lib/utilsBundle.js'));

test('contract CI builds and tests the router only with an explicit supported V3 network profile',async()=>{
 const workflow=yaml.parse(await readFile(join(root,'.github/workflows/contracts.yml'),'utf8'));
 let builds=0,checks=0;
 for(const step of workflow.jobs.bytecode.steps){
  for(const line of String(step.run||'').split('\n')){
   const routerBuild=line.includes('cargo-build-sbf')&&line.includes('programs/funded-fee-router/Cargo.toml');
   const routerCheck=/cargo test\b/.test(line)&&/-p funded-fee-router\b/.test(line);
   if(!routerBuild&&!routerCheck)continue;
   assert.match(line,/--features (?:devnet-v3-program|mainnet-v3-program)(?:[,\s]|$)/,step.name+': '+line);
   if(routerBuild)builds++;else checks++;
  }
 }
 assert(builds>=3,'Devnet, configurable Devnet and independent Mainnet build checks remain required');
 assert(checks>=8,'Current profile setup, custody and native regressions remain required');
});

test('fresh configurable V3 VM checks retain explicit unreviewed candidate provenance',async()=>{
 const workflow=yaml.parse(await readFile(join(root,'.github/workflows/contracts.yml'),'utf8'));
 const steps=workflow.jobs.bytecode.steps;
 const executions=steps.flatMap((step,index)=>String(step.run||'').split('\n')
  .filter(line=>!line.includes('--no-run')&&(line.includes('--features devnet-v3-program,configurable-rich-assets --test rich_assets')
   ||line.includes('bash scripts/check-contract-regression-cases.sh devnet'))).map(line=>({index,line})));
 assert(executions.length>=2,'Both strict named regressions and the current paired native suite remain required');
 const provenance=steps.findIndex(step=>String(step.run||'').includes('write-v3-qa-candidate.mjs'));
 for(const {index,line} of executions){
  assert(line.includes('FUNDED_PAIRED_CANDIDATE_MANIFEST="$RUNNER_TEMP/v3-qa-devnet-manifest.json"'),
   'Each actual Devnet VM execution carries the fresh unreviewed candidate provenance: '+line);
  assert(provenance>=0&&provenance<index,'Unreviewed candidate provenance precedes VM execution');
 }
 assert(String(steps[provenance].run).includes('git archive --format=tar HEAD contracts/funded-fee-router'),'Provenance retains the source used by CI');
});
