// Actual private factory storage. Only fixed producer transition proofs write.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {trackProcessOperation,processLifecycle} from '../process-lifecycle.mjs';
import {requireCustodyPreparationMutation} from '../custody-preparation-producer.mjs';
import {requireCustodyPairedWalletMutation} from '../custody-paired-wallet-preparation.mjs';
function mutationKind(work){try{return requireCustodyPreparationMutation(work);}catch{return requireCustodyPairedWalletMutation(work);}}
const receipts=new WeakMap(),clone=value=>structuredClone(value);
export function requireCustodyPreparationCommit(receipt,repository){const saved=receipts.get(receipt);assert(saved?.repository===repository,'Actual private preparation commit/readback required.');return clone(saved.snapshot);}
function scopeOf(value){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact private preparation scope required.');const d=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(d).every(k=>['preparationId','aliasKeys'].includes(k)&&d[k].enumerable&&'value' in d[k]),'Exact private preparation scope fields required.');
 const preparationId=d.preparationId?.value,aliasKeys=d.aliasKeys?.value??[];
 assert(typeof preparationId==='string'&&/^[a-f0-9]{64}$/.test(preparationId)&&Array.isArray(aliasKeys)&&aliasKeys.length<=16&&aliasKeys.every(k=>typeof k==='string'&&k.length>0&&k.length<=1024),'Bounded private preparation identity required.');
 return{preparationId,aliasKeys:[...new Set(aliasKeys)].sort()};
}
export function createCustodyPreparationRepository({pool,ensureReady,assertOwned,assertArchiveOwned,assertIsolation,onPoison}){
 assert(pool&&[ensureReady,assertOwned,assertArchiveOwned,assertIsolation,onPoison].every(value=>typeof value==='function'),'Actual private preparation repository factory required.');
 let poisoned=false,stopped=false,repository;const active=new Set(),poison=()=>{poisoned=true;onPoison();};
 const check=archive=>{if(archive)assertArchiveOwned();else{assert(!poisoned&&!stopped,'Private preparation ownership unavailable.');assertOwned();}};
 const run=(work,archive)=>{const operation=trackProcessOperation('custody-preparation-postgres',async()=>{check(archive);return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 async function transaction(value,work){
  const kind=work?mutationKind(work):null,archive=kind==='wallet-archive',scope=scopeOf(value);check(archive);await ensureReady();check(archive);
  const client=await pool.connect();let began=false,committing=false;
  const query=async(...args)=>{try{return await client.query(...args);}catch(error){poison();throw error;}};
  const isolated=async()=>{try{await assertIsolation(client,{archiveOnly:archive});}catch(error){poison();throw error;}};
  async function snapshot(){
   const aliases=scope.aliasKeys.length?(await query("SELECT entity_key,payload FROM funded_private.sealed_entities WHERE bucket='custodyPreparationAliases' AND entity_key=ANY($1::text[]) ORDER BY entity_key",[scope.aliasKeys])).rows:[];
   const ids=new Set(aliases.map(r=>r.payload.preparationId));assert(ids.size<=1,'Preparation economic aliases disagree.');
   const preparationId=ids.size?[...ids][0]:scope.preparationId;assert(typeof preparationId==='string'&&/^[a-f0-9]{64}$/.test(preparationId));
   const row=(await query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='custodyPreparations' AND entity_key=$1",[preparationId])).rows[0]?.payload||null;
   if(row)assert.equal(row.preparationId,preparationId,'Stored preparation identity differs.');else assert(!aliases.length,'Preparation alias has no retained original.');
   const partials=(await query("SELECT entity_key,payload FROM funded_private.sealed_entities WHERE bucket='custodyWalletPartials' AND entity_key LIKE $1 ORDER BY entity_key",[preparationId+':%'])).rows.map(r=>r.payload);
   return{row,aliases:aliases.map(r=>({key:r.entity_key,...r.payload})),partials,preparationId};
  }
  const insert=(bucket,key,payload)=>query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',[bucket,key,JSON.stringify(payload)]);
  try{
   check(archive);await isolated();check(archive);await query(work?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');began=true;
   const settings=(await query("SELECT current_setting('synchronous_commit') AS sync,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full")).rows[0];assert(settings?.sync==='on'&&settings.fsync==='on'&&settings.full==='on','Durable private preparations required.');
   if(work)await query('SELECT pg_catalog.pg_advisory_xact_lock(8249814351::bigint)');
   const before=await snapshot();let expected;
   if(work){
    const databaseNow=Number((await query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now_ms')).rows[0].now_ms),output=await work({...clone(before),databaseNow});
    assert(output&&Object.getPrototypeOf(output)===Object.prototype&&Object.keys(output).every(k=>['row','partial'].includes(k)),'Exact private preparation transition result required.');
    if(kind==='prepare'){
     const row=output.row;assert(row&&row.preparationId===before.preparationId,'Fixed preparation transition identity differs.');
     if(before.row)assert(same(row,before.row),'Retained preparation cannot change.');else await insert('custodyPreparations',before.preparationId,row);
     for(const key of scope.aliasKeys)if(!before.aliases.some(a=>a.key===key))await insert('custodyPreparationAliases',key,{preparationId:before.preparationId});
    }else{
     assert(kind==='wallet-archive'&&before.row&&same(output.row,before.row)&&output.partial,'Exact retained preparation wallet archive required.');
     const partial=output.partial;assert(partial.preparationId===before.preparationId&&typeof partial.publicKey==='string','Wallet partial identity differs.');
     const prior=before.partials.find(p=>p.publicKey===partial.publicKey);if(prior)assert(same(prior,partial),'Retained wallet partial cannot change.');else await insert('custodyWalletPartials',before.preparationId+':'+partial.publicKey,partial);
    }
    expected=await snapshot();
   }else expected=before;
   check(archive);await isolated();check(archive);committing=true;const ack=await query('COMMIT');assert.equal(ack.command,'COMMIT','Preparation COMMIT acknowledgement unavailable.');began=false;
   check(archive);await isolated();check(archive);const readback=work?await snapshot():expected;
   assert(same(readback.row,expected.row)&&same(readback.aliases,expected.aliases)&&readback.preparationId===expected.preparationId&&expected.partials.every(partial=>readback.partials.some(retained=>same(retained,partial))),'Private preparation committed readback differs.');
   const receipt=Object.freeze({});receipts.set(receipt,{repository,snapshot:readback});return{...clone(readback),receipt};
  }catch(error){
   const uncertain=()=>{poison();processLifecycle.recordFailure({group:'operation',name:'custody-preparation-finalizer'});};
   if(committing)uncertain();if(began){try{const ack=await client.query('ROLLBACK');if(ack.command!=='ROLLBACK')uncertain();}catch{uncertain();}}throw error;
  }finally{client.release();}
 }
 repository=Object.freeze({read:value=>run(()=>transaction(value),false),transact(value,work){let kind;try{kind=mutationKind(work);}catch(error){return Promise.reject(error);}return run(()=>transaction(value,work),kind==='wallet-archive');},stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});return repository;
}
