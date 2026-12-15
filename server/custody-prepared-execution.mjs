// Fixed private preparation -> global reservation -> original-only execution.
import assert from 'node:assert/strict';
import {timingSafeEqual} from 'node:crypto';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {createPrivatePairedRecovery} from './paired-claim-recovery.mjs';
import {createCustodyPairedIntake,pairedOriginalSelector} from './custody-paired-intake.mjs';
import {createCustodyPreparationProducer} from './custody-preparation-producer.mjs';
import {createCustodyResidentExecution} from './custody-resident-execution.mjs';
import {createCustodyReservationJournal,communitySignerUninvoked} from './custody-reservation-journal.mjs';
import {readCustodyResidentToken} from './custody-resident-token.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
function exact(v,keys){assert(v&&Object.getPrototypeOf(v)===Object.prototype,'Exact prepared execution input required.');const d=Object.getOwnPropertyDescriptors(v);assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&'value' in d[k]),'Exact prepared execution fields required.');return Object.fromEntries(keys.map(k=>[k,d[k].value]));}
export async function createCustodyPreparedExecution(options){
 const {custodyResident}=exact(options,['custodyResident']),actual=requireDevnetGenerationCustodyResident(custodyResident),{store,generation}=actual,env=requireDevnetGenerationAdmission(generation).context.env;
 const producer=createCustodyPreparationProducer({custodyResident}),execution=await createCustodyResidentExecution({resident:custodyResident}),journal=createCustodyReservationJournal({store,generation});let stopped=false;const active=new Set();
 let receipts;
 const receiptRecovery=()=>receipts??=createPrivatePairedRecovery(custodyResident);
 const check=()=>{assert(!stopped,'Prepared custody execution stopped.');assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);};
 const run=work=>{const operation=trackProcessOperation('custody-prepared-execution',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 // Keep existing reward/Standard bootstrap independent of paired storage.
 let paired;
 const intake=()=>paired??=createCustodyPairedIntake({custodyResident});
 const pairedPrepare=value=>run(()=>intake().prepare(value));
 const pairedSubmitWallet=value=>run(()=>intake().submitWallet(value));
 const pairedOriginal=(value,create)=>run(async()=>{
  const input=pairedOriginalSelector(value),owner=intake(),resolved=await owner.resolve(input,create);
  if(resolved){
   const target={schemaVersion:1,reservationId:resolved.reservationId};
   if(resolved.execute)await execution.execute(target);
   else await execution.recover(target);
  }
  return owner.receipt(input);
 });
 const pairedActions=new Map([['/custody/paired/inspect',v=>run(()=>intake().inspect(v))],['/custody/paired/prepare',pairedPrepare],['/custody/paired/submit-wallet',pairedSubmitWallet],
  ['/custody/paired/execute',v=>pairedOriginal(v,true)],['/custody/paired/recover',v=>pairedOriginal(v,false)]]);
 const prepare=value=>run(async()=>{const input=exact(value,['schemaVersion','kind','inputs']);assert.equal(input.schemaVersion,1);return producer.prepare({kind:input.kind,inputs:input.inputs});});
 const inspectSuccessor=value=>run(async()=>{const input=exact(value,['schemaVersion','preparationId','successorId']);assert.equal(input.schemaVersion,1);return producer.inspectSuccessor({preparationId:input.preparationId,successorId:input.successorId});});
 const inspectCommunityIdentity=value=>run(()=>producer.inspectCommunityIdentity(value));
 const inspectDeveloperIdentity=value=>run(()=>producer.inspectDeveloperIdentity(exact(value,['mint'])));
 const inspectPreparation=value=>run(async()=>{const input=exact(value,['schemaVersion','kind','inputs']);assert.equal(input.schemaVersion,1);return{schemaVersion:1,preparation:await producer.inspectPreparation({kind:input.kind,inputs:input.inputs})};});
 const submitWallet=value=>run(async()=>{const input=exact(value,['schemaVersion','preparationId','walletTransactionBase64']);assert.equal(input.schemaVersion,1);return producer.submitWallet({preparationId:input.preparationId,walletTransactionBase64:input.walletTransactionBase64});});
 function target(value){const key=value&&Object.hasOwn(value,'preparationId')?'preparationId':'reservationId',input=exact(value,['schemaVersion',key]);assert(input.schemaVersion===1&&typeof input[key]==='string'&&/^[a-f0-9]{64}$/.test(input[key]),'Exact retained preparation or reservation required.');return{key,id:input[key]};}
 async function scope(value,create){
  const input=target(value);if(input.key==='reservationId')return{schemaVersion:1,reservationId:input.id};
  const ref=await producer.reservationReference({preparationId:input.id}),locked={genesisHash:ref.genesisHash,authority:ref.authority,reservationId:ref.reservationId};
  const prior=await journal.readOriginal(locked);check();
  if(!prior){
   if(!create)return{schemaVersion:1,preparationId:input.id,reservationId:ref.reservationId,messageHash:ref.messageHash,status:'prepared',originalOnly:true,financialAdmission:false};
   const resolved=await producer.resolveForReservation({preparationId:input.id}),reserved=await journal.reserve(resolved);assert.equal(reserved.row.reservationId,ref.reservationId,'Financial reservation differs from the immutable preparation.');check();
  }
  return{schemaVersion:1,reservationId:ref.reservationId};
 }
 // Private process capability only. Never accept an invocation marker from
 // HTTP or infer it from the redacted history response.
 const communityUninvoked=value=>run(async()=>{
  const input=target(value);assert.equal(input.key,'preparationId');
  const ref=await producer.reservationReference({preparationId:input.id});
  const row=await journal.readOriginal({genesisHash:ref.genesisHash,authority:ref.authority,reservationId:ref.reservationId});
  check();
  return ref.preparationId===input.id&&row?.reservationId===ref.reservationId&&row.messageHash===ref.messageHash
   &&row.request.generationId===ref.generationId&&row.request.generationIdentityDigest===ref.generationIdentityDigest
   &&communitySignerUninvoked(row);
 });
 const execute=value=>run(async()=>execution.execute(await scope(value,true)));
 const recover=value=>run(async()=>{const input=await scope(value,false);return input.preparationId?input:execution.recover(input);});
 function authorized(req){const expected=Buffer.from('Bearer '+readCustodyResidentToken(env)),supplied=Buffer.from(typeof req.headers.authorization==='string'?req.headers.authorization:'');return expected.length===supplied.length&&timingSafeEqual(expected,supplied);}
 const handle=(req,res)=>run(async()=>{
  if(req.url==='/health'||!pairedActions.has(req.url)&&!['/custody/prepare','/custody/inspect-preparation','/custody/inspect-successor','/custody/submit-wallet','/custody/execute','/custody/recover','/custody/list-paired-receipts','/custody/recover-paired-receipt'].includes(req.url))return execution.handle(req,res);
  const reply=(status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
  try{
   if(req.method!=='POST')return reply(404,{error:'Not found.'});if(!authorized(req))return reply(401,{error:'Unauthorized.'});
   let raw='',size=0;for await(const chunk of req){size+=Buffer.byteLength(chunk);if(size>4096)return reply(413,{error:'Request too large.'});raw+=chunk;}
   let input;try{input=JSON.parse(raw);}catch{return reply(400,{error:'Invalid custody request.'});}
   if(req.url==='/custody/list-paired-receipts')return reply(200,await receiptRecovery().list(input));
   if(req.url==='/custody/recover-paired-receipt')return reply(200,await receiptRecovery().recover(input));
   const action=pairedActions.get(req.url)??({'/custody/prepare':prepare,'/custody/inspect-preparation':inspectPreparation,'/custody/inspect-successor':inspectSuccessor,'/custody/submit-wallet':submitWallet,'/custody/execute':execute,'/custody/recover':recover})[req.url];return reply(200,await action(input));
  }catch(error){const preparationId=typeof error.preparationId==='string'&&/^[a-f0-9]{64}$/.test(error.preparationId)?error.preparationId:null;return reply(503,{error:'The exact preparation or original requires recovery.',code:'CUSTODY_RESIDENT_ORIGINAL_PENDING',originalOnly:true,...(preparationId?{preparationId}:{}),financialAdmission:false});}
 });
 return Object.freeze({prepare,communityUninvoked,inspectCommunityIdentity,inspectDeveloperIdentity,inspectPreparation,inspectSuccessor,submitWallet,execute,recover,handle,stop(){stopped=true;receipts?.stop();paired?.stop();producer.stop();execution.stop();journal.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await Promise.all([receipts?.drain(),paired?.drain(),producer.drain(),execution.drain(),journal.drain()]);}});
}
