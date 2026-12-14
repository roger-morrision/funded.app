import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {execFile,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {bitmapPayoutFixture} from './readiness/reward-bitmap-fixture.mjs';
import {createAutomaticRewardStore} from '../server/automatic-reward-store.mjs';
import {createRewardScheduler} from '../server/reward-scheduler.mjs';
const run=promisify(execFile),root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

test('isolated recovery audit validates signed original, preserves source and reconstructs only a new clone',async t=>{
 const base=await mkdtemp(join(tmpdir(),'reward-container-audit-'));t.after(()=>rm(base,{recursive:true,force:true}));
 const directory=join(base,'original');await mkdir(directory);
 const f=bitmapPayoutFixture();f.plan.kind='holder';
 const store=createAutomaticRewardStore(join(directory,'ledger.json'));
 await store.transaction(state=>{state.schedules[f.plan.id]=f.plan;});
 const scheduler=createRewardScheduler({store,chain:f.chain(),indexer:{},cluster:'devnet',captureSnapshots:false});
 await scheduler.execute(200010);const state=await store.read(),row=state.schedules[f.plan.id];
 const attempt=Object.values(row.bitmapPayoutAttempts)[0];
 const spec={cluster:'devnet',executionMode:'default-bitmap-batch',directory,plan:f.plan,
  cycle:String(f.cycle),mint:String(f.mint),authority:String(f.operator),asset:'SOL'};
 const planBytes=Buffer.from(JSON.stringify(spec)),plan=join(directory,'plan.json');await writeFile(plan,planBytes);
 const report={status:'verified',planDigest:sha(planBytes),setup:[1,2,3,4],crash:{
  signature:attempt.signature,messageHash:attempt.messageHash,wireSha256:sha(Buffer.from(attempt.transactionBase64,'base64'))}};
 await writeFile(join(directory,'report.json'),JSON.stringify(report));
 const original=await readFile(join(directory,'ledger.json'));
 const args=['scripts/devnet-e2e/reward-container-recovery.mjs','--audit','--plan',plan,'--digest',sha(planBytes),
  '--expected-signature',attempt.signature],clone=join(base,'isolated-clone');
 await assert.rejects(run(process.execPath,[...args,'--clone-directory',join(directory,'nested-clone')],{cwd:root}));
 const result=JSON.parse((await run(process.execPath,[...args,'--clone-directory',clone],{cwd:root})).stdout);
 assert.equal(result.paidCount,2);assert.equal(result.identity.signature,attempt.signature);
 const stdinChild=spawn(process.execPath,['--input-type=module','-',...args.slice(1)],{cwd:root,stdio:['pipe','pipe','pipe']});
 let stdinOut='',stdinError='';stdinChild.stdout.on('data',chunk=>{stdinOut+=chunk;});stdinChild.stderr.on('data',chunk=>{stdinError+=chunk;});
 const stdinExit=new Promise((done,reject)=>{stdinChild.once('error',reject);stdinChild.once('exit',done);});
 stdinChild.stdin.end(await readFile(join(root,args[0])));assert.equal(await stdinExit,0,stdinError);
 assert.equal(JSON.parse(stdinOut).identity.signature,attempt.signature);
 assert.deepEqual(await readFile(join(directory,'ledger.json')),original);
 assert.deepEqual(await readFile(join(clone,'source-ledger.json')),original);
 const restored=JSON.parse(await readFile(join(clone,'ledger.json'))).schedules[f.plan.id];
 assert.equal(restored.status,'distributing');assert.deepEqual(restored.payments,{});
 assert.equal(Object.values(restored.bitmapPayoutAttempts)[0].transactionBase64,attempt.transactionBase64);
 assert.equal(Object.values(restored.bitmapPayoutAttempts)[0].state,'prepared');
 assert(Object.values(restored.payoutAttempts).every(row=>row.state==='prepared'&&!row.proof));
 await assert.rejects(run(process.execPath,[...args,'--clone-directory',clone],{cwd:root}),/EEXIST/);
 const bad=structuredClone(state);Object.values(bad.schedules[f.plan.id].bitmapPayoutAttempts)[0].transactionBase64=Buffer.alloc(8).toString('base64');
 await writeFile(join(directory,'ledger.json'),JSON.stringify(bad));
 await assert.rejects(run(process.execPath,args,{cwd:root}));
 await writeFile(join(directory,'ledger.json'),original);await writeFile(join(directory,'ledger.json.lock'),'retained owner');
 await assert.rejects(run(process.execPath,args,{cwd:root}),/lock requires investigation/);
});

test('scale harness rejects above the unchanged admission cap before creating output',async()=>{
 await assert.rejects(run(process.execPath,['scripts/devnet-e2e/reward-bitmap-scale.mjs','--asset','SOL','--count','1001',
  '--directory','this-directory-must-not-be-created'],{cwd:root}));
});
