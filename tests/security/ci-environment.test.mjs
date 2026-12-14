import test from'node:test';import assert from'node:assert/strict';import{readFile}from'node:fs/promises';import{createRequire}from'node:module';import{fileURLToPath,pathToFileURL}from'node:url';import{dirname,join}from'node:path';import{spawn,execFile}from'node:child_process';
const root=fileURLToPath(new URL('../../',import.meta.url)),require=createRequire(import.meta.url),{yaml}=require(join(dirname(require.resolve('playwright-core/package.json')),'lib/utilsBundle.js'));
const workflow=async name=>yaml.parse(await readFile(join(root,'.github/workflows',name),'utf8'));

test('default security inventory registers the CI environment regressions',async()=>{
 const inventory=JSON.parse(await readFile(join(root,'config/security-tests.json'),'utf8'));
 const entry=inventory.files.find(row=>row.path==='tests/security/ci-environment.test.mjs');
 assert.ok(entry,'The default security command must run CI environment regressions');
 for(const name of ['security workflow jobs install the locked test browser before browser-dependent cases',
  'production candidate CI uses a unique uncached path without clearing existing artifacts or weakening the build guard',
  'a browser launch failure closes actual Vite fixtures and reports all failures without hanging the security runner',
  'default security inventory registers the CI environment regressions'])assert.ok(entry.requiredTests.includes(name),name);
});
test('security workflow jobs install the locked test browser before browser-dependent cases',async()=>{for(const[name,job]of[['ci.yml','application'],['contracts.yml','bytecode']]){const steps=(await workflow(name)).jobs[job].steps,security=steps.findIndex(s=>s.run==='npm run test:security'),install=steps.findIndex(s=>s.run==='npx playwright install --with-deps chromium'),dependencies=steps.findIndex(s=>s.run==='npm ci');assert(dependencies>=0&&security>=0&&install>dependencies&&install<security,name);}});
test('production candidate CI uses a unique uncached path without clearing existing artifacts or weakening the build guard',async()=>{const value=await workflow('contracts.yml'),job=value.jobs.bytecode;assert.equal(job.env.FUNDED_PRODUCTION_CANDIDATE,'\/tmp/funded-production-review-\${{ github.run_id }}-\${{ github.run_attempt }}');const build=job.steps.find(s=>s.name==='Build selected production review candidate');assert(build.run.includes('candidate="$FUNDED_PRODUCTION_CANDIDATE"'));assert(build.run.includes('bash scripts/build-mainnet-contract.sh "$candidate"'));assert(!/\brm\s/.test(build.run));const source=await readFile(join(root,'.github/workflows/contracts.yml'),'utf8');assert(!source.includes('target/deploy/production-review'));for(const step of job.steps.filter(s=>s.uses?.startsWith('actions/upload-artifact')&&s.with.path.includes('funded_fee_router.so')))assert(step.with.path.includes('\${{ env.FUNDED_PRODUCTION_CANDIDATE }}'));});
test('a browser launch failure closes actual Vite fixtures and reports all failures without hanging the security runner',{timeout:30000},async t=>{
 const inventory=JSON.parse(await readFile(join(root,'config/security-tests.json'),'utf8'));
 const cases=inventory.files.find(row=>row.path==='tests/claim-progress.browser.test.mjs')?.requiredTests;
 assert.ok(Array.isArray(cases)&&cases.length>0,'Browser fixture cases must be explicitly registered');
 const env={...process.env};delete env.NODE_TEST_CONTEXT;
 const child=spawn(process.execPath,['--import',pathToFileURL(join(root,'tests/helpers/claim-browser-launch-failure.mjs')).href,'--test','--test-timeout=15000','--test-reporter=tap',join(root,'tests/claim-progress.browser.test.mjs')],{cwd:root,env,detached:true,windowsHide:true,stdio:['ignore','pipe','pipe']});
 let output='',finished=false,timedOut=false;
 const stop=()=>{if(finished||!child.pid)return;if(process.platform==='win32')execFile('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true},()=>{});else try{process.kill(-child.pid,'SIGKILL');}catch{}};
 t.after(stop);const timer=setTimeout(()=>{timedOut=true;stop();},25000);timer.unref();
 try{
  const result=await new Promise((resolve,reject)=>{child.on('error',reject);for(const stream of[child.stdout,child.stderr])stream.on('data',chunk=>{output+=chunk;if(output.length>262144){stop();reject(Error('Fixture output exceeded bound'));}});child.on('close',(code,signal)=>{finished=true;resolve({code,signal});});});
  assert.equal(timedOut,false,'Browser launch failure leaked a live test server');assert.equal(result.code,1);assert.match(output,/SYNTHETIC_MISSING_CI_BROWSER/);
  for(const name of cases)assert.ok(output.includes('# Subtest: '+name),name);
  assert.match(output,new RegExp('# tests '+cases.length+'\\b'));assert.match(output,new RegExp('# fail '+cases.length+'\\b'));assert.match(output,/# cancelled 0\b/);
 }finally{clearTimeout(timer);stop();}
});
