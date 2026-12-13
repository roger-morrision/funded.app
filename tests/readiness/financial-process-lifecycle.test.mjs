import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,realpath} from 'node:fs/promises';
import {join,resolve,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {connect} from 'node:net';
import {once} from 'node:events';
import {WebSocket} from 'ws';

for(const mode of ['success','worker-failure','durability-failure','handler-failure'])test(`process signal retirement ${mode} joins a 202 original send heartbeat and PG finalizer`,async t=>{
  const base=await realpath(tmpdir()),directory=await mkdtemp(join(base,'funded-financial-process-'));
  const env=Object.fromEntries(['PATH','Path','SYSTEMROOT','SystemRoot','TEMP','TMP'].filter(key=>process.env[key]!==undefined).map(key=>[key,process.env[key]]));
  const child=spawn(process.execPath,[fileURLToPath(new URL('./financial-process-fixture.mjs',import.meta.url)),directory,mode],{env,stdio:['ignore','pipe','pipe','ipc']});
  const messages=[],waiters=[];let stderr='';child.stderr.on('data',data=>{stderr+=data;});
  child.on('message',message=>{messages.push(message);for(const waiter of [...waiters])if(waiter.event===message.event){waiters.splice(waiters.indexOf(waiter),1);waiter.resolve(message);}});
  const exit=new Promise((resolve,reject)=>{child.once('exit',(code,signal)=>resolve({code,signal}));child.once('error',reject);});
  const next=event=>new Promise((resolve,reject)=>{const existing=messages.find(message=>message.event===event);if(existing){resolve(existing);return;}
    const timer=setTimeout(()=>reject(Error('Fixture event missing: '+event+' '+stderr)),10000);waiters.push({event,resolve:message=>{clearTimeout(timer);resolve(message);}});});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exit;}assert.equal(await realpath(directory),resolve(directory));assert(directory.startsWith(base+sep));await rm(directory,{recursive:true,force:true});});
  const listening=await next('listening');if(process.platform!=='win32')assert.equal(listening.signalMode,'native');
  const socket=new WebSocket(`ws://127.0.0.1:${listening.port}/live`);socket.on('error',()=>{});t.after(()=>socket.terminate());await once(socket,'open');
  const response=await fetch(`http://127.0.0.1:${listening.port}/claim`,{method:'POST',signal:AbortSignal.timeout(10000)});assert.equal(response.status,202);await response.text();await next('send-started');
  if(mode==='handler-failure'){const rejected=await fetch(`http://127.0.0.1:${listening.port}/reject`);assert.equal(rejected.status,500);await rejected.text();}
  const pipeline=connect(listening.port,'127.0.0.1');pipeline.on('error',()=>{});t.after(()=>pipeline.destroy());await once(pipeline,'connect');
  let wire='';const refused=Promise.withResolvers();pipeline.on('data',bytes=>{wire+=bytes;if(wire.includes('503 Service Unavailable'))refused.resolve();});
  pipeline.write('POST /hold-http HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\nConnection: keep-alive\r\n\r\n');await next('http-held');
  const signal=name=>process.platform==='win32'?child.send({signal:name}):child.kill(name);
  signal('SIGTERM');await next('scheduling-stopped');signal('SIGINT');
  pipeline.write('GET /late HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');child.send({release:'http'});
  let refusalTimer;try{await Promise.race([refused.promise,new Promise((_,reject)=>{refusalTimer=setTimeout(()=>reject(Error('Pipelined request was not refused.')),10000);})]);}finally{clearTimeout(refusalTimer);}
  child.send({snapshot:'before'});const before=await next('before');assert.equal(before.storeClosed,false);assert.equal(before.sends,1);assert(!before.events.includes('file-drained'));assert.equal(child.exitCode,null);
  child.send({release:'worker'});child.send({release:'heartbeat'});child.send({release:'pg-finalizer'});await next('pg-release');await next('heartbeat-done');
  child.send({snapshot:'send-held'});const held=await next('send-held');assert.equal(held.storeClosed,false);assert(!held.events.includes('file-drained'));assert.equal(child.exitCode,null);
  assert(held.active>0);
  child.send({release:'send'});await next('send-completed');
  if(mode!=='success'){
    await next('reward_shutdown_failed');child.send({snapshot:'failed'});const failed=await next('failed');
    assert.equal(failed.storeClosed,false);assert(!failed.events.includes('reward_ledger_drained'));assert.equal(child.exitCode,null);return;
  }
  const clean=await next('clean-exit');assert.equal(clean.sends,1);
  assert(!clean.events.includes('late-handler-admitted'));assert(clean.events.includes('upgraded-socket-closed'));
  assert(clean.events.indexOf('pg-finalizer')<clean.events.indexOf('file-drained'));assert(clean.events.indexOf('file-drained')<clean.events.indexOf('pg-close'));
  assert.deepEqual(await exit,{code:0,signal:null});assert(!messages.some(message=>message.event==='reward_shutdown_failed'));
});
