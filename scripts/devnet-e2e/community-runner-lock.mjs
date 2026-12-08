import assert from 'node:assert/strict';
import {open,readFile,unlink,lstat,mkdir} from 'node:fs/promises';
import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {fenceRewardLedgerDirectory} from '../../server/reward-store-durability.mjs';
const alive=pid=>{try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}};
const identity=info=>`${info.dev}:${info.ino}`;
// Every startup AND release first owns this short filesystem gate. A crash
// inside this tiny gate fails closed for operator investigation; we never
// recursively auto-retire the guard that protects stale-lock retirement.
async function withGate(directory,operation){
 const path=join(directory,'runner-start.lock'),token=randomUUID(),handle=await open(path,'wx',0o600);
 const bytes=JSON.stringify({pid:process.pid,token});try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}
 try{return await operation();}finally{assert.equal(await readFile(path,'utf8'),bytes,'Startup gate ownership changed.');await unlink(path);await fenceRewardLedgerDirectory(directory);}
}
export async function acquireCommunityRunnerLock({directory,action}){
 await mkdir(directory,{recursive:true,mode:0o700});const path=join(directory,'runner.lock');
 const owner={version:1,pid:process.pid,token:randomUUID()},encoded=JSON.stringify(owner);
 const owned=async()=>{const info=await lstat(path);assert(info.isFile()&&!info.isSymbolicLink());assert.equal(await readFile(path,'utf8'),encoded,'Runner lock ownership changed.');return info;};
 await withGate(directory,async()=>{
  let prior;try{const info=await lstat(path);assert(info.isFile()&&!info.isSymbolicLink());const bytes=await readFile(path,'utf8');prior={info,bytes,value:JSON.parse(bytes)};}catch(error){if(error.code!=='ENOENT')throw error;}
  if(prior){
   assert.equal(action,'reconcile','Existing stage lock requires original reconciliation.');const previous=prior.value;
   assert(previous?.version===1&&Number.isSafeInteger(previous.pid)&&previous.pid>0&&typeof previous.token==='string','Malformed lock requires explicit operator investigation.');
   assert(!alive(previous.pid),'The original runner PID is still alive; never unlock a running stage.');
   // All protocol participants hold runner-start.lock around this compare and
   // unlink. No new runner can replace this identity between these operations.
   assert.equal(identity(await lstat(path)),identity(prior.info),'Orphan lock identity changed.');assert.equal(await readFile(path,'utf8'),prior.bytes,'Orphan lock ownership changed.');
   assert(!alive(previous.pid),'The original runner PID is alive.');await unlink(path);
  }
  const handle=await open(path,'wx',0o600);try{await handle.writeFile(encoded);await handle.sync();}finally{await handle.close();}await fenceRewardLedgerDirectory(directory);
 });
 return {assertHeld:owned,release:()=>withGate(directory,async()=>{await owned();await unlink(path);})};
}
