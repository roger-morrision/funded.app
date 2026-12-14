// App-purpose resident client. The app owns a sanitized SQL reader and sends
// reservation IDs only; it cannot archive or retrieve custody contributions.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {requirePostgresStoreIdentity,requireOwnedCustodyHistoryReader} from './postgres-store.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
const clients=new WeakMap();
function exact(value,keys){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact custody client input required.');
 const d=Object.getOwnPropertyDescriptors(value);assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&'value' in d[k]),'Exact custody client fields required.');
 return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
const pending=record=>Object.assign(new Error('Exact resident custody status is pending recovery; no retry was requested.'),{status:503,code:'CUSTODY_RESIDENT_ORIGINAL_PENDING',originalOnly:true,...(record?{record}: {})});
export function requireOwnedCustodyResidentClient(client,{store,generation}={}){
 const saved=clients.get(client);assert(saved,'Actual owned custody resident client required.');const identity=requirePostgresStoreIdentity(saved.store);requireDevnetGenerationAdmission(saved.generation);assert.equal(requireOwnedCustodyHistoryReader(saved.store),saved.history);
 if(store)assert.equal(requirePostgresStoreIdentity(store),identity,'Custody resident client store differs.');if(generation)assert.equal(generation,saved.generation,'Custody resident client generation differs.');return client;
}
export function createCustodyResidentClient(options){
 const {store,generation}=exact(options,['store','generation']),identity=requirePostgresStoreIdentity(store),owned=requireDevnetGenerationAdmission(generation),history=requireOwnedCustodyHistoryReader(store);
 generation.assertStoreBindings({store});assert.equal(requirePostgresStoreIdentity(owned.store),identity);const g=owned.policy.generation,env=owned.context.env,active=new Set();let stopped=false;
 const check=()=>{assert(!stopped,'Resident client admission stopped.');assert.equal(requirePostgresStoreIdentity(store),identity);assert.equal(requireOwnedCustodyHistoryReader(store),history);generation.assertStoreBindings({store});};
 const run=work=>{const operation=trackProcessOperation('custody-resident-client',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 function scope(value){const input=exact(value,['reservationId']);assert(typeof input.reservationId==='string'&&/^[a-f0-9]{64}$/.test(input.reservationId),'Exact saved custody reservation required.');return{reservationId:input.reservationId,genesisHash:g.genesisHash,authority:g.deployment.authority,generationId:g.generationId};}
 async function read(locked){check();const result=await history.read(locked);check();assert(result?.record,'Actual redacted custody history required.');return{schemaVersion:1,...result.record,financialAdmission:false};}
 async function current(){check();await generation.assertReleaseCurrent();check();}
 async function request(locked,operation){
  let record=await read(locked);
  try{
   await current();const url=new URL(env.FUNDED_SIGNER_URL||'');assert(['http:','https:'].includes(url.protocol)&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash,'Pinned resident endpoint invalid.');
   const path=env.FUNDED_SIGNER_TOKEN_FILE;assert(typeof path==='string'&&isAbsolute(path),'Pinned resident authentication reference unavailable.');const token=readFileSync(path,'utf8').trim();assert(token.length>=32);await current();
   const response=await fetch(new URL('/custody/'+operation,url),{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({schemaVersion:1,reservationId:locked.reservationId})});
   // The SQL projection is authoritative. Never parse or return remote wires.
   await response.body?.cancel();record=await read(locked);if(!response.ok)throw pending(record);return record;
  }catch{throw pending(record);}
 }
 const client=Object.freeze({
  readHistory:input=>run(()=>read(scope(input))),
  execute:input=>run(()=>{const locked=scope(input);return request(locked,'execute');}),
  recover:input=>run(()=>{const locked=scope(input);return request(locked,'recover');}),
  stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);},
 });clients.set(client,Object.freeze({store,generation,history}));return client;
}
