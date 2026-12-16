// Insertion only, from the actual app factory's existing pool. The root-owned
// isolation callback must also check the optional outbox catalog/column grants.
// Neither this public constructor nor a receipt establishes actual ownership,
// financial admission, editorial approval, a provider claim or a posted result.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {allocationAuditHash as hash} from '../allocation-audit-hash.mjs';
import {requirePromotionOutboxInsertion} from '../custody-promotion-outbox-producer.mjs';
import {trackProcessOperation,processLifecycle} from '../process-lifecycle.mjs';
const receipts=new WeakMap(),hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const columns=`account_id,event_id,payload,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at`;
const lookup='SELECT '+columns+' FROM public.x_post_outbox WHERE account_id=$1 AND event_id=$2 LIMIT 2';
const insertSQL='INSERT INTO public.x_post_outbox(account_id,event_id,payload,created_at) VALUES($1,$2,$3::jsonb,clock_timestamp()) ON CONFLICT(account_id,event_id) DO NOTHING RETURNING '+columns;
const clockSQL='SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now_ms';
function exact(value,names){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact promotion outbox data required.');const d=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(d).length===names.length&&names.every(name=>d[name]?.enumerable&&Object.hasOwn(d[name],'value')),'Exact promotion outbox fields required.');return Object.fromEntries(names.map(name=>[name,d[name].value]));
}
function freeze(value){if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;}
function data(value){
 let nodes=0;const ancestors=new Set(),copy=(v,depth=0)=>{
  assert(++nodes<=4096&&depth<12,'Bounded promotion outbox data required.');if(v===null||typeof v==='boolean')return v;
  if(typeof v==='string'){assert(v.length<=32768);return v;}if(typeof v==='number'){assert(Number.isFinite(v));return v;}
  const array=Array.isArray(v);assert(v&&typeof v==='object'&&Object.getPrototypeOf(v)===(array?Array.prototype:Object.prototype)&&!ancestors.has(v),'Plain acyclic promotion outbox data required.');
  ancestors.add(v);const d=Object.getOwnPropertyDescriptors(v),keys=Reflect.ownKeys(d);assert(keys.length<=200);
  const field=k=>{assert(d[k]?.enumerable&&Object.hasOwn(d[k],'value'),'Promotion outbox accessors refused.');return copy(d[k].value,depth+1);};
  const out=array?(assert(keys.length===d.length.value+1),Array.from({length:d.length.value},(_,n)=>field(n))):Object.fromEntries(keys.map(k=>{assert(typeof k==='string');return[k,field(k)];}));ancestors.delete(v);return out;
 };const out=copy(value);assert(Buffer.byteLength(JSON.stringify(out))<=32768,'Promotion outbox byte bound exceeded.');return freeze(out);
}
function material(scope,repository){
 const raw=requirePromotionOutboxInsertion(scope,{repository}),m=data(exact(raw,['accountId','event','eventHash'])),event=m.event;
 exact(event,['id','kind','cluster','occurredAt','text',...(Object.hasOwn(event,'proofs')?['proofs']:[])]);
 assert(m.accountId==='fundedvip'&&event.kind==='agency_promotion'&&event.cluster==='devnet'&&typeof event.id==='string'&&/^[A-Za-z0-9:_./-]{1,240}$/.test(event.id),'Exact paid promotion outbox account/kind/identity required.');
 assert(typeof event.occurredAt==='string'&&Number.isSafeInteger(Date.parse(event.occurredAt))&&new Date(event.occurredAt).toISOString()===event.occurredAt,'Canonical paid promotion event time required.');
 assert(typeof event.text==='string'&&event.text.trim().length>0&&Buffer.byteLength(event.text)<=280&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(event.text),'Bounded paid promotion text required.');
 assert(!Object.hasOwn(event,'proofs')||event.proofs&&Object.getPrototypeOf(event.proofs)===Object.prototype,'Exact paid promotion proofs required.');
 assert(hex(m.eventHash)&&m.eventHash===hash(event),'Captured paid promotion event hash differs.');return m;
}
function decode(result,m){
 assert(Array.isArray(result?.rows)&&result.rows.length===1,'One immutable promotion outbox original required.');const row=data(result.rows[0]);exact(row,['account_id','event_id','payload','created_at']);
 assert(row.account_id===m.accountId&&row.event_id===m.event.id&&same(row.payload,m.event)&&hash(row.payload)===m.eventHash,'Immutable promotion outbox original content differs.');
 assert(typeof row.created_at==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(row.created_at)&&Number.isSafeInteger(Date.parse(row.created_at)),'Exact promotion outbox original timestamp required.');
 return freeze({accountId:row.account_id,eventId:row.event_id,event:row.payload,createdAt:row.created_at});
}
export function requirePromotionOutboxCommit(receipt,repository){
 const saved=receipts.get(receipt);assert(saved?.repository===repository,'Actual repository-owned promotion outbox commit receipt required.');saved.check();return freeze(structuredClone(saved.facts));
}
export function createPromotionOutboxRepository(options){
 const {pool,ensureReady,assertOwned,assertIsolation,onPoison}=exact(options,['pool','ensureReady','assertOwned','assertIsolation','onPoison']);
 assert(pool&&typeof pool.connect==='function'&&[ensureReady,assertOwned,assertIsolation,onPoison].every(value=>typeof value==='function'),'Actual promotion outbox factory dependencies required.');
 let repository,stopped=false,poisoned=false;const active=new Set(),poison=()=>{if(!poisoned){poisoned=true;onPoison();}};
 const check=()=>{assert(!stopped&&!poisoned,'Promotion outbox stopped or ownership uncertain/unavailable.');try{assertOwned();}catch(error){poison();throw error;}};
 const uncertain=()=>{poison();processLifecycle.recordFailure({group:'operation',name:'promotion-outbox-finalizer'});};
 async function insert(scope){
  // Invalid/caller-authored scopes fail before pool or schema access. This
  // snapshot is compared with the producer's private scope after each await.
  const m=material(scope,repository),checkScope=()=>{check();assert(same(material(scope,repository),m),'Promotion outbox insertion scope changed.');};checkScope();
  const preflight=async work=>{try{const value=await work();checkScope();return value;}catch(error){poison();throw error;}};
  await preflight(ensureReady);let client;try{client=await pool.connect();}catch(error){poison();throw error;}let began=false,committing=false;
  const query=async(...args)=>{const result=await client.query(...args);checkScope();return result;};
  const isolated=async()=>{const actual=await assertIsolation(client);assert(actual?.component==='app'&&actual.promotionOutbox===true,'Actual app isolation plus optional promotion outbox catalog/grant contract required.');checkScope();};
  const durable=async()=>{const r=(await query("SELECT current_setting('synchronous_commit') AS sync,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full")).rows?.[0];assert(r?.sync==='on'&&r.fsync==='on'&&r.full==='on','Durable promotion outbox storage required.');};
  const clock=async()=>{const result=await query(clockSQL),raw=result.rows?.[0]?.now_ms;assert(result.rows?.length===1&&typeof raw==='string'&&/^[1-9]\d*$/.test(raw)&&Number.isSafeInteger(Number(raw)),'Authoritative promotion outbox SQL clock required.');return Number(raw);};
  const observe=async()=>decode(await query(lookup,[m.accountId,m.event.id]),m);
  try{
   checkScope();await isolated();began=true;await query('BEGIN ISOLATION LEVEL READ COMMITTED');await durable();const before=await clock();
   const account=await query('SELECT account_id FROM public.x_post_accounts WHERE account_id=$1 LIMIT 2',[m.accountId]);
   assert(account.rows?.length===1&&same(account.rows[0],{account_id:m.accountId}),'Existing fixed promotion outbox account required.');
   const saved=await query(insertSQL,[m.accountId,m.event.id,JSON.stringify(m.event)]);assert(saved.rowCount===0||saved.rowCount===1,'One first-wins promotion insertion required.');
   const inserted=saved.rowCount===1;if(inserted)decode(saved,m);else assert(saved.rows?.length===0,'Conflicting insertion must return no replacement.');
   const expected=await observe();await durable();await isolated();checkScope();
   committing=true;const ack=await query('COMMIT');assert.equal(ack.command,'COMMIT','Promotion outbox COMMIT acknowledgement unavailable.');began=false;
   await isolated();const row=await observe(),databaseNow=await clock();assert(same(row,expected),'Promotion outbox original changed during committed readback.');
   assert(databaseNow>=before&&(!inserted||Date.parse(row.createdAt)>=before&&Date.parse(row.createdAt)<=databaseNow),'Promotion outbox SQL clock regressed or insertion time differs.');await isolated();checkScope();
   const facts=freeze({row,databaseNow,inserted,financialAdmission:false}),receipt=Object.freeze({});receipts.set(receipt,{repository,check,facts});return Object.freeze({row,receipt});
  }catch(error){poison();if(committing)uncertain();if(began)try{const ack=await client.query('ROLLBACK');if(ack.command!=='ROLLBACK')uncertain();}catch{uncertain();}throw error;}
  finally{try{client.release();}catch(error){uncertain();throw error;}}
 }
 repository=Object.freeze({insert:scope=>{const operation=trackProcessOperation('promotion-outbox-postgres',()=>insert(scope));active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;},
  stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});return repository;
}
