// Recording SQL/owner capabilities only. These portable tests qualify neither
// a real factory-owned app pool nor actual PostgreSQL privileges or X posting.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {allocationAuditHash as hash} from '../server/allocation-audit-hash.mjs';
const now=Date.parse('2026-12-15T00:00:00.000Z'),created='2026-12-15T00:00:00.000123Z';
const event=()=>({id:'devnet:agency_promotion:'+'a'.repeat(64),kind:'agency_promotion',cluster:'devnet',occurredAt:'2026-12-15T00:00:00.000Z',text:'Synthetic paid promotion queued for review.',proofs:{sourceHash:'b'.repeat(64)}});
async function recording(t){
 const state={scope:Object.freeze({}),repository:null,valid:true,owned:true,isolated:true,promotionContract:true,poisoned:0,ready:0,connects:0,releases:0,queries:[],account:true,row:null,clock:now,commit:'COMMIT',rollback:'ROLLBACK',fault:null,failQuery:null,failRelease:false,material:{accountId:'fundedvip',event:event()}};state.material.eventHash=hash(state.material.event);
 const controlURL='data:text/javascript,'+encodeURIComponent('export const state={};')+'#'+crypto.randomUUID(),control=await import(controlURL);Object.assign(control.state,state);const s=control.state;
 const guard='data:text/javascript,'+encodeURIComponent(`import assert from 'node:assert/strict';import{state as s}from ${JSON.stringify(controlURL)};export function requirePromotionOutboxInsertion(scope,pins){assert(s.valid&&scope===s.scope&&pins.repository===s.repository,'Actual recording producer insertion scope required');return s.material;}`),
  url=new URL('../server/postgres/promotion-outbox.mjs?recording='+crypto.randomUUID(),import.meta.url).href,
  hook=registerHooks({resolve(specifier,parent,next){return parent.parentURL===url&&specifier==='../custody-promotion-outbox-producer.mjs'?{url:guard,shortCircuit:true}:next(specifier,parent);}});
 let api;try{api=await import(url).catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});}finally{hook.deregister();}
 assert.equal(typeof api.createPromotionOutboxRepository,'function');assert.equal(typeof api.requirePromotionOutboxCommit,'function');
 const client={async query(sql,values){s.queries.push({sql,values:structuredClone(values)});if(s.failQuery?.(sql))throw Object.assign(Error('Recording SQL refused'),{code:'42501'});let result;
  if(sql==='BEGIN ISOLATION LEVEL READ COMMITTED')result={command:'BEGIN',rows:[]};
  else if(sql==='COMMIT')result={command:s.commit,rows:[]};else if(sql==='ROLLBACK')result={command:s.rollback,rows:[]};
  else if(sql.includes("current_setting('synchronous_commit')"))result={rows:[{sync:'on',fsync:'on',full:'on'}]};
  else if(sql.includes('clock_timestamp())*1000'))result={rows:[{now_ms:String(s.clock++)}]};
  else if(sql.includes('FROM public.x_post_accounts'))result={rows:s.account?[{account_id:'fundedvip'}]:[]};
  else if(sql.startsWith('INSERT INTO public.x_post_outbox')){if(!s.row){s.row={account_id:values[0],event_id:values[1],payload:JSON.parse(values[2]),created_at:created};result={rowCount:1,rows:[structuredClone(s.row)]};}else result={rowCount:0,rows:[]};}
  else if(sql.includes('FROM public.x_post_outbox'))result={rows:s.row?[structuredClone(s.row)]:[]};else assert.fail('Unexpected repository SQL: '+sql);
  if(s.fault)await s.fault(sql);return result;
 },release(){s.releases++;if(s.failRelease)throw Error('Recording release uncertainty');}};
 const options={pool:{async connect(){s.connects++;if(s.fault)await s.fault('connect');return client;}},ensureReady:async()=>{s.ready++;if(s.fault)await s.fault('ready');},assertOwned(){assert(s.owned,'Actual recording app owner required');},assertIsolation:async value=>{assert.equal(value,client);assert(s.isolated,'Recording isolation refused');if(s.fault)await s.fault('isolation');return{component:'app',...(s.promotionContract?{promotionOutbox:true}:{})};},onPoison(){s.poisoned++;}};
 const repository=api.createPromotionOutboxRepository(options);s.repository=repository;t.after(async()=>{repository.stop();await repository.drain();});return{api,state:s,repository,options,client};
}

test('recording promotion outbox refuses raw copied scopes and getters before any SQL or pool access',async t=>{
 const f=await recording(t);let reads=0;const accessor={};Object.defineProperty(accessor,'event',{enumerable:true,get(){reads++;throw Error('scope getter');}});
 for(const scope of [{},structuredClone(f.state.scope),accessor])await assert.rejects(f.repository.insert(scope),/scope/i);
 assert.equal(reads,0);assert.equal(f.state.ready,0);assert.equal(f.state.connects,0);assert.equal(f.state.queries.length,0);
});
test('recording promotion outbox inserts exact immutable pending material and returns only acknowledged owned readback facts',async t=>{
 const f=await recording(t),saved=await f.repository.insert(f.state.scope),facts=f.api.requirePromotionOutboxCommit(saved.receipt,f.repository);
 assert.equal(facts.row.accountId,'fundedvip');assert.equal(facts.row.eventId,f.state.material.event.id);assert.deepEqual(facts.row.event,f.state.material.event);assert.equal(facts.row.createdAt,created);assert.equal(facts.inserted,true);assert.equal(facts.financialAdmission,false);assert(facts.databaseNow>=now);
 assert(Object.isFrozen(facts)&&Object.isFrozen(facts.row.event));assert.notEqual(f.api.requirePromotionOutboxCommit(saved.receipt,f.repository),facts);
 assert.throws(()=>f.api.requirePromotionOutboxCommit({...saved.receipt},f.repository),/receipt/i);assert.throws(()=>f.api.requirePromotionOutboxCommit(saved.receipt,{}),/receipt/i);
 assert.equal(f.state.releases,1);assert.equal(f.state.poisoned,0);assert(f.state.queries.find(q=>q.sql==='COMMIT'));assert.deepEqual(Object.keys(f.repository).sort(),['drain','insert','stop']);
 for(const q of f.state.queries)assert(!/\b(?:UPDATE|DELETE|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE|SET|FOR UPDATE|FOR SHARE)\b/.test(q.sql),'No broader SQL privilege may be exercised.');
 const insert=f.state.queries.find(q=>q.sql.startsWith('INSERT INTO public.x_post_outbox'));assert.match(insert.sql,/\(account_id,event_id,payload,created_at\)/);assert.match(insert.sql,/ON CONFLICT\(account_id,event_id\) DO NOTHING/);assert(!/status|result|review|claim/.test(insert.sql));
});
test('recording promotion outbox exact replay preserves first content timestamp and does not update a worker status',async t=>{
 const f=await recording(t),first=await f.repository.insert(f.state.scope),expected=structuredClone(f.state.row),again=await f.repository.insert(f.state.scope);
 assert.deepEqual(f.state.row,expected);assert.equal(f.api.requirePromotionOutboxCommit(again.receipt,f.repository).inserted,false);assert.deepEqual(f.api.requirePromotionOutboxCommit(first.receipt,f.repository).row,f.api.requirePromotionOutboxCommit(again.receipt,f.repository).row);
});
test('recording promotion outbox first-wins rejects conflicting immutable payload without replacement',async t=>{
 const f=await recording(t);f.state.row={account_id:'fundedvip',event_id:f.state.material.event.id,payload:{...f.state.material.event,text:'Different retained content.'},created_at:created};const old=structuredClone(f.state.row);
 await assert.rejects(f.repository.insert(f.state.scope),/immutable|original|content/i);assert.deepEqual(f.state.row,old);assert.equal(f.state.poisoned,1);
});
test('recording promotion outbox bounds exact paid events and refuses bad hashes accessors payout and unknown kinds before SQL',async t=>{
 for(const fault of ['hash','kind','payout','cluster','text','hidden','accessor','huge']){const f=await recording(t);let reads=0;
  if(fault==='hash')f.state.material.eventHash='f'.repeat(64);if(fault==='kind')f.state.material.event.kind='launch';if(fault==='payout')f.state.material.event.payout={amount:'1'};
  if(fault==='cluster')f.state.material.event.cluster='mainnet-beta';if(fault==='text')f.state.material.event.text='a'.repeat(281);
  if(fault==='hidden')Object.defineProperty(f.state.material.event,'hidden',{value:true});if(fault==='accessor')Object.defineProperty(f.state.material.event,'text',{enumerable:true,get(){reads++;throw Error('event getter');}});
  if(fault==='huge')f.state.material.event.proofs={large:'x'.repeat(32769)};
  if(!['hash','accessor','hidden'].includes(fault))f.state.material.eventHash=hash(f.state.material.event);
  await assert.rejects(f.repository.insert(f.state.scope),undefined,fault);assert.equal(reads,0);assert.equal(f.state.connects,0);assert.equal(f.state.queries.length,0);
 }
});
test('recording promotion outbox missing account privilege or optional catalog contract fails closed',async t=>{
 for(const fault of ['account','permission','schema','generic-contract']){const f=await recording(t);
  if(fault==='account')f.state.account=false;if(fault==='permission')f.state.failQuery=sql=>sql.startsWith('INSERT');if(fault==='schema')f.state.isolated=false;if(fault==='generic-contract')f.state.promotionContract=false;
  await assert.rejects(f.repository.insert(f.state.scope));assert.equal(f.state.poisoned,1);assert(!f.state.queries.some(q=>q.sql==='COMMIT'));if(fault==='account')assert(!f.state.queries.some(q=>q.sql.startsWith('INSERT')));
 }
});
test('recording promotion outbox rechecks producer owner and isolation across every asynchronous boundary',async t=>{
 for(const boundary of ['ready','connect','isolation','BEGIN ISOLATION LEVEL READ COMMITTED','FROM public.x_post_accounts','INSERT INTO public.x_post_outbox']){const f=await recording(t);let done=false;
  f.state.fault=async sql=>{if(!done&&sql.includes(boundary)){done=true;f.state.valid=false;}};
  await assert.rejects(f.repository.insert(f.state.scope),/scope|ownership|unavailable/i);assert(!f.state.queries.some(q=>q.sql==='COMMIT'),boundary);
 }
 const f=await recording(t);f.state.fault=async sql=>{if(sql.includes('INSERT INTO'))f.state.owned=false;};await assert.rejects(f.repository.insert(f.state.scope),/owner/i);
});
test('recording promotion outbox releases an acquired client when its insertion scope changes during pool acquisition',async t=>{
 const f=await recording(t);f.state.fault=async boundary=>{if(boundary==='connect')f.state.valid=false;};
 await assert.rejects(f.repository.insert(f.state.scope),/scope/i);assert.equal(f.state.connects,1);assert.equal(f.state.releases,1);assert.equal(f.state.queries.length,0);assert.equal(f.state.poisoned,1);
});
test('recording promotion outbox unconfirmed commit rollback or release poisons prior receipts and never retries',async t=>{
 for(const fault of ['commit-ack','commit-error','rollback','release']){const f=await recording(t),first=await f.repository.insert(f.state.scope),before=f.state.connects;
  if(fault==='commit-ack')f.state.commit='UNKNOWN';if(fault==='commit-error')f.state.failQuery=sql=>sql==='COMMIT';if(fault==='release')f.state.failRelease=true;
  if(fault==='rollback'){f.state.rollback='UNKNOWN';f.state.failQuery=sql=>sql.includes('FROM public.x_post_accounts');}
  await assert.rejects(f.repository.insert(f.state.scope));assert.equal(f.state.connects,before+1);assert.throws(()=>f.api.requirePromotionOutboxCommit(first.receipt,f.repository),/unavailable|uncertain|stopped/i);
  await assert.rejects(f.repository.insert(f.state.scope),/unavailable|uncertain|stopped/i);assert.equal(f.state.connects,before+1);
 }
});
test('recording promotion outbox refuses postcommit row changes or SQL clock regression and invalidates receipts on stop',async t=>{
 for(const fault of ['row','clock']){const f=await recording(t);f.state.fault=async sql=>{if(sql==='COMMIT'){if(fault==='row')f.state.row.payload.text='Changed after COMMIT';else f.state.clock=1;}};await assert.rejects(f.repository.insert(f.state.scope),/readback|clock|original/i);assert.equal(f.state.poisoned,1);}
 const f=await recording(t),saved=await f.repository.insert(f.state.scope);f.repository.stop();await f.repository.drain();assert.throws(()=>f.api.requirePromotionOutboxCommit(saved.receipt,f.repository),/stopped|unavailable/i);
});
