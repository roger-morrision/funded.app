import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../server/postgres/agency-delivery-outbox.mjs';

const scope={eventId:'agency:offline-mint:0:0',accountId:'fundedvip'};
const record=()=>({account_id:'fundedvip',event_id:scope.eventId,payload:{id:scope.eventId,kind:'agency_promotion',
 cluster:'devnet',text:'Exact durable public promotion'},status:'posted',result:{id:'123456',url:'https://x.com/i/web/status/123456'}});

// Recording clients exercise repository logic only. They do not establish an
// actual PostgreSQL owner, server identity, TLS connection or provider receipt.
function fixture() {
 const f={queries:[],owned:true,poisons:0,ready:0,isolations:0,released:0,row:record(),clock:['1760000000000','1760000000005'],
  committed:false,commitAck:'COMMIT',rollbackAck:'ROLLBACK'};
 const client={query:async(text,values)=>{
  f.queries.push({text,values:structuredClone(values)});await f.beforeQuery?.(text);
  if(text.startsWith('BEGIN'))return{command:'BEGIN'};
  if(text==='COMMIT'){if(f.commitError)throw Error('SYNTHETIC COMMIT ACK LOST');f.committed=true;return{command:f.commitAck};}
  if(text==='ROLLBACK'){if(f.rollbackError)throw Error('SYNTHETIC ROLLBACK ACK LOST');return{command:f.rollbackAck};}
  if(text.includes('current_setting'))return{rows:[{sync:'on',fsync:'on',full:'on'}]};
  if(text.includes('clock_timestamp'))return{rows:[{now_ms:f.clock.shift()}]};
  if(text.includes('public.x_post_outbox'))return{rows:structuredClone(f.rows??(f.row===null?[]:[f.committed&&f.afterRow!==undefined?f.afterRow:f.row]))};
  throw Error('Unexpected SQL '+text);
 },release:()=>{f.released++;if(f.releaseError)throw Error('SYNTHETIC RELEASE FAILURE');}};
 f.repository=api.createAgencyDeliveryOutboxRepository({pool:{connect:async()=>client},
  ensureReady:async()=>{f.ready++;},assertOwned:()=>assert(f.owned,'Actual owned repository required.'),
  assertIsolation:async actual=>{assert.equal(actual,client);f.isolations++;await f.isolationCheck?.();},onPoison:()=>{f.poisons++;}});
 return f;
}

test('agency outbox snapshots use only the owned readonly schema-qualified pool and return an immutable clock-bound receipt',async()=>{
 const f=fixture(),read=await f.repository.read(scope),snapshot=api.requireAgencyDeliveryOutboxSnapshot(read.receipt,f.repository);
 assert.deepEqual(read.row,{event:record().payload,status:'posted',result:record().result});
 assert.deepEqual(snapshot,{row:read.row,databaseNow:1760000000005});
 assert(Object.isFrozen(read)&&Object.isFrozen(read.row)&&Object.isFrozen(read.row.event)&&Object.isFrozen(snapshot));
 assert.throws(()=>{read.row.event.text='changed';});assert.throws(()=>{snapshot.row.result.id='other';});
 assert.equal(f.ready,1);assert(f.isolations>=3);assert.equal(f.released,1);
 assert(f.queries.some(query=>query.text==='BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
 assert.equal(f.queries.filter(query=>query.text==='COMMIT').length,1);
 const lookups=f.queries.filter(query=>query.text.includes('public.x_post_outbox'));
 assert.equal(lookups.length,2);assert(lookups.every(query=>query.text==='SELECT account_id,event_id,payload,status,result FROM public.x_post_outbox WHERE account_id=$1 AND event_id=$2 LIMIT 2'));
 assert(lookups.every(query=>JSON.stringify(query.values)==='["fundedvip","agency:offline-mint:0:0"]'));
 assert(!f.queries.some(query=>/INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|GRANT|SET ROLE/.test(query.text)));
 assert.equal(f.poisons,0);
});

test('agency outbox receipts refuse copied and cross-repository labels and preserve authenticated absence',async()=>{
 const f=fixture(),other=fixture(),read=await f.repository.read(scope);
 assert.throws(()=>api.requireAgencyDeliveryOutboxSnapshot({},f.repository),/actual|snapshot|receipt/i);
 assert.throws(()=>api.requireAgencyDeliveryOutboxSnapshot(read.receipt,other.repository),/actual|snapshot|receipt/i);
 f.row=null;f.committed=false;f.clock=['1760000000010','1760000000015'];
 const absent=await f.repository.read(scope);assert.equal(absent.row,null);
 assert.deepEqual(api.requireAgencyDeliveryOutboxSnapshot(absent.receipt,f.repository),{row:null,databaseNow:1760000000015});
});

test('agency outbox read rejects nonfixed accounts alternate fields and accessors before SQL effects',async()=>{
 for(const input of [{...scope,accountId:'other'}, {...scope,eventId:'x'.repeat(241)}, {...scope,eventId:'invalid?query'},
  {...scope,pool:{}}, {...scope,query:'SELECT private'}]) {
  const f=fixture();await assert.rejects(f.repository.read(input));assert.equal(f.ready,0);assert.equal(f.queries.length,0);
 }
 const f=fixture();let touched=0;const input={...scope};Object.defineProperty(input,'eventId',{enumerable:true,get(){touched++;throw Error('GETTER');}});
 await assert.rejects(f.repository.read(input));assert.equal(touched,0);assert.equal(f.ready,0);
});

test('agency outbox refuses wrong identities duplicate rows oversized data and invalid SQL clocks without issuing receipts',async()=>{
 for(const fault of ['account','event','payload','duplicate','oversized','clock','clock-regression']) {
  const f=fixture();
  if(fault==='account')f.row.account_id='other';if(fault==='event')f.row.event_id='other';
  if(fault==='payload')f.row.payload.id='other';if(fault==='duplicate')f.rows=[record(),record()];
  if(fault==='oversized')f.row.payload.text='x'.repeat(32769);
  if(fault==='clock')f.clock=['not-a-clock'];if(fault==='clock-regression')f.clock=['1760000000010','1760000000005'];
  await assert.rejects(f.repository.read(scope));assert.equal(f.released,1);assert.equal(f.poisons,1);
  await assert.rejects(f.repository.read(scope),/unavailable|uncertain|poison|stopped/i);
 }
});

test('agency outbox rechecks the exact row after COMMIT and refuses changed or removed originals',async()=>{
 for(const fault of ['changed','removed']) {
  const f=fixture();f.afterRow=fault==='changed'?{...record(),result:{id:'654321',url:'https://x.com/i/web/status/654321'}}:null;
  if(fault==='removed')f.beforeQuery=text=>{if(f.committed&&text.includes('public.x_post_outbox'))f.row=null;};
  await assert.rejects(f.repository.read(scope),/readback|changed|original|row/i);
  assert.equal(f.poisons,1);assert.equal(f.released,1);
 }
});

test('agency outbox poisons uncertain finalizers and permission absence instead of returning a snapshot',async()=>{
 for(const fault of ['commit-error','commit-ack','rollback-ack','permission','release']) {
  const f=fixture();
  if(fault==='commit-error')f.commitError=true;if(fault==='commit-ack')f.commitAck='ROLLBACK';
  if(fault==='rollback-ack'){f.rollbackAck='COMMIT';f.beforeQuery=text=>{if(text.includes('public.x_post_outbox'))throw Error('READ FAILURE');};}
  if(fault==='permission')f.beforeQuery=text=>{if(text.includes('public.x_post_outbox'))throw Error('permission denied');};
  if(fault==='release')f.releaseError=true;
  await assert.rejects(f.repository.read(scope));assert.equal(f.poisons,1);assert.equal(f.released,1);
  await assert.rejects(f.repository.read(scope),/unavailable|uncertain|poison|stopped/i);
 }
});

test('agency outbox owner and isolation changes invalidate reads and previously issued receipts',async()=>{
 const f=fixture(),read=await f.repository.read(scope);f.owned=false;
 assert.throws(()=>api.requireAgencyDeliveryOutboxSnapshot(read.receipt,f.repository),/owner|owned/i);
 const changed=fixture();changed.isolationCheck=()=>{if(changed.isolations===2)throw Error('Wrong SQL role or server.');};
 await assert.rejects(changed.repository.read(scope),/role|server/);assert.equal(changed.poisons,1);
 const stopped=fixture(),observed=await stopped.repository.read(scope);stopped.repository.stop();await stopped.repository.drain();
 assert.throws(()=>api.requireAgencyDeliveryOutboxSnapshot(observed.receipt,stopped.repository),/unavailable|stopped/i);
 await assert.rejects(stopped.repository.read(scope),/unavailable|stopped/i);
});
