// App-purpose resident client. The app owns a sanitized SQL reader and sends
// fixed preparation/reservation IDs only; it cannot retrieve custody contributions.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {requirePostgresStoreIdentity,requirePostgresStoreIsolation,requireOwnedCustodyHistoryReader} from './postgres-store.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {validateDevnetGenerationCustodyAPISelection} from './devnet-generation-policy.mjs';
import {custodyPreparationPublicData} from './custody-preparation-public-data.mjs';
import {custodyHash} from './custody-native-costs.mjs';
import {readCustodyResidentToken} from './custody-resident-token.mjs';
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
 generation.assertStoreBindings({store});assert.equal(requirePostgresStoreIdentity(owned.store),identity);const g=owned.policy.generation,env=owned.context.env,active=new Set(),preparations=new Map(),aliases=new Map();let stopped=false;
 const check=()=>{assert(!stopped,'Resident client admission stopped.');assert.equal(requirePostgresStoreIdentity(store),identity);assert.equal(requireOwnedCustodyHistoryReader(store),history);generation.assertStoreBindings({store});};
 const run=work=>{const operation=trackProcessOperation('custody-resident-client',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 function scope(value){const input=exact(value,['reservationId']);assert(typeof input.reservationId==='string'&&/^[a-f0-9]{64}$/.test(input.reservationId),'Exact saved custody reservation required.');return{reservationId:input.reservationId,genesisHash:g.genesisHash,authority:g.deployment.authority,generationId:g.generationId};}
 async function read(locked){check();const result=await history.read(locked);check();assert(result?.record,'Actual redacted custody history required.');return{schemaVersion:1,...result.record,financialAdmission:false};}
 async function current(){check();await generation.assertReleaseCurrent();check();}
 function typedApp(){check();assert(!owned.context.residentBootstrap&&!owned.context.custodyBootstrap&&!owned.context.priceBootstrap&&requirePostgresStoreIsolation(store).component==='app'&&validateDevnetGenerationCustodyAPISelection(env),'Actual selected app custody reader required.');}
 async function postPrepared(operation,payload){
  typedApp();await current();typedApp();const url=new URL(env.FUNDED_SIGNER_URL||'');assert(['http:','https:'].includes(url.protocol)&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash,'Pinned resident endpoint invalid.');
  const token=readCustodyResidentToken(env);await current();typedApp();
  return fetch(new URL('/custody/'+operation,url),{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(payload)});
 }
 async function publicResponse(response){
  if(!response.ok){await response.body?.cancel();throw pending();}assert(response.body,'Preparation response unavailable.');let size=0;const chunks=[];
  for await(const chunk of response.body){check();size+=chunk.byteLength;assert(size<=8192,'Preparation response exceeds its public limit.');chunks.push(Buffer.from(chunk));}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
 }
 function recoveryData(data){const {unsignedTransactionBase64,...facts}=data;return{...facts,status:'recovery-only',originalOnly:true};}
 function preparationInput(value){const input=exact(value,['kind','inputs']);assert.equal(input.kind,'reward-vault','Unsupported fixed app preparation kind.');const fields=exact(input.inputs,['mint']);assert(typeof fields.mint==='string'&&String(new PublicKey(fields.mint))===fields.mint,'Canonical fixed preparation mint required.');return{kind:input.kind,fields};}
 async function retainPreparation(raw,fields){
  const pins={generationId:g.generationId,authority:g.deployment.authority,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,mint:fields.mint};
  let data=custodyPreparationPublicData(raw,pins);await current();typedApp();const alias=aliases.get(fields.mint),prior=preparations.get(data.preparationId);assert(!alias||alias===data.preparationId,'Retained preparation alias changed.');
  if(prior){assert(prior.mint===fields.mint&&['kind','intentId','intentHash','phase','messageHash'].every(name=>prior.data[name]===data[name]),'Retained preparation identity changed.');if(prior.recoveryOnly)data=recoveryData(data);}
  const reservationId=custodyHash({domain:'custody-original-v1',genesisHash:g.genesisHash,authority:g.deployment.authority,messageHash:data.messageHash}),saved={mint:fields.mint,data:structuredClone(data),reservationId,recoveryOnly:data.status==='recovery-only'};
  preparations.set(data.preparationId,saved);aliases.set(fields.mint,data.preparationId);return structuredClone(saved.data);
 }
 const prepare=value=>run(async()=>{
  const {kind,fields}=preparationInput(value);
  try{
   const response=await postPrepared('prepare',{schemaVersion:1,kind,inputs:fields});return await retainPreparation(await publicResponse(response),fields);
  }catch{throw pending();}
 });
 const inspectPreparation=value=>run(async()=>{
  const {kind,fields}=preparationInput(value);
  try{
   const response=await postPrepared('inspect-preparation',{schemaVersion:1,kind,inputs:fields}),result=exact(await publicResponse(response),['schemaVersion','preparation']);assert.equal(result.schemaVersion,1);
   if(result.preparation===null){await current();typedApp();assert(!aliases.has(fields.mint),'A retained preparation alias cannot disappear.');return null;}
   return await retainPreparation(result.preparation,fields);
  }catch{throw pending();}
 });
 function retained(value){typedApp();const input=exact(value,['preparationId']);assert(typeof input.preparationId==='string'&&/^[a-f0-9]{64}$/.test(input.preparationId),'Exact retained preparation ID required.');const saved=preparations.get(input.preparationId);assert(saved,'Actual retained app preparation required.');return saved;}
 function preparedStatus(saved){return{schemaVersion:1,preparationId:saved.data.preparationId,reservationId:saved.reservationId,messageHash:saved.data.messageHash,status:'prepared',originalOnly:true,financialAdmission:false};}
 async function preparedHistory(saved){
  check();const result=await history.read(scope({reservationId:saved.reservationId}));check();if(!result?.record)return null;const record=result.record;
  assert(record.family==='reward'&&['intentId','intentHash','phase','messageHash'].every(name=>record[name]===saved.data[name]),'Actual history differs from retained preparation.');return{schemaVersion:1,...record,financialAdmission:false};
 }
 const preparedRequest=(value,operation)=>run(async()=>{
  const saved=retained(value);let record=preparedStatus(saved);
  try{
   await current();typedApp();record=await preparedHistory(saved)||record;
   // A persisted native terminal is immutable history, not another execution.
   if(record.originalArchived===true&&['succeeded','failed','expired'].includes(record.terminalOutcome))return record;
   if(operation==='execute'&&saved.recoveryOnly)throw pending(record);
   const response=await postPrepared(operation,{schemaVersion:1,preparationId:saved.data.preparationId});await response.body?.cancel();const actual=await preparedHistory(saved);record=actual||record;if(!response.ok||operation==='execute'&&!actual)throw pending(record);return record;
  }catch{throw pending(record);}
 });
 async function request(locked,operation){
  let record=await read(locked);
  try{
   await current();const url=new URL(env.FUNDED_SIGNER_URL||'');assert(['http:','https:'].includes(url.protocol)&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash,'Pinned resident endpoint invalid.');
   const token=readCustodyResidentToken(env);await current();
   const response=await fetch(new URL('/custody/'+operation,url),{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({schemaVersion:1,reservationId:locked.reservationId})});
   // The SQL projection is authoritative. Never parse or return remote wires.
   await response.body?.cancel();record=await read(locked);if(!response.ok)throw pending(record);return record;
  }catch{throw pending(record);}
 }
 const client=Object.freeze({
  prepare,inspectPreparation,executePrepared:input=>preparedRequest(input,'execute'),recoverPrepared:input=>preparedRequest(input,'recover'),
  readHistory:input=>run(()=>read(scope(input))),
  execute:input=>run(()=>{const locked=scope(input);return request(locked,'execute');}),
  recover:input=>run(()=>{const locked=scope(input);return request(locked,'recover');}),
  stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);},
 });clients.set(client,Object.freeze({store,generation,history}));return client;
}
