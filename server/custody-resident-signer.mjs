// Resident contribution service. Keys are opened only after native source
// admission, fixed signer policy and an acknowledged per-signer PostgreSQL CAS.
import assert from 'node:assert/strict';
import {openSync,closeSync,fstatSync,readFileSync,constants} from 'node:fs';
import {isDeepStrictEqual as same} from 'node:util';
import {Keypair,PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission,assertDevnetGenerationSourcePermit} from './devnet-generation-admission.mjs';
import {bindCustodyResidentRole,assertCustodyResidentRoleCurrent,requireCustodyResidentRole} from './custody-resident-role.mjs';
import {verifyCustodyResidentPolicy} from './custody-resident-policy.mjs';
import {createCustodyReservationJournal,consumeCustodySignerInvocation} from './custody-reservation-journal.mjs';
import {custodyHash,decodeCustodyWire} from './custody-native-costs.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const exact=(value,names)=>assert(value&&same(Object.keys(value).sort(),names.slice().sort()),'Exact resident request required.');
function readRoleKey(role){
 assert(process.platform==='linux'&&typeof constants.O_NOFOLLOW==='number'&&typeof constants.O_NONBLOCK==='number','Resident key loading requires the reviewed Linux runtime.');
 const fd=openSync(role.keyFile,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const before=fstatSync(fd);assert(before.isFile()&&before.size>0&&before.size<=4096&&(before.mode&0o077)===0&&[0,process.getuid()].includes(before.uid),'Resident key reference permissions or file type invalid.');
  const text=readFileSync(fd,'utf8').trim(),after=fstatSync(fd);assert(before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&before.mtimeMs===after.mtimeMs,'Resident key reference changed during loading.');
  let raw;if(text.startsWith('[')){const values=JSON.parse(text);assert(Array.isArray(values)&&values.length===64&&values.every(v=>Number.isInteger(v)&&v>=0&&v<=255));raw=Uint8Array.from(values);}else raw=bs58.decode(text);
  assert(raw.length===64);const key=Keypair.fromSecretKey(raw);assert.equal(String(key.publicKey),role.publicKey,'Resident key differs from its immutable native public role.');return key;
 }finally{closeSync(fd);}
}
function retained(row,publicKey){
 const value=row.contributions?.find(c=>c.publicKey===publicKey);assert(value,'Exact resident contribution remains pending recovery.');return{schemaVersion:1,reservationId:row.reservationId,signerPublicKey:publicKey,transactionBase64:value.transactionBase64,financialAdmission:false};
}
export async function createCustodyResidentSigner(options){
 exact(options,['resident']);const {resident}=options,actual=requireDevnetGenerationCustodyResident(resident),{generation,store,rewardStore,policy}=actual,owned=requireDevnetGenerationAdmission(generation),env=owned.context.env,g=policy.generation;
 await resident.assertCurrent();const journal=createCustodyReservationJournal({store,generation}),active=new Set();let stopped=false;
 const check=()=>{assert(!stopped,'Resident signer admission stopped.');generation.assertStoreBindings({store,rewardStore});};
 const run=(name,work)=>{const operation=trackProcessOperation('custody-resident-service-'+name,work);active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 function scope(input){exact(input,['schemaVersion','reservationId','signerPublicKey']);assert(input.schemaVersion===1&&/^[a-f0-9]{64}$/.test(input.reservationId)&&typeof input.signerPublicKey==='string'&&String(new PublicKey(input.signerPublicKey))===input.signerPublicKey);return{genesisHash:g.genesisHash,authority:g.deployment.authority,reservationId:input.reservationId};}
 async function read(input){check();const locked=scope(input),row=await journal.readOriginal(locked);check();assert(row?.quote.activeGeneration&&row.request.generationId===g.generationId&&row.request.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest&&row.requiredSigners.includes(input.signerPublicKey),'Actual active-generation resident reservation required.');return{locked,row};}
 async function current(permits,invocation){await resident.assertCurrent();for(const{permit,request}of permits)await assertDevnetGenerationSourcePermit({generation,permit,...request,store,rewardStore,...(invocation?{invocation}:{})});check();}
 async function admit(row,publicKey){
  await resident.assertCurrent();const permits=[];
  for(const source of row.request.sources){const request={source:source.kind==='app-trade-fee'?{kind:source.kind,quoteId:source.quoteId,signature:source.signature}:{kind:source.kind,mint:source.mint},operation:'custody-sign',intentId:row.request.intentId,intentHash:row.request.intentHash,phase:row.request.phase,messageHash:row.messageHash,reservationId:row.reservationId,quoteHash:custodyHash(row.quote),signerPublicKey:publicKey,family:row.request.family},permit=await generation.requireSource(request);await assertDevnetGenerationSourcePermit({generation,permit,...request,store,rewardStore});permits.push({permit,request});}
  assert(permits.length>0);check();return permits;
 }
 async function recover(input){const{locked}=await read(input),saved=await journal.recoverContribution({...locked,publicKey:input.signerPublicKey});return retained(saved.row,input.signerPublicKey);}
 async function sign(input){
  const {locked,row}=await read(input),publicKey=input.signerPublicKey;
  if(row.signerInvocations?.some(i=>i.publicKey===publicKey))return recover(input);
  assert(!row.original&&!row.terminal&&!row.walletContributions.some(s=>s.publicKey===publicKey),'Retained originals and wallet contributions cannot acquire another signature.');
  const permits=await admit(row,publicKey),binding=await bindCustodyResidentRole({resident,signerPublicKey:publicKey}),policyEvidence=await verifyCustodyResidentPolicy({binding,...locked});assert(policyEvidence,'Fixed native resident signer policy unavailable.');await current(permits);
  const begun=await journal.beginSignerInvocation({...locked,publicKey,policy:policyEvidence});if(!begun.invocation)return recover(input);
  await assertCustodyResidentRoleCurrent(binding,{store,generation,publicKey});await current(permits,begun.invocation);
  const wire=decodeCustodyWire(row.request.transactionBase64);
  for(const contribution of begun.row.contributions||[]){const prior=decodeCustodyWire(contribution.transactionBase64);assert(prior.message.equals(wire.message)&&same(prior.requiredSigners,wire.requiredSigners));for(const sig of prior.signatures){const n=wire.requiredSigners.indexOf(sig.publicKey);assert(n>=0);const existing=wire.transaction.signatures[n];assert(!existing.some(v=>v!==0)||bs58.encode(existing)===sig.signature,'Conflicting retained resident contribution.');wire.transaction.signatures[n]=bs58.decode(sig.signature);}}
  const role=requireCustodyResidentRole(binding,{store,generation,publicKey}),invocation=consumeCustodySignerInvocation(begun.invocation,{store,publicKey,reservationId:row.reservationId,messageHash:row.messageHash});assert(invocation.invocation.policyChecked===true,'Committed resident policy decision required.');check();
  // The last awaited source/locked-budget check follows all awaited role
  // checks. Key opening and signing are synchronous with no intervening await.
  const key=readRoleKey(role);
  // No freshness await is allowed between signature production and its archive.
  const n=wire.requiredSigners.indexOf(publicKey);assert(n>=0);const secret=key.secretKey;try{wire.transaction.signatures[n]=nacl.sign.detached(wire.message,secret);}finally{secret.fill(0);}
  const transactionBase64=Buffer.from(wire.transaction.serialize()).toString('base64'),saved=await begun.archiveWriter.archiveContribution({publicKey,transactionBase64});
  if(decodeCustodyWire(transactionBase64).signatures.length===wire.requiredSigners.length)await begun.archiveWriter.archive({transactionBase64});
  return retained(saved.row,publicKey);
 }
 async function handle(req,res){
  const reply=(status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
  try{
   if(req.method==='GET'&&req.url==='/health'){await resident.assertCurrent();return reply(200,{ok:!stopped,financialAdmission:false,signingAllowed:false});}
   return reply(404,{error:'Not found.'});
  }catch{return reply(503,{error:'Exact resident custody execution or recovery is unavailable.',code:'CUSTODY_RESIDENT_ORIGINAL_PENDING',originalOnly:true,financialAdmission:false});}
 }
 return Object.freeze({signContribution:input=>run('sign',()=>sign(input)),recoverContribution:input=>run('recover',()=>recover(input)),handle:(req,res)=>run('http',()=>handle(req,res)),
  stop(){stopped=true;journal.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await journal.drain();}});
}
