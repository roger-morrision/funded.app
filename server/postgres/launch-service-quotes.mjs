// Private immutable quotes. Only the actual primary factory owns this repository.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {trackProcessOperation,processLifecycle} from '../process-lifecycle.mjs';
import {requireLaunchServiceQuoteMutation} from '../custody-launch-service-quote.mjs';
const receipts=new WeakMap(),clone=value=>structuredClone(value),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function requireLaunchServiceQuoteCommit(receipt,repository){const saved=receipts.get(receipt);assert(saved?.repository===repository,'Actual private launch service quote SQL receipt required.');return clone(saved.row);}
export function requireLaunchServiceQuoteSnapshot(receipt,repository){const saved=receipts.get(receipt);assert(saved?.repository===repository&&Number.isSafeInteger(saved.databaseNow)&&saved.databaseNow>0,'Actual private launch service quote clock receipt required.');return clone({row:saved.row,databaseNow:saved.databaseNow});}
function scopeOf(value,issue){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact launch service quote SQL scope required.');const keys=['quoteId','generationId','generationIdentityDigest',...(issue?['nonce']:[])],d=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&'value'in d[k]),'Exact launch service quote SQL fields required.');const s=Object.fromEntries(keys.map(k=>[k,d[k].value]));
 assert(typeof s.generationId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(s.generationId)&&hex(s.generationIdentityDigest),'Actual launch service quote epoch required.');
 assert(issue?s.quoteId===null&&typeof s.nonce==='string'&&/^[a-f0-9]{16}$/.test(s.nonce):typeof s.quoteId==='string'&&/^launch_service_\d+_[a-f0-9]{16}$/.test(s.quoteId),'Exact private launch service quote ID required.');return s;
}
export function createLaunchServiceQuoteRepository({pool,ensureReady,assertOwned,assertIsolation,onPoison}){
 assert(pool&&[ensureReady,assertOwned,assertIsolation,onPoison].every(v=>typeof v==='function'),'Actual private launch service quote repository factory required.');
 let stopped=false,poisoned=false,repository;const active=new Set(),poison=()=>{poisoned=true;onPoison();},check=()=>{assert(!stopped&&!poisoned,'Launch service quote ownership unavailable.');assertOwned();};
 const run=work=>{const operation=trackProcessOperation('launch-service-quote-postgres',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 async function transaction(value,work){
  const s=scopeOf(value,Boolean(work));if(work)requireLaunchServiceQuoteMutation(work);check();await ensureReady();check();const client=await pool.connect();let began=false,committing=false;
  const query=async(...args)=>{try{return await client.query(...args);}catch(e){poison();throw e;}};
  const isolated=async()=>{try{await assertIsolation(client);check();}catch(e){poison();throw e;}};
  const durable=async()=>{const r=(await query("SELECT current_setting('synchronous_commit') AS sync,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full")).rows[0];if(r?.sync!=='on'||r.fsync!=='on'||r.full!=='on'){poison();throw Error('Durable launch service quote storage required.');}};
  let quoteId=s.quoteId;
  const read=async()=>{const r=(await query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='launchSetupServiceQuotes' AND entity_key=$1",[s.generationIdentityDigest+':'+quoteId])).rows[0]?.payload||null;if(r)assert(r.id===quoteId&&r.binding.generationId===s.generationId&&r.binding.generationIdentityDigest===s.generationIdentityDigest,'Retained launch service quote epoch differs.');return r;};
  try{
   check();await isolated();await query(work?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');began=true;await durable();if(work)await query('SELECT pg_advisory_xact_lock(81730421)');
   const registry=(await query("SELECT payload FROM funded_private.generation_registry WHERE entity_key='active'")).rows[0]?.payload;assert(registry?.binding?.generationIdentityDigest===s.generationIdentityDigest&&registry.binding.generation.generationId===s.generationId,'Actual current launch service quote epoch differs.');
   let expected;
   if(work){
    const databaseNow=Number((await query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now_ms')).rows[0].now_ms);assert(Number.isSafeInteger(databaseNow)&&databaseNow>0);quoteId=`launch_service_${databaseNow}_${s.nonce}`;
    const output=work({databaseNow,quoteId});assert(output&&Object.getPrototypeOf(output)===Object.prototype&&Object.keys(output).join('|')==='row'&&!output.then,'Exact synchronous launch quote transition required.');expected=output.row;
    assert(expected?.version===1&&expected.id===quoteId&&expected.kind==='standard-v3-launch-setup'&&expected.cluster==='devnet'&&hex(expected.policyHash)&&hex(expected.servicePolicySha256),'Exact private launch service quote required.');
    const g=registry.binding.generation;assert(same(expected.binding,{generationId:g.generationId,generationIdentityDigest:s.generationIdentityDigest,genesisHash:g.genesisHash,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority}),'Launch service quote immutable deployment differs.');
    assert(expected.createdAt===new Date(databaseNow).toISOString()&&expected.expiresAt===new Date(databaseNow+600000).toISOString(),'Private launch service quote DB window differs.');
    assert.equal(await read(),null,'Retained launch service quote cannot be replaced.');await query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',['launchSetupServiceQuotes',s.generationIdentityDigest+':'+quoteId,JSON.stringify(expected)]);
   }else expected=await read();
   const databaseNow=Number((await query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now_ms')).rows[0].now_ms);assert(Number.isSafeInteger(databaseNow)&&databaseNow>0,'Authoritative launch service clock required.');
   check();await durable();await isolated();check();committing=true;const ack=await query('COMMIT');assert.equal(ack.command,'COMMIT','Launch service quote COMMIT acknowledgement unavailable.');began=false;check();await isolated();check();const row=work?await read():expected;assert(same(row,expected),'Launch service quote committed readback differs.');
   const receipt=Object.freeze({});receipts.set(receipt,{repository,row:clone(row),databaseNow});return{row:clone(row),receipt};
  }catch(e){
   const uncertain=()=>{poison();processLifecycle.recordFailure({group:'operation',name:'launch-service-quote-finalizer'});};
   if(committing)uncertain();if(began){try{const ack=await client.query('ROLLBACK');if(ack.command!=='ROLLBACK')uncertain();}catch{uncertain();}}throw e;
  }finally{client.release();}
 }
 repository=Object.freeze({read:value=>run(()=>transaction(value)),issue(value,work){try{requireLaunchServiceQuoteMutation(work);}catch(e){return Promise.reject(e);}return run(()=>transaction(value,work));},stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});return repository;
}
