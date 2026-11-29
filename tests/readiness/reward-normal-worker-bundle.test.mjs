import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';

const run=promisify(execFile),sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const cli=resolve('scripts/measure-reward-normal-worker.mjs');
const invoke=args=>run(process.execPath,[cli,...args],{timeout:120000,maxBuffer:2*1024*1024});
test('normal worker public input preparation and fresh-process replay preserve current context and refuse damaged inputs',async t=>{
  const root=await mkdtemp(join(tmpdir(),'funded-normal-bundle-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const bundle=join(root,'bundle');
  const prepared=JSON.parse((await invoke(['--count=33','--prepare-bundle='+bundle])).stdout);
  assert.equal(prepared.workerExecuted,false);assert.equal(prepared.count,33);
  assert.equal(prepared.networkCalls,0);assert(prepared.cohortConstructionMs>0);
  assert.match(prepared.exportedIndexSha,/^[a-f0-9]{64}$/);
  const replayArgs=['--count=33','--bundle-in='+bundle,'--bundle-index='+prepared.exportedIndexSha];
  const replay=JSON.parse((await invoke(replayArgs)).stdout);
  assert.equal(replay.inputMode,'public-bundle-replay');assert.equal(replay.bundleIndexSha,prepared.exportedIndexSha);
  assert.equal(replay.cohortConstructionMs,0);assert(replay.bundleLoadMs>0);
  assert.equal(replay.submitted,33);assert.equal(replay.freshCalls,33);assert.equal(replay.rounds,2);
  assert.equal(replay.restart.savedAttempts,66);assert.equal(replay.restart.freshProcess,true);
  assert.equal(replay.networkCalls,0);assert.equal(replay.onChainTransactions,0);
  assert(replay.elapsedIncludingInputMs>=replay.elapsedMs);
  // Each refusal occurs before normal-worker execution; no fresh fixture regeneration.
  const refuses=async(args,pattern)=>assert.rejects(invoke(args),error=>{
    assert.notEqual(error.code,0);assert(!error.stderr.includes('normal-worker-start'));
    if(pattern)assert.match(error.stderr,pattern);return true;
  });
  await refuses(['--count=34',...replayArgs.slice(1)],/count differs/);
  await refuses(['--count=33','--bundle-in='+bundle],/externally retained/);
  await refuses(['--count=33','--prepare-bundle='+bundle,...replayArgs.slice(1)],/separate process/);
  await refuses(['--count=33','--bundle-in='+join(root,'missing'),'--bundle-index='+prepared.exportedIndexSha],/ENOENT/);
  await refuses(['--count=33','--bundle-in='+bundle,'--bundle-index='+'0'.repeat(64)],/checksum/);
  const bankPath=join(bundle,'bank.json'),bankBytes=await readFile(bankPath);
  await writeFile(bankPath,Buffer.concat([bankBytes,Buffer.from(' ')]));
  await refuses(replayArgs,/AssertionError/);
  // Valid content hashes cannot authorize a foreign program-context bank.
  const banks=JSON.parse(bankBytes);banks[0].programId='11111111111111111111111111111111';
  const foreign=Buffer.from(JSON.stringify(banks));await writeFile(bankPath,foreign);
  const indexPath=join(bundle,'index.json'),index=JSON.parse(await readFile(indexPath));index.files['bank.json']=sha(foreign);
  const indexBytes=Buffer.from(JSON.stringify(index));await writeFile(indexPath,indexBytes);
  await refuses(['--count=33','--bundle-in='+bundle,'--bundle-index='+sha(indexBytes)],/AssertionError/);
});
