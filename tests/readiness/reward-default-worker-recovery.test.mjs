import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const childPath=fileURLToPath(new URL('./reward-default-worker-recovery-child.mjs',import.meta.url));
const USDC='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const identity=row=>Object.values(row.bitmapPayoutAttempts||{}).map(a=>({signature:a.signature,messageHash:a.messageHash,transactionBase64:a.transactionBase64,leaves:a.leaves}));
async function launch(t,args,event){
 const child=fork(childPath,args,{stdio:['ignore','ignore','pipe','ipc']});let stderr='';child.stderr.on('data',bytes=>{stderr+=bytes;});
 t.after(()=>{if(child.exitCode===null&&!child.killed)child.kill('SIGKILL');});
 let timer;
 const result=await new Promise((resolve,reject)=>{
  timer=setTimeout(()=>reject(Error('Child did not reach '+event+': '+stderr)),15000);
  child.once('error',reject);child.on('message',message=>{if(message.event===event)resolve(message);});
  child.once('exit',code=>reject(Error('Child exited before '+event+' ('+code+'): '+stderr)));
 }).finally(()=>clearTimeout(timer));
 if(event==='recovered'){await once(child,'close');assert.equal(child.exitCode,0,stderr);}
 return{child,result};
}
async function checkpoint(t,asset,boundary,version=2){
 const directory=await mkdtemp(join(tmpdir(),'reward-killed-worker-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const {child,result}=await launch(t,['crash',directory,asset,boundary],'cut'),exited=once(child,'exit');
 child.kill('SIGKILL');await exited;
 const path=join(directory,'ledger.json'),state=JSON.parse(await readFile(path));
 state.version=version;await writeFile(path,JSON.stringify(state));
 return{directory,path,state,row:state.schedules['historical-payout'],pid:result.pid,cut:result,
  recover:async fault=>(await launch(t,['recover',directory,asset,boundary,fault||'none'],'recovered')).result};
}
function noFresh(result){assert.equal(result.counters.signs,0);assert.equal(result.counters.sends,0);assert.equal(result.counters.blockhashes,0);}

for(const asset of ['SOL',USDC]){
 const name=asset==='SOL'?'SOL':'USDC';
 for(const version of [1,2])for(const boundary of ['prepared','paid'])test(name+' SIGKILL at '+boundary+' survives actual fresh-process recovery from v'+version,{timeout:30000},async t=>{
  const f=await checkpoint(t,asset,boundary,version),saved=identity(f.row),result=await f.recover();
  assert.notEqual(result.pid,f.pid);noFresh(result);assert.equal(result.error,null);assert.equal(result.version,2);
  assert.deepEqual(identity(result.row),saved);
  if(boundary==='prepared'){
   assert.equal(f.cut.sends,0);assert.equal(Object.values(result.row.bitmapPayoutAttempts)[0].state,'prepared');
   assert(Object.values(result.row.payments).every(p=>p.status!=='paid'));
  }else{
   assert.equal(result.row.status,'paid');assert(Object.values(result.row.payments).every(p=>p.status==='paid'&&p.payoutTransactionVerified));
   assert.deepEqual(result.row.payments,f.row.payments);
  }
  const repeat=await f.recover();noFresh(repeat);assert.deepEqual(identity(repeat.row),saved);
  if(boundary==='paid')assert.deepEqual(repeat.row.payments,result.row.payments);
  else for(const [recipient,payment]of Object.entries(repeat.row.payments)){
   const {checkedAt,...stable}=payment,{checkedAt:priorCheck,...prior}=result.row.payments[recipient];assert.deepEqual(stable,prior);
  }
 });

 test(name+' killed submitted worker reconciles original wire across RPC, proof and storage failures in fresh processes',{timeout:60000},async t=>{
  const f=await checkpoint(t,asset,'submitted'),saved=identity(f.row),bytes=await readFile(f.path);
  assert.equal(f.cut.sends,1);assert.equal(f.cut.signs,1);assert.equal(Object.values(f.row.bitmapPayoutAttempts)[0].state,'prepared');
  for(const fault of ['status-timeout','transaction-timeout','changed-receipt','publication-failure']){
   await writeFile(f.path,bytes);const result=await f.recover(fault);noFresh(result);assert(result.counters.injected>0,fault);
   assert.deepEqual(identity(result.row),saved);assert.equal(Object.values(result.row.bitmapPayoutAttempts)[0].state,'prepared',fault);
   assert(Object.values(result.row.payments).every(p=>p.status!=='paid'),fault);
  }
  await writeFile(f.path,bytes);const lost=await f.recover('lost-publication-ack');noFresh(lost);assert.equal(lost.faultConsumed,true);
  assert.deepEqual(identity(lost.row),saved);assert(Object.values(lost.row.payments).every(p=>p.status==='paid'&&p.payoutTransactionVerified));
  const recovered=await f.recover();noFresh(recovered);assert.equal(recovered.row.status,'paid');assert.deepEqual(recovered.row.payments,lost.row.payments);
  const duplicate=await f.recover();noFresh(duplicate);assert.deepEqual(duplicate.row.payments,recovered.row.payments);
  t.diagnostic(JSON.stringify({scope:'offline-SIGKILL-new-process-default-scheduler-store-chain-synthetic-bank',asset:name,
   failureBoundaries:4,unacknowledgedProofPublication:true,originalSignedTransactions:1,recoverySigningCalls:0,networkCalls:0}));
 });

 test(name+' SIGKILL while signed journal is locked preserves owner marker and refuses automatic financial recovery',{timeout:15000},async t=>{
  const f=await checkpoint(t,asset,'journal-lock'),owner=await readFile(f.path+'.lock','utf8'),before=await readFile(f.path);
  assert.match(owner,new RegExp('^pid='+f.pid+' host='));assert.deepEqual(identity(f.row),[]);assert.equal(f.cut.sends,0);
  const result=await f.recover();noFresh(result);assert.match(result.error,/EEXIST|file already exists/i);
  assert.deepEqual(await readFile(f.path),before);assert.equal(await readFile(f.path+'.lock','utf8'),owner);await access(f.path+'.lock');
 });
}
