// Factory-private immutable native-created launch facts. This repository never
// grants source/signing permission and never publishes a registered launch.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {trackProcessOperation} from '../process-lifecycle.mjs';
import {requireLaunchSetupMutation} from '../devnet-generation-launch-setup.mjs';

const receipts=new WeakMap(),clone=value=>structuredClone(value),hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export function requireLaunchSetupCommit(receipt,repository){const saved=receipts.get(receipt);assert(saved?.repository===repository,'Actual private launch setup SQL receipt required.');return clone(saved.row);}
function scopeOf(value){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact launch setup SQL scope required.');const d=Object.getOwnPropertyDescriptors(value),keys=['mint','generationId','generationIdentityDigest'];
 assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&'value' in d[k]),'Exact launch setup SQL fields required.');
 const scope=Object.fromEntries(keys.map(k=>[k,d[k].value]));assert(typeof scope.mint==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(scope.mint)&&typeof scope.generationId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(scope.generationId)&&hex(scope.generationIdentityDigest),'Actual launch setup epoch/mint required.');return scope;
}
export function createLaunchSetupRepository({pool,ensureReady,assertOwned,assertIsolation,onPoison}){
 assert(pool&&[ensureReady,assertOwned,assertIsolation,onPoison].every(value=>typeof value==='function'),'Actual private launch setup repository factory required.');
 let stopped=false,poisoned=false,repository;const active=new Set(),poison=()=>{poisoned=true;onPoison();};
 const check=()=>{assert(!stopped&&!poisoned,'Launch setup ownership unavailable.');assertOwned();};
 const run=work=>{const operation=trackProcessOperation('launch-setup-postgres',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 async function transaction(value,work){
  const scope=scopeOf(value);if(work)requireLaunchSetupMutation(work);check();await ensureReady();check();const client=await pool.connect();let began=false,committing=false;
  const query=async(...args)=>{try{return await client.query(...args);}catch(error){poison();throw error;}};
  const isolated=async()=>{try{await assertIsolation(client);check();}catch(error){poison();throw error;}};
  const key=scope.generationIdentityDigest+':'+scope.mint;
  const readRow=async()=>{const row=(await query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='launchSetupSources' AND entity_key=$1",[key])).rows[0]?.payload||null;if(row)assert(row.mint===scope.mint&&row.binding.generationId===scope.generationId&&row.binding.generationIdentityDigest===scope.generationIdentityDigest,'Retained launch setup epoch/mint differs.');return row;};
  try{
   check();await isolated();check();await query(work?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');began=true;
   const durable=async()=>{const s=(await query("SELECT current_setting('synchronous_commit') AS sync,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full")).rows[0],safe=s?.sync==='on'&&s.fsync==='on'&&s.full==='on';if(!safe)poison();assert(safe,'Durable launch setup storage required.');};await durable();
   // The ordinary ledger uses the same lock, so first publication cannot race
   // the check that a newly inserted setup fact is still pre-publication.
   if(work)await query('SELECT pg_advisory_xact_lock(81730421)');
   const registry=(await query("SELECT payload FROM funded_private.generation_registry WHERE entity_key='active'")).rows[0]?.payload;
   assert(registry?.binding?.generationIdentityDigest===scope.generationIdentityDigest&&registry.binding.generation.generationId===scope.generationId,'Actual current launch setup epoch differs.');
   const before=await readRow();let expected=before;
   if(work){
    const databaseNow=Number((await query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now_ms')).rows[0].now_ms),output=work({row:clone(before),databaseNow});
    assert(output&&Object.getPrototypeOf(output)===Object.prototype&&Object.keys(output).join('|')==='row'&&!output.then,'Exact synchronous launch setup transition required.');expected=output.row;
    assert(expected?.version===1&&hex(expected.setupId)&&expected.mint===scope.mint&&expected.kind==='reward-vault'&&expected.stage==='native-created-setup-pending'&&expected.financialAdmission===false,'Exact setup-only native launch row required.');
    const g=registry.binding.generation;assert(same(expected.binding,{generationId:g.generationId,generationIdentityDigest:scope.generationIdentityDigest,genesisHash:g.genesisHash,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority}),'Launch setup immutable deployment differs.');
    if(before)assert(same(expected,before),'Retained launch setup cannot change.');else{
     const prep=(await query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='devnetGenerationLaunchPreparations' AND entity_key=$1",[scope.mint])).rows[0]?.payload;
     assert(prep?.id===expected.preparationId&&prep.binding.generationIdentityDigest===scope.generationIdentityDigest,'Actual original launch preparation required.');
     const published=(await query("SELECT EXISTS(SELECT 1 FROM public.state_entities WHERE bucket='launches' AND entity_key=$1) OR EXISTS(SELECT 1 FROM funded_private.sealed_entities WHERE bucket='devnetGenerationSources' AND entity_key=$2) AS present",[scope.mint,'protected-v3-launch:'+scope.mint])).rows[0]?.present;
     assert(published===false,'A completed managed source cannot create new setup provenance.');
     await query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',['launchSetupSources',key,JSON.stringify(expected)]);
    }
   }
   check();await durable();await isolated();check();committing=true;const ack=await query('COMMIT');assert.equal(ack.command,'COMMIT','Launch setup COMMIT acknowledgement unavailable.');began=false;
   check();await isolated();check();const row=work?await readRow():expected;assert(same(row,expected),'Launch setup committed readback differs.');
   const receipt=Object.freeze({});receipts.set(receipt,{repository,row:clone(row)});return{row:clone(row),receipt};
  }catch(error){if(committing)poison();if(began)await client.query('ROLLBACK').catch(poison);throw error;}finally{client.release();}
 }
 repository=Object.freeze({read:value=>run(()=>transaction(value)),transact(value,work){try{requireLaunchSetupMutation(work);}catch(error){return Promise.reject(error);}return run(()=>transaction(value,work));},stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});return repository;
}
