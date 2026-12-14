// Separate price process only. HTTP acknowledges retained status, never a
// signature/partial wire; the primary resident rereads the same private PG.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {createHash,timingSafeEqual} from 'node:crypto';
import {openSync,closeSync,readFileSync,fstatSync,constants} from 'node:fs';
import {Keypair,PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {requireDevnetGenerationPriceResident} from './devnet-generation-price.mjs';
import {requireDevnetGenerationAdmission,assertDevnetGenerationSourcePermit} from './devnet-generation-admission.mjs';
import {createCustodyReservationJournal,consumeCustodySignerInvocation} from './custody-reservation-journal.mjs';
import {verifyCustodyPricePolicy,requireCustodyPricePolicy} from './custody-price-policy.mjs';
import {custodyHash,decodeCustodyWire} from './custody-native-costs.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
import {readCustodyPricePeerToken} from './custody-price-peer-token.mjs';
const exact=(value,keys)=>{assert(value&&Object.getPrototypeOf(value)===Object.prototype&&same(Reflect.ownKeys(value).sort(),keys.slice().sort()),'Exact private independent price input required.');for(const d of Object.values(Object.getOwnPropertyDescriptors(value)))assert(d.enumerable&&Object.hasOwn(d,'value'),'Exact independent price data fields required.');};
function privateBytes(path){
 let fd;try{
  assert(process.platform==='linux'&&constants.O_NOFOLLOW&&constants.O_NONBLOCK&&typeof path==='string'&&path.startsWith('/')&&!path.includes('\0'));
  fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const before=fstatSync(fd);assert(before.isFile()&&before.nlink===1&&before.size>0&&before.size<=4096&&(before.mode&0o077)===0&&[0,process.getuid()].includes(before.uid));const bytes=readFileSync(fd),after=fstatSync(fd);assert(before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs&&bytes.length===before.size);return bytes;
 }catch{throw Error('Independent price private reference is unavailable.');}finally{if(fd!==undefined)closeSync(fd);}
}
function key(env,publicKey){
 const bytes=privateBytes(env.PRICE_SIGNER_KEY_FILE);try{const text=bytes.toString('utf8').trim();let raw;if(text.startsWith('[')){const values=JSON.parse(text);assert(Array.isArray(values)&&values.length===64&&values.every(v=>Number.isInteger(v)&&v>=0&&v<=255));raw=Uint8Array.from(values);}else raw=bs58.decode(text);try{assert(raw.length===64);const value=Keypair.fromSecretKey(raw);assert.equal(String(value.publicKey),publicKey,'Price key differs from actual native public role.');return Uint8Array.from(value.secretKey);}finally{raw.fill(0);}}finally{bytes.fill(0);}
}
function status(row,publicKey){assert(row.contributions?.some(c=>c.publicKey===publicKey),'Independent price contribution remains pending recovery.');return Object.freeze({schemaVersion:1,reservationId:row.reservationId,signerPublicKey:publicKey,retained:true,originalOnly:true,financialAdmission:false});}
export async function createCustodyPriceService(options){
 exact(options,['resident']);const {resident}=options,actual=requireDevnetGenerationPriceResident(resident),{store,generation,policy,rewardStore}=actual,{context}=requireDevnetGenerationAdmission(generation),env=context.env,g=policy.generation;await resident.assertCurrent();const journal=createCustodyReservationJournal({store,generation}),active=new Set();let stopped=false;
 const check=()=>{assert(!stopped,'Independent price service admission stopped.');generation.assertStoreBindings({store,rewardStore});};
 const run=(name,work)=>{const pending=trackProcessOperation('custody-price-'+name,work);active.add(pending);void pending.then(()=>active.delete(pending),()=>active.delete(pending));return pending;};
 async function read(input){
  exact(input,['schemaVersion','reservationId','signerPublicKey']);check();assert(input.schemaVersion===1&&/^[a-f0-9]{64}$/.test(input.reservationId)&&typeof input.signerPublicKey==='string'&&String(new PublicKey(input.signerPublicKey))===input.signerPublicKey,'Exact saved price reservation and public signer required.');const scope={genesisHash:g.genesisHash,authority:g.deployment.authority,reservationId:input.reservationId},row=await journal.readOriginal(scope);check();assert(row?.quote.activeGeneration&&row.request.generationId===g.generationId&&row.request.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest&&row.request.adapter.kind==='agency-buyback-v1'&&row.request.family==='agency'&&row.request.phase==='buyback'&&same(row.requiredSigners,[row.request.authority,input.signerPublicKey])&&row.quote.policy.agencyPriceBudget?.priceSigner===input.signerPublicKey,'Actual private fixed agency price reservation required.');return{scope,row};
 }
 async function current(permits){await resident.assertCurrent();for(const{permit,request}of permits)await assertDevnetGenerationSourcePermit({generation,permit,...request,store,rewardStore});check();}
 async function admit(row,publicKey){
  await resident.assertCurrent();const permits=[];for(const source of row.request.sources){const request={source:{kind:source.kind,mint:source.mint},operation:'custody-sign',intentId:row.request.intentId,intentHash:row.request.intentHash,phase:row.request.phase,messageHash:row.messageHash,reservationId:row.reservationId,quoteHash:custodyHash(row.quote),signerPublicKey:publicKey,family:row.request.family},permit=await generation.requireSource(request);await assertDevnetGenerationSourcePermit({generation,permit,...request,store,rewardStore});permits.push({permit,request});}assert(permits.length>0);check();return permits;
 }
 async function recover(input){const{scope}=await read(input),saved=await journal.recoverContribution({...scope,publicKey:input.signerPublicKey});return status(saved.row,input.signerPublicKey);}
 async function sign(input){
  const{scope,row}=await read(input),publicKey=input.signerPublicKey;if(row.signerInvocations?.some(i=>i.publicKey===publicKey))return recover(input);assert(!row.original&&!row.terminal&&!(row.walletContributions||[]).length&&!(row.contributions||[]).length,'Price original/invocation cannot rearm; authority must sign last.');
  const permits=await admit(row,publicKey),evidence=await verifyCustodyPricePolicy({resident,...scope});assert(evidence,'Independent native price policy unavailable.');await current(permits);const begun=await journal.beginSignerInvocation({...scope,publicKey,policy:evidence});if(!begun.invocation)return recover(input);await current(permits);
  const invocation=consumeCustodySignerInvocation(begun.invocation,{store,publicKey,reservationId:row.reservationId,messageHash:row.messageHash});assert(invocation.invocation.policyChecked===true&&invocation.invocation.policy.role==='independent-price','Actual committed independent price decision required.');const wire=decodeCustodyWire(row.request.transactionBase64);assert(wire.signatures.length===0&&same(wire.requiredSigners,row.requiredSigners),'Exact unsigned price message required.');const secret=key(env,publicKey);
  try{await current(permits);requireCustodyPricePolicy(evidence,{store,publicKey,reservationId:row.reservationId,messageHash:row.messageHash,quoteHash:custodyHash(row.quote)});check();wire.transaction.signatures[1]=nacl.sign.detached(wire.message,secret);}finally{secret.fill(0);}const transactionBase64=Buffer.from(wire.transaction.serialize()).toString('base64');
  // Captured immutable archive ignores later financial refusal. No asynchronous
  // current/policy/stop check may discard bytes between signature and archive.
  const saved=await begun.archiveWriter.archiveContribution({publicKey,transactionBase64});return status(saved.row,publicKey);
 }
 async function handle(req,res){
  const reply=(code,value)=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
  try{
   if(req.method==='GET'&&req.url==='/health'){await resident.assertCurrent();return reply(200,{ok:!stopped,financialAdmission:false,signingAllowed:false});}
   if(req.method!=='POST'||!['/price/contributions/sign','/price/contributions/recover'].includes(req.url))return reply(404,{error:'Not found.'});check();const token=readCustodyPricePeerToken(env),digest=value=>createHash('sha256').update(value).digest();if(!timingSafeEqual(digest(String(req.headers.authorization||'')),digest('Bearer '+token)))return reply(401,{error:'Unauthorized.'});assert(req.headers['content-type']==='application/json','JSON required.');let body='';for await(const chunk of req){body+=chunk;assert(Buffer.byteLength(body)<=4096,'Peer request too large.');}assert(!res.destroyed,'Price peer disconnected before admission.');const input=JSON.parse(body),result=await(req.url.endsWith('/recover')?recover(input):sign(input));return reply(200,result);
  }catch{return reply(503,{error:'Exact retained independent price contribution is unavailable.',code:'CUSTODY_PRICE_ORIGINAL_PENDING',originalOnly:true,financialAdmission:false});}
 }
 return Object.freeze({signContribution:input=>run('sign',()=>sign(input)),recoverContribution:input=>run('recover',()=>recover(input)),handle:(req,res)=>run('http',()=>handle(req,res)),stop(){stopped=true;journal.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await journal.drain();}});
}
