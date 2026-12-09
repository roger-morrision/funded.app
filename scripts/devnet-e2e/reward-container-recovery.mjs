// Recovery acceptance for retained real Devnet attempts. Audit is read-only.
// Clone preparation must be separately authorized and only writes a NEW QA dir.
// Reconcile has no authority loader and cannot sign, broadcast or fetch a nonce.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,realpath,mkdir,open,stat} from 'node:fs/promises';
import {resolve,dirname,join,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {parseArgs} from 'node:util';
const {values}=parseArgs({options:{audit:{type:'boolean'},reconcile:{type:'boolean'},plan:{type:'string'},
 digest:{type:'string'},'expected-signature':{type:'string'},'clone-directory':{type:'string'},
 'hold-at':{type:'string'},'require-cgroup':{type:'boolean'},'app-root':{type:'string'}}});
assert.equal([values.audit,values.reconcile].filter(Boolean).length,1,'Choose --audit or --reconcile.');
assert(values.plan&&/^[a-f0-9]{64}$/.test(values.digest||'')&&values['expected-signature']);
assert(!values['clone-directory']||values.audit,'Clone preparation is a separate audit action.');
assert(!values['hold-at']||(values.reconcile&&['before-recovery','proof-commit'].includes(values['hold-at'])));
const root=resolve(values['app-root']||process.cwd()),require=createRequire(join(root,'package.json'));
const {Transaction,PublicKey}=require('@solana/web3.js'),bs58=require('bs58').default||require('bs58');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const planBytes=await readFile(values.plan);assert.equal(sha(planBytes),values.digest);
const spec=JSON.parse(planBytes),directory=await realpath(dirname(resolve(values.plan)));
assert.equal(spec.cluster,'devnet');assert.equal(spec.executionMode,'default-bitmap-batch');
assert.equal(spec.directory,directory,'Mount the isolated clone at the original internal plan directory.');
const ledgerBytes=await readFile(join(directory,'ledger.json')),reportBytes=await readFile(join(directory,'report.json'));
const state=JSON.parse(ledgerBytes),report=JSON.parse(reportBytes),row=state.schedules[spec.plan.id];
assert.deepEqual(Object.keys(state.schedules),[spec.plan.id]);assert.equal(Object.keys(state.programs||{}).length,0);
assert.deepEqual(row.manifest,spec.plan.manifest);assert.equal(row.cycle,spec.cycle);assert.equal(row.mint,spec.mint);
assert.equal(row.kind,'holder');assert.equal(report.planDigest,values.digest);assert.equal(report.status,'verified');
const attempts=Object.values(row.bitmapPayoutAttempts||{});assert.equal(attempts.length,1);
const attempt=attempts[0],wire=Buffer.from(attempt.transactionBase64,'base64'),tx=Transaction.from(wire);
assert.equal(attempt.signature,values['expected-signature']);assert(tx.verifySignatures());
assert.equal(bs58.encode(tx.signature),attempt.signature);assert.equal(sha(tx.serializeMessage()),attempt.messageHash);
assert.equal(String(tx.feePayer),spec.authority);assert.equal(tx.signatures.length,1);
assert.deepEqual(attempt.leaves,row.manifest.leaves);assert.equal(attempt.leaves.length,2);
assert.equal(report.crash.signature,attempt.signature);assert.equal(report.crash.messageHash,attempt.messageHash);
assert.equal(report.crash.wireSha256,sha(wire));assert.equal(report.setup.length,4);
for(const leaf of attempt.leaves){const member=row.payoutAttempts[leaf.recipient];
 assert.equal(member.signature,attempt.signature);assert.equal(member.messageHash,attempt.messageHash);}
try{await stat(join(directory,'ledger.json.lock'));assert.fail('An existing ledger lock requires investigation.');}catch(error){if(error.code!=='ENOENT')throw error;}
const identity={signature:attempt.signature,messageHash:attempt.messageHash,wireSha256:sha(wire)};
const audit={scope:'retained-real-devnet-original-read-only-audit',asset:spec.asset,plan:resolve(values.plan),
 planDigest:values.digest,ledgerSha256:sha(ledgerBytes),reportSha256:sha(reportBytes),
 programId:spec.programId,programDataSha256:spec.programDataSha256,runId:spec.runId,
 scheduleStatus:row.status,attemptState:attempt.state,identity,leaves:attempt.leaves.length,
 paidCount:Object.values(row.payments||{}).filter(payment=>payment.status==='paid').length,
 remoteSigningCalls:0,broadcastCalls:0};
const writeExclusive=async(path,value)=>{const file=await open(path,'wx');
 try{await file.writeFile(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value,null,2)+'\n');await file.sync();}finally{await file.close();}};
if(values.audit){
 if(values['clone-directory']){
  assert.equal(attempt.state,'verified');assert.equal(audit.paidCount,2,'Only the completed audited original may be restored.');
  const clone=resolve(values['clone-directory']);assert(!clone.startsWith(directory+sep)&&clone!==directory);
  await mkdir(clone,{recursive:false});
  await writeExclusive(join(clone,'source-ledger.json'),ledgerBytes);await writeExclusive(join(clone,'source-report.json'),reportBytes);
  await writeExclusive(join(clone,'plan.json'),planBytes);await writeExclusive(join(clone,'report.json'),reportBytes);
  attempt.state='prepared';delete attempt.proofs;row.status='distributing';row.payments={};delete row.paidAt;
  for(const member of Object.values(row.payoutAttempts)){member.state='prepared';delete member.proof;}
  await writeExclusive(join(clone,'ledger.json'),JSON.stringify(state)+'\n');
  await writeExclusive(join(clone,'restoration.json'),{...audit,clone,
   scope:'isolated-reconstructed-prepared-journal-from-completed-real-original',
   limits:'The historical signed wire is genuine. Prepared state is a controlled reconstruction, not an archived original crash snapshot. No source file was changed.'});
  audit.cloneDirectory=clone;
 }
 process.stdout.write(JSON.stringify(audit,null,2)+'\n');
}else{
 const imported=path=>import(pathToFileURL(join(root,path)).href);
 const [{loadProbe,probeConnection,probeChain,executeProbeScheduler,oneProbeRow},{createRewardScheduler},
  {bitmapProbeAttempt}]=await Promise.all([imported('scripts/devnet-e2e/reward-worker-runtime.mjs'),
  imported('server/reward-scheduler.mjs'),imported('scripts/devnet-e2e/reward-worker-acceptance.mjs')]);
 const cgroup={};for(const key of ['cpu.max','memory.max','memory.swap.max','memory.events','memory.peak']){
  try{cgroup[key]=(await readFile('/sys/fs/cgroup/'+key,'utf8')).trim();}catch(error){if(error.code!=='ENOENT')throw error;cgroup[key]=null;}}
 if(values['require-cgroup']){assert.equal(process.platform,'linux');assert.equal(cgroup['cpu.max'],'75000 100000');
  assert.equal(cgroup['memory.max'],'536870912');assert.equal(cgroup['memory.swap.max'],'0');}
 const loaded=await loadProbe(values.plan,values.digest),store=loaded.store,connection=await probeConnection();
 const counters={signingCalls:0,broadcastCalls:0,freshBlockhashCalls:0};
 connection.sendRawTransaction=async()=>{counters.broadcastCalls++;throw Error('Recovery broadcast prohibited.');};
 connection.getLatestBlockhash=async()=>{counters.freshBlockhashCalls++;throw Error('Recovery fresh blockhash prohibited.');};
 const signer={publicKey:new PublicKey(spec.authority),remoteSign:async()=>{counters.signingCalls++;throw Error('Recovery signing prohibited.');}};
 let held=false;
 const park=async boundary=>{held=true;const marker={scope:'isolated-real-devnet-container-recovery-checkpoint',boundary,
  pid:process.pid,identity,counters};await writeExclusive(join(directory,'checkpoint-'+boundary+'.json'),marker);
  process.stdout.write(JSON.stringify(marker)+'\n');await new Promise(()=>setInterval(()=>{},1000));};
 if(values['hold-at']==='before-recovery')await park('before-recovery');
 const measured={...store,transaction:async mutate=>{const result=await store.transaction(mutate);
  if(!held&&values['hold-at']==='proof-commit'){
   const current=await oneProbeRow(store,spec);if(bitmapProbeAttempt(current).state==='verified')await park('proof-commit');}
  return result;}};
 const scheduler=createRewardScheduler({store:measured,chain:probeChain(connection,spec,signer),indexer:{},cluster:'devnet',captureSnapshots:false});
 const started=performance.now();await executeProbeScheduler(scheduler,spec);let current=await oneProbeRow(store,spec);
 assert.equal(bitmapProbeAttempt(current).state,'verified');assert.equal(current.status,'paid');
 for(const leaf of current.manifest.leaves){const member=current.payoutAttempts[leaf.recipient],payment=current.payments[leaf.recipient];
  assert.equal(member.signature,identity.signature);assert.equal(member.proof.payoutTransactionVerified,true);
  assert.equal(payment.status,'paid');assert.equal(payment.signature,identity.signature);assert.equal(payment.amountReceived,leaf.amount);}
 const before=JSON.stringify(current.payments);await executeProbeScheduler(scheduler,spec);current=await oneProbeRow(store,spec);
 assert.equal(JSON.stringify(current.payments),before);assert.equal(sha(Buffer.from(bitmapProbeAttempt(current).transactionBase64,'base64')),identity.wireSha256);
 assert.deepEqual(counters,{signingCalls:0,broadcastCalls:0,freshBlockhashCalls:0});
 const accepted={scope:'restored-historical-real-devnet-original-container-recovery',asset:spec.asset,
  identity,planDigest:values.digest,paidCount:2,status:current.status,counters,
  elapsedMs:performance.now()-started,cgroup,node:process.version,platform:process.platform,
  build:process.env.FUNDED_BUILD_ID||null,
  limits:'Real finalized chain evidence for the retained original signed two-leaf payout. Isolated reconstructed prepared journal. External controller must separately record actual container SIGKILL/restart and production mount identity; this alone does not prove those actions or live 1000-recipient throughput.'};
 await writeExclusive(join(directory,'container-recovery-'+Date.now()+'.json'),accepted);
 process.stdout.write(JSON.stringify(accepted,null,2)+'\n');
}
