import { mkdir, open, readFile, rename, unlink, stat, lstat, realpath } from 'node:fs/promises';
import { unlinkSync,constants,openSync,closeSync,readSync,lstatSync,statSync,fstatSync,realpathSync } from 'node:fs';
import {constants as bufferConstants} from 'node:buffer';
import { hostname } from 'node:os';
import { dirname, resolve } from 'node:path';
import { randomUUID,createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {fenceRewardLedgerDirectory,rewardStoreFailure} from './reward-store-durability.mjs';
import {payoutIntentFields} from './reward-payout-intent-fields.mjs';
import assert from 'node:assert/strict';

const actualRewardStores=new WeakMap();
const actualCommits=new WeakMap();
const reservedArchives=new WeakMap();
// This identity is private process evidence, not a caller's store label.
export function requireAutomaticRewardStoreIdentity(store){
  const actual=actualRewardStores.get(store);assert(actual,'Actual FILE reward repository required.');
  for(const[name,method]of actual.methods)assert.equal(store[name],method,'Actual FILE repository method changed.');
  return actual.identity;
}
export async function inspectAutomaticRewardStoreIdentity(store){
  const identity=requireAutomaticRewardStoreIdentity(store),path=actualRewardStores.get(store).key;
  for(let parent=dirname(path);;parent=dirname(parent)){
    const info=await lstat(parent);assert(info.isDirectory()&&!info.isSymbolicLink()&&await realpath(parent)===parent,'Actual FILE canonical namespace required.');
    if(parent===dirname(parent))break;
  }
  const parent=await stat(dirname(path),{bigint:true});let published=false;
  try{const info=await lstat(path);assert(info.isFile()&&!info.isSymbolicLink()&&info.nlink===1&&await realpath(path)===path,'Actual FILE canonical single-link namespace required.');published=true;}catch(error){if(error.code!=='ENOENT')throw error;}
  requireAutomaticRewardStoreIdentity(store);return Object.freeze({...identity,namespace:`${parent.dev}:${parent.ino}`,published});
}
// Final custody checks cannot await another FILE read after their locked SQL
// budget snapshot. Resolve only the actual repository's private path, and read
// an uncached, descriptor-bound snapshot without admitting a caller pathname.
export function inspectAutomaticRewardGenerationSync(store){
 const identity=requireAutomaticRewardStoreIdentity(store),path=actualRewardStores.get(store).key,parents=[];
 for(let parent=dirname(path);;parent=dirname(parent)){
  const info=lstatSync(parent,{bigint:true});assert(info.isDirectory()&&!info.isSymbolicLink()&&realpathSync(parent)===parent,'Actual FILE canonical namespace required.');parents.push({path:parent,dev:info.dev,ino:info.ino});if(parent===dirname(parent))break;
 }
 const parent=statSync(dirname(path),{bigint:true}),before=lstatSync(path,{bigint:true});assert(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&realpathSync(path)===path,'Actual FILE canonical single-link namespace required.');
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);let state;
 try{
  const initial=fstatSync(fd,{bigint:true});assert(initial.isFile()&&initial.nlink===1n&&initial.dev===before.dev&&initial.ino===before.ino,'Actual FILE descriptor identity changed.');
  const length=Number(initial.size);assert(Number.isSafeInteger(length)&&length>0&&length<=bufferConstants.MAX_LENGTH,'Actual FILE snapshot size invalid.');const bytes=Buffer.alloc(length);let offset=0;
  while(offset<length){const count=readSync(fd,bytes,offset,length-offset,offset);assert(count>0,'Actual FILE snapshot truncated.');offset+=count;}assert.equal(readSync(fd,Buffer.alloc(1),0,1,length),0,'Actual FILE snapshot grew.');
  state=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes));assert([1,2].includes(state.version),'Unsupported ledger version.');
  const after=fstatSync(fd,{bigint:true}),named=lstatSync(path,{bigint:true});for(const field of ['dev','ino','size','mtimeNs','ctimeNs'])assert(initial[field]===after[field]&&initial[field]===named[field],'Actual FILE snapshot changed during read.');assert(named.isFile()&&!named.isSymbolicLink()&&named.nlink===1n&&realpathSync(path)===path,'Actual FILE canonical single-link namespace changed.');
 }finally{closeSync(fd);}
 for(const saved of parents){const info=lstatSync(saved.path,{bigint:true});assert(info.isDirectory()&&!info.isSymbolicLink()&&realpathSync(saved.path)===saved.path&&info.dev===saved.dev&&info.ino===saved.ino,'Actual FILE parent namespace changed during read.');}
 requireAutomaticRewardStoreIdentity(store);return Object.freeze({...identity,namespace:`${parent.dev}:${parent.ino}`,devnetGeneration:structuredClone(state.devnetGeneration)});
}
export function installAutomaticRewardStoreBoundary(store,run){
  requireAutomaticRewardStoreIdentity(store);const actual=actualRewardStores.get(store);
  assert(typeof run==='function'&&!actual.boundary,'Actual reward FILE boundary already installed.');
  const capability=Object.freeze({});actual.boundary=run;actual.capability=capability;return capability;
}
export function reserveAutomaticRewardStoreArchive(store,capability){
  requireAutomaticRewardStoreIdentity(store);const actual=actualRewardStores.get(store);assert(actual.capability===capability&&actual.boundary&&!draining,'Actual FILE archive must be reserved before shutdown/signing.');
  const queue=writeQueues.get(actual.key)||{tail:Promise.resolve(),count:0,reserved:new Set()};queue.reserved||=new Set();assert(queue.count+queue.reserved.size<64,'Reward FILE archive queue capacity is unavailable before signing.');
  const token=Object.freeze({});let resolveDone,rejectDone;const done=new Promise((resolve,reject)=>{resolveDone=resolve;rejectDone=reject;});
  queue.reserved.add(token);writeQueues.set(actual.key,queue);reservedArchives.set(token,{identity:actual.identity,queue,consumed:false,signingStarted:false,resolveDone,rejectDone});activeTransactions.add(done);void done.then(()=>activeTransactions.delete(done),()=>activeTransactions.delete(done));return token;
}
function requireUnusedArchiveSlot(store,capability,token){
  const identity=requireAutomaticRewardStoreIdentity(store),actual=actualRewardStores.get(store),reserved=reservedArchives.get(token);
  assert(actual.capability===capability&&actual.boundary,'Private actual FILE boundary capability required.');
  assert(reserved?.identity===identity&&reserved.queue===writeQueues.get(actual.key)&&!reserved.consumed
    &&reserved.queue.reserved.has(token),'Exact unused actual FILE archive slot required.');
  return { key:actual.key, reserved };
}
export function markAutomaticRewardStoreArchiveSigning(store,capability,token){
  const {reserved}=requireUnusedArchiveSlot(store,capability,token);
  assert(!reserved.signingStarted,'Actual FILE archive signing already started.');
  reserved.signingStarted=true;
}
export function abandonUnsignedAutomaticRewardStoreArchive(store,capability,token){
  const {key,reserved}=requireUnusedArchiveSlot(store,capability,token),{queue}=reserved;
  assert(!reserved.signingStarted,'Actual FILE archive signing may have started.');
  reserved.consumed=true;
  queue.reserved.delete(token);
  if(queue.count===0&&queue.reserved.size===0)writeQueues.delete(key);
  reserved.resolveDone();
}
export function commitAutomaticRewardStoreTransaction(store,capability,mutator,{archiveSlot=null}={}){
  requireAutomaticRewardStoreIdentity(store);const actual=actualRewardStores.get(store);
  assert(actual.capability===capability&&actual.boundary,'Private actual FILE boundary capability required.');
  const capture={};return actual.enqueue(mutator,capture,archiveSlot).then(result=>{
    const receipt=Object.freeze({});actualCommits.set(receipt,{identity:actual.identity,before:capture.before,after:capture.after,published:capture.published});return{result,receipt};
  });
}
export function requireAutomaticRewardStoreCommit(receipt,store){
  const identity=requireAutomaticRewardStoreIdentity(store),saved=actualCommits.get(receipt);
  assert(saved&&saved.identity===identity,'Completed actual FILE transaction required.');
  return{before:saved.before===null?null:Buffer.from(saved.before),after:Buffer.from(saved.after),published:saved.published};
}

const activeTransactions=new Set();
// Lock files this process currently holds. Removed on process exit so a clean
// shutdown cannot leave a lock behind; a failed close is dropped from this set.
const heldLockPaths=new Set();
process.once('exit',()=>{for(const lockPath of heldLockPaths){try{unlinkSync(lockPath);}catch{}}});
const writeQueues=new Map();
const queueCapacityRefusals=new WeakSet();
export const isRewardFileQueueCapacityRefusal=error=>queueCapacityRefusals.has(error);
let draining=false,durabilityFailed=false;
// A mutator may return this only when it made no change to the locked state.
// This avoids encoding the entire ledger for a proven read-only recovery
// outcome while retaining the lock, cleanup and directory durability fence.
export const REWARD_LEDGER_UNCHANGED=Symbol('reward-ledger-unchanged');
// Retries transient unlink failures. A lock that still cannot be removed is
// reported with its error code so the leaked marker is attributable.
async function releaseLockFile(lockPath) {
  let last;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try { await unlink(lockPath); heldLockPaths.delete(lockPath); return { ok: true }; }
    catch (error) {
      if (error.code === 'ENOENT') { heldLockPaths.delete(lockPath); return { ok: true }; }
      last = error;
      await delay(100 * attempt);
    }
  }
  console.error(JSON.stringify({ event: 'reward-ledger-lock-release-failed', code: last?.code ?? null, attempts: 5, host: hostname(), pid: process.pid }));
  return { ok: false, error: last };
}

export async function drainAutomaticRewardTransactions() {
  draining=true;
  while(activeTransactions.size)await Promise.allSettled([...activeTransactions]);
  if(durabilityFailed)throw Object.assign(new Error('Reward durability unconfirmed.'),{code:'REWARD_DURABILITY_UNCONFIRMED'});
}

// Dedicated ledger; existing immutable launches are never rewritten. A crashed
// lock needs operator investigation rather than unsafe automatic lock expiration.
export function createAutomaticRewardFileRepository(path) {
  let publicRead;
  async function projectWith(pick) {
    let identity;
    try {
      const info=await stat(path,{bigint:true}),parts=[info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs];
      if(parts.some(value=>typeof value!=='bigint')||info.ino<=0n){publicRead=null;return pick(await readState());}
      identity=parts.join(':');
    }catch(error){if(error.code!=='ENOENT')throw error;publicRead=null;return pick(await readState());}
    if(publicRead?.identity!==identity){
      const entry={identity,promise:readState()};publicRead=entry;
      void entry.promise.catch(()=>{if(publicRead===entry)publicRead=null;});
    }
    const state=await publicRead.promise;
    return pick(state);
  }
  const project=keys=>projectWith(state=>structuredClone(Object.fromEntries(keys.map(key=>[key,state[key]]))));
  async function acquireLock() {
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        const handle = await open(`${path}.lock`, 'wx');
        heldLockPaths.add(`${path}.lock`);
        // Owner record: a leaked lock must name the process that wrote it.
        try { await handle.writeFile(`pid=${process.pid} host=${hostname()} startedAt=${new Date().toISOString()}
`); } catch {}
        return handle;
      }
      catch (error) {
        if (error.code !== 'EEXIST' || attempt === 39) throw error;
        await delay(50);
      }
    }
  }
  async function readSnapshot() {
    try {
      const encoded=await readFile(path),state=JSON.parse(encoded.toString('utf8'));
      if (![1, 2].includes(state.version)) throw new Error('Unsupported ledger version.');
      return {state,encoded};
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return {encoded:null,state:{ version: 2, obligations: {}, batches: {}, programs: {}, schedules: {}, holderSnapshots: {}, rewardPools: {}, buyOrders: {}, fundingRequests: {} }};
    }
  }
  async function readState(){return (await readSnapshot()).state;}
  async function transaction(mutator,capture) {
    await mkdir(dirname(path), { recursive: true });
    const lock = await acquireLock();
    const temp = `${path}.${randomUUID()}.tmp`;
    let result,mutatorCompleted=false;const errors=[];
    try {
      const {state,encoded:prior}=await readSnapshot();
      if(capture){capture.before=prior;capture.published=prior!==null;}
      if (![1, 2].includes(state.version)) throw new Error('Unsupported ledger version.');
      const needsMigration=state.version===1;
      if (state.version === 1) state.version = 2;
      const generation=JSON.stringify(state.devnetGeneration);
      result = await mutator(state,{published:prior!==null});
      assert(generation===undefined||JSON.stringify(state.devnetGeneration)===generation,'Immutable reward FILE generation marker cannot change or disappear.');
      mutatorCompleted=true;
      // Compare final bytes under the SAME lock. Only an existing, byte-identical
      // ledger can skip publication; bootstrap, migration and every changed proof
      // still serialize, fsync and rename before the transaction returns.
      // The explicit hint is limited to an existing version-2 ledger. A new
      // file and version-1 migration must still publish even for a no-change
      // callback. Every other callback keeps the exact byte comparison.
      if(result!==REWARD_LEDGER_UNCHANGED||prior===null||needsMigration){
        const encoded=Buffer.from(JSON.stringify(state),'utf8');
        if(prior===null||!encoded.equals(prior)){
          const file = await open(temp, 'wx'),writeErrors=[];
          try { await file.writeFile(encoded); await file.sync(); } catch(error){writeErrors.push(error);}
          try { await file.close(); } catch(error){writeErrors.push(error);}
          if(writeErrors.length)throw rewardStoreFailure(writeErrors);
          await rename(temp, path);
          // Publication can be visible even if the later durability fence fails.
          publicRead=null;
        }
        if(capture)capture.after=encoded;
      }
      else if(capture)capture.after=prior;
    } catch(error){errors.push(error);if(mutatorCompleted)durabilityFailed=true;}
    try { await unlink(temp); } catch(error){if(error.code!=='ENOENT'){errors.push(error);durabilityFailed=true;}}
    let closed=false;try{await lock.close();closed=true;}catch(error){errors.push(error);durabilityFailed=true;}
    // A failed close retains the crash marker for investigation, as before.
    if(closed){const released=await releaseLockFile(`${path}.lock`);if(!released.ok){errors.push(released.error);durabilityFailed=true;}}
    else heldLockPaths.delete(`${path}.lock`);
    // Include no-ops, cleanup and same-filesystem ancestor creation. The promise
    // is not a successful commit until this completes; never undo a visible
    // journal or authorize another financial attempt after a fence failure.
    try{await fenceRewardLedgerDirectory(dirname(path));}catch(error){errors.push(error);durabilityFailed=true;}
    if(errors.length)throw rewardStoreFailure(errors);
    return result;
  }
  const store={async read(){return readState();},
  // A payout needs one immutable schedule, not a clone of every holder and
  // signed attempt in the ledger. The inode identity still refreshes after a
  // competing writer and callers never receive the cached mutable object.
  readSchedule:id=>projectWith(state=>structuredClone(state.schedules?.[id])),
  // Fixed projection for one saved payout: retain the immutable intent and
  // own-key/container distinctions without cloning the full cohort journal.
  readPayoutAttemptSnapshot:(id,leaf)=>projectWith(state=>{
    const row=state.schedules?.[id];if(!row)return null;
    const hasAttempts=Object.hasOwn(row,'payoutAttempts'),attempts=row.payoutAttempts;
    const validAttempts=!hasAttempts||!!(attempts&&typeof attempts==='object'&&!Array.isArray(attempts));
    const hasAttempt=validAttempts&&!!attempts&&Object.hasOwn(attempts,leaf.recipient);
    return {intentFields:structuredClone(payoutIntentFields(row,leaf)),hasAttempts,validAttempts,hasAttempt,
      attempt:hasAttempt?structuredClone(attempts[leaf.recipient]):undefined};
  }),
  async hasPublishedFile(){try{await lstat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}},
  readFinancialSnapshot:()=>project(['version','programs','schedules','rewardPools','dailyBonusSnapshots','financialReconciliation']),
  readStatusSnapshot:()=>project(['serviceStatus','schedules']),
  readAutomationSnapshot:()=>project(['serviceStatus','schedules','communityClaimIndex','communityDrops','buybackWorkerHeartbeat']),
  readWorkerHealth:()=>project(['serviceStatus','dailyBonusServiceStatus','buybackWorkerHeartbeat']),
  readBonusSnapshot:()=>project(['dailyBonusSnapshots','dailyBonusProgress','dailyBonusServiceStatus']),
  transaction(mutator){
    const actual=actualRewardStores.get(store);
    if(!actual.boundary)return enqueue(mutator);
    if(draining)return Promise.reject(Object.assign(new Error('Reward service is restarting; retry shortly.'),{statusCode:503}));
    const pending=Promise.resolve().then(()=>actual.boundary(mutator));
    activeTransactions.add(pending);void pending.then(()=>activeTransactions.delete(pending),()=>activeTransactions.delete(pending));return pending;
  }};
  function enqueue(mutator,capture,archiveSlot=null){
    if(draining&&!archiveSlot)return Promise.reject(Object.assign(new Error('Reward service is restarting; retry shortly.'),{statusCode:503}));
    const key=resolve(path),queue=writeQueues.get(key)||{tail:Promise.resolve(),count:0,reserved:new Set()};queue.reserved||=new Set();let reserved;
    if(archiveSlot){reserved=reservedArchives.get(archiveSlot);assert(reserved?.identity===actualRewardStores.get(store).identity&&reserved.queue===queue&&!reserved.consumed&&queue.reserved.has(archiveSlot),'Exact unused actual FILE archive slot required.');reserved.consumed=true;queue.reserved.delete(archiveSlot);}
    else if(queue.count+queue.reserved.size>=64){
      const refusal=Object.assign(new Error('Reward ledger write queue is busy; retry shortly.'),{statusCode:503});
      // A guarded call can already own an unresolved PG permit when it
      // reaches this queue. Only direct admission proves it left no work.
      if(!actualRewardStores.get(store).boundary)queueCapacityRefusals.add(refusal);
      return Promise.reject(refusal);
    }
    writeQueues.set(key,queue);queue.count++;
    const pending=queue.tail.then(()=>transaction(mutator,capture));
    queue.tail=pending.then(()=>{},()=>{});
    void queue.tail.then(()=>{queue.count--;if(queue.count===0&&queue.reserved.size===0&&writeQueues.get(key)===queue)writeQueues.delete(key);});
    activeTransactions.add(pending);
    void pending.then(()=>{activeTransactions.delete(pending);reserved?.resolveDone();},error=>{if(reserved)durabilityFailed=true;activeTransactions.delete(pending);reserved?.rejectDone(error);});
    return pending;
  }
  actualRewardStores.set(store,{identity:Object.freeze({pathSha256:createHash('sha256').update(resolve(path)).digest('hex')}),key:resolve(path),methods:Object.entries(store).filter(([,value])=>typeof value==='function'),enqueue});
  return store;
}
