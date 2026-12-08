import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,realpath} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,dirname,basename} from 'node:path';import {spawn} from 'node:child_process';
import {acquireCommunityRunnerLock} from '../scripts/devnet-e2e/community-runner-lock.mjs';
async function cleanup(directory){const actual=await realpath(directory);assert.equal(dirname(actual),await realpath(tmpdir()));assert(basename(actual).startsWith('funded-community-lock-'));await rm(actual,{recursive:true,force:true});}
test('actual crashed stage lock is claimed only by reconcile after the original PID exits; state is read under the new lock',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'funded-community-lock-'));
 try{
  const module=new URL('../scripts/devnet-e2e/community-runner-lock.mjs',import.meta.url).href;
  const source=`import {acquireCommunityRunnerLock} from ${JSON.stringify(module)};import {writeFile} from 'node:fs/promises';await acquireCommunityRunnerLock({directory:${JSON.stringify(directory)},action:'fund'});await writeFile(${JSON.stringify(join(directory,'state.json'))},JSON.stringify({original:'durable'}));`;
  await new Promise((resolve,reject)=>{const child=spawn(process.execPath,['--input-type=module','-e',source],{stdio:'pipe'});let stderr='';child.stderr.on('data',b=>{stderr+=b;});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error(stderr)));});
  await assert.rejects(acquireCommunityRunnerLock({directory,action:'buy'}),/reconcile/i);
  const recovered=await acquireCommunityRunnerLock({directory,action:'reconcile'});assert.deepEqual(JSON.parse(await readFile(join(directory,'state.json'),'utf8')),{original:'durable'});
  await recovered.assertHeld();await recovered.release();const next=await acquireCommunityRunnerLock({directory,action:'buy'});await next.release();
 }finally{await cleanup(directory);}
});
test('a running PID lock and a replaced ownership marker cannot be removed',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'funded-community-lock-'));
 try{
  const active=await acquireCommunityRunnerLock({directory,action:'fund'});await assert.rejects(acquireCommunityRunnerLock({directory,action:'reconcile'}),/running|alive/i);
  await active.assertHeld();await active.release();const replacement=await acquireCommunityRunnerLock({directory,action:'buy'});
  await assert.rejects(active.release(),/ownership|owner/i);await replacement.assertHeld();await replacement.release();
 }finally{await cleanup(directory);}
});
