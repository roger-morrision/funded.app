import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as runtime from '../scripts/devnet-e2e/reward-worker-runtime.mjs';

test('crash checkpoint holds a real child alive until forced termination without a live RPC socket',{timeout:5000},async t=>{
 assert.equal(typeof runtime.waitForProbeTermination,'function','Crash checkpoints need an event-loop keepalive, not only an unresolved promise.');
 const directory=await mkdtemp(join(tmpdir(),'reward-checkpoint-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const file=join(directory,'checkpoint.mjs'),runtimeUrl=new URL('../scripts/devnet-e2e/reward-worker-runtime.mjs',import.meta.url).href;
 await writeFile(file,`import {waitForProbeTermination} from ${JSON.stringify(runtimeUrl)};\nprocess.send('checkpoint');\nawait waitForProbeTermination();\n`);
 const child=fork(file,[],{stdio:['ignore','ignore','pipe','ipc']});let stderr='';child.stderr.on('data',bytes=>{stderr+=bytes;});
 t.after(()=>{if(child.exitCode===null&&!child.killed)child.kill('SIGKILL');});
 const exited=once(child,'exit');await once(child,'message');
 const state=await Promise.race([exited.then(()=> 'natural-exit'),new Promise(resolve=>setTimeout(()=>resolve('held'),150))]);
 assert.equal(state,'held',stderr);assert.equal(child.exitCode,null);assert.equal(child.signalCode,null);
 assert(child.kill('SIGKILL'));await exited;assert.equal(child.signalCode,'SIGKILL');
});
