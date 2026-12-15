// Fixed readonly outbox observations from an existing factory-owned pool. This
// module neither creates a connection nor grants provider/payment authority.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {trackProcessOperation,processLifecycle} from '../process-lifecycle.mjs';

const receipts=new WeakMap(),statuses=new Set(['pending','sending','posted','uncertain','failed']);
const lookup='SELECT account_id,event_id,payload,status,result FROM public.x_post_outbox WHERE account_id=$1 AND event_id=$2 LIMIT 2';
const clockSQL='SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now_ms';
function freeze(value){if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;}
function scopeOf(value){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact agency outbox read scope required.');
 const d=Object.getOwnPropertyDescriptors(value),keys=['eventId','accountId'];
 assert(Reflect.ownKeys(d).length===keys.length&&keys.every(key=>d[key]?.enumerable&&Object.hasOwn(d[key],'value')),'Exact agency outbox read fields required.');
 const {eventId,accountId}=Object.fromEntries(keys.map(key=>[key,d[key].value]));
 assert(accountId==='fundedvip'&&typeof eventId==='string'&&/^[A-Za-z0-9:_./-]{1,240}$/.test(eventId),'Fixed agency outbox account and bounded event required.');
 return{eventId,accountId};
}
function dataCopy(value){
 let nodes=0;const ancestors=new Set();
 const copy=(v,depth=0)=>{
  assert(++nodes<=4096&&depth<12,'Bounded agency outbox data required.');
  if(v===null||typeof v==='boolean')return v;
  if(typeof v==='number'){assert(Number.isFinite(v));return v;}
  if(typeof v==='string'){assert(v.length<=32768);return v;}
  const array=Array.isArray(v);assert(v&&typeof v==='object'&&Object.getPrototypeOf(v)===(array?Array.prototype:Object.prototype)&&!ancestors.has(v),'Plain acyclic agency outbox data required.');
  ancestors.add(v);const descriptors=Object.getOwnPropertyDescriptors(v),keys=Reflect.ownKeys(descriptors);assert(keys.length<=200);
  const field=key=>{const d=descriptors[key];assert(d?.enumerable&&Object.hasOwn(d,'value'),'Agency outbox data accessors refused.');return copy(d.value,depth+1);};
  let result;
  if(array){const length=descriptors.length.value;assert(keys.length===length+1);result=Array.from({length},(_,n)=>field(n));}
  else result=Object.fromEntries(keys.map(key=>{assert(typeof key==='string');return[key,field(key)];}));
  ancestors.delete(v);return result;
 };
 const result=copy(value);assert(Buffer.byteLength(JSON.stringify(result))<=32768,'Agency outbox row byte bound exhausted.');return result;
}
function decode(result,scope){
 assert(Array.isArray(result?.rows)&&result.rows.length<=1,'Unique agency outbox original required.');
 if(!result.rows.length)return null;
 const row=dataCopy(result.rows[0]),keys=['account_id','event_id','payload','status','result'];
 assert(row&&Object.getPrototypeOf(row)===Object.prototype&&Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key)),'Exact agency outbox SQL row required.');
 assert(row.account_id===scope.accountId&&row.event_id===scope.eventId&&row.payload&&Object.getPrototypeOf(row.payload)===Object.prototype
  &&row.payload.id===scope.eventId&&statuses.has(row.status)&&(row.result===null||Object.getPrototypeOf(row.result)===Object.prototype),'Agency outbox row identity differs.');
 return freeze({event:row.payload,status:row.status,result:row.result});
}
export function requireAgencyDeliveryOutboxSnapshot(receipt,repository){
 const saved=receipts.get(receipt);assert(saved?.repository===repository,'Actual repository-owned agency outbox snapshot receipt required.');
 saved.check();return saved.snapshot;
}

export function createAgencyDeliveryOutboxRepository({pool,ensureReady,assertOwned,assertIsolation,onPoison}){
 assert(pool&&typeof pool.connect==='function'&&[ensureReady,assertOwned,assertIsolation,onPoison].every(value=>typeof value==='function'),'Actual owned agency outbox repository factory required.');
 let stopped=false,poisoned=false,repository;const active=new Set();
 const poison=()=>{if(!poisoned){poisoned=true;onPoison();}};
 const check=()=>{
  assert(!stopped&&!poisoned,'Agency outbox repository stopped or ownership uncertain/unavailable.');
  try{assertOwned();}catch(error){poison();throw error;}
 };
 const run=work=>{const operation=trackProcessOperation('agency-delivery-outbox-postgres',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 async function read(input){
  const scope=scopeOf(input);check();await ensureReady();check();const client=await pool.connect();let began=false,committing=false;
  const query=async(...args)=>{try{return await client.query(...args);}catch(error){poison();throw error;}};
  const isolated=async()=>{try{await assertIsolation(client);check();}catch(error){poison();throw error;}};
  const durable=async()=>{
   const row=(await query("SELECT current_setting('synchronous_commit') AS sync,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full")).rows[0];
   assert(row?.sync==='on'&&row.fsync==='on'&&row.full==='on','Durable agency outbox storage required.');
  };
  const clock=async()=>{
   const result=await query(clockSQL),raw=result.rows?.[0]?.now_ms;
   assert(result.rows?.length===1&&typeof raw==='string'&&/^[1-9]\d*$/.test(raw)&&Number.isSafeInteger(Number(raw)),'Authoritative agency outbox SQL clock required.');return Number(raw);
  };
  const observe=async()=>decode(await query(lookup,[scope.accountId,scope.eventId]),scope);
  const uncertain=()=>{poison();processLifecycle.recordFailure({group:'operation',name:'agency-outbox-finalizer'});};
  try{
   check();await isolated();began=true;await query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await durable();
   const before=await clock(),expected=await observe();check();await durable();await isolated();check();
   committing=true;const ack=await query('COMMIT');assert.equal(ack.command,'COMMIT','Agency outbox COMMIT acknowledgement unavailable.');began=false;
   check();await isolated();check();const row=await observe(),databaseNow=await clock();
   assert(same(row,expected),'Agency outbox original changed during committed readback.');
   assert(databaseNow>=before,'Agency outbox SQL clock regressed.');await isolated();check();
   const receipt=Object.freeze({}),snapshot=freeze({row,databaseNow});receipts.set(receipt,{repository,check,snapshot});
   return Object.freeze({row,receipt});
  }catch(error){
   poison();if(committing)uncertain();if(began)try{const ack=await client.query('ROLLBACK');if(ack.command!=='ROLLBACK')uncertain();}catch{uncertain();}throw error;
  }finally{try{client.release();}catch(error){uncertain();throw error;}}
 }
 repository=Object.freeze({read:input=>run(()=>read(input)),stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});
 return repository;
}
