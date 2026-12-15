// Private resident execution. HTTP exposes redacted status only. Preparation
// producers remain separate; caller transaction bytes cannot create a request.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {timingSafeEqual} from 'node:crypto';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission,assertDevnetGenerationSourcePermit} from './devnet-generation-admission.mjs';
import {requireOwnedCustodyHistoryReader} from './postgres-store.mjs';
import {createCustodyResidentSigner} from './custody-resident-signer.mjs';
import {createCustodyPricePeerClient} from './custody-price-peer-client.mjs';
import {createCustodyReservationJournal,consumeCustodyTransportReservation,pairedSignerUninvoked,communitySignerUninvoked} from './custody-reservation-journal.mjs';
import {custodyHash,decodeCustodyWire} from './custody-native-costs.mjs';
import {verifyCustodyNativeTransport} from './custody-native-transport.mjs';
import {verifyCustodyNativeTerminal,requireCustodyNativeTerminal} from './custody-native-proof.mjs';
import {publishCustodyCommunityOpening} from './custody-community-preparation.mjs';
import {publishStandardAgencyLaunch} from './custody-launch-publication.mjs';
import {publishPromotionLaunch} from './custody-launch-promotion-publication.mjs';
import {projectCustodyManagedReward} from './custody-managed-reward-projection.mjs';
import {publishCustodyManagedFunding} from './custody-managed-funding.mjs';
import {publishCustodyPumpCollection} from './custody-native-pump-collection-adapter.mjs';
import {publishCustodyDirect} from './custody-direct-publication.mjs';
import {publishCustodyV3Settlement} from './custody-v3-settlement-publication.mjs';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {trackProcessOperation} from './process-lifecycle.mjs';
const exact=(v,keys)=>{assert(v&&Object.getPrototypeOf(v)===Object.prototype,'Exact custody execution input required.');const d=Object.getOwnPropertyDescriptors(v);assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&'value' in d[k]),'Exact custody execution fields required.');return Object.fromEntries(keys.map(k=>[k,d[k].value]));};

export async function createCustodyResidentExecution(options){
 const {resident}=exact(options,['resident']),actual=requireDevnetGenerationCustodyResident(resident),{store,generation,policy,rewardStore,appStore}=actual;
 const owned=requireDevnetGenerationAdmission(generation),{connection,env}=owned.context,g=policy.generation;
 const history=requireOwnedCustodyHistoryReader(appStore),journal=createCustodyReservationJournal({store,generation}),signer=await createCustodyResidentSigner({resident}),pricePeer=createCustodyPricePeerClient({custodyResident:resident});
 const active=new Set();let stopped=false;
 const check=()=>{assert(!stopped,'Custody execution stopped.');assert.equal(requireDevnetGenerationCustodyResident(resident),actual);generation.assertStoreBindings({store,rewardStore});};
 const current=async()=>{check();await resident.assertCurrent();check();};
 const run=work=>{const operation=trackProcessOperation('custody-resident-execution',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 function scope(value){const input=exact(value,['schemaVersion','reservationId']);assert(input.schemaVersion===1&&typeof input.reservationId==='string'&&/^[a-f0-9]{64}$/.test(input.reservationId),'Exact saved custody reservation required.');return{reservationId:input.reservationId,genesisHash:g.genesisHash,authority:g.deployment.authority,generationId:g.generationId};}
 async function read(locked){check();const row=await journal.readOriginal(locked);check();assert(row?.quote.activeGeneration&&row.request.generationId===g.generationId&&row.request.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest,'Actual private current-generation original required.');return row;}
 async function status(locked){const value=await history.read(locked);check();assert(value?.record,'Actual redacted custody history required.');return{schemaVersion:1,...value.record,financialAdmission:false};}
 async function reconcile(locked,row){
  const opening=row.request.adapter.kind==='community-open-v1';
  // A later delivery changes the drop balance. Reuse the sealed PG terminal
  // for projection after a restart instead of proving the opening a second time.
  if(opening&&row.terminal?.outcome==='succeeded'){
   await publishCustodyCommunityOpening({store,generation,reservationId:row.reservationId});
   return status(locked);
  }
  const standard=row.request.adapter.kind==='reward-vault-v1'&&row.quote.nativeSource?.setup?.standardAgency===true;
  const promotion=row.request.adapter.kind==='reward-vault-v1'&&row.quote.nativeSource?.setup?.promotionAgency===true;
  assert(!(standard&&promotion),'A retained vault original must have one private launch type.');
  const collection=row.request.adapter.kind==='pump-curve-sol-collection';
  const managedFunding=row.request.adapter.kind==='v3-reward-funding-sol'&&Boolean(row.quote.nativeSource?.v3Funding?.descriptor?.standard);
  const direct=row.request.adapter.kind==='v3-direct-disbursement-sol';
  const settlement=row.request.adapter.kind==='v3-settlement-sol';
  if(row.original&&(!row.terminal||(standard||promotion||direct||settlement||collection||managedFunding)&&row.terminal.outcome==='succeeded'||row.request.adapter.kind==='v3-reward-funding-sol'&&!row.fundingEvent)){
   const saved=await journal.recoverOriginal(locked),proof=await verifyCustodyNativeTerminal({store,generation,original:saved.original});
   if(standard&&row.terminal)assert(proof,'Finalized Standard vault original requires recovery.');
   if(promotion&&row.terminal)assert(proof,'Finalized promotion vault original requires original-only publication recovery.');
   if((direct||settlement||collection||managedFunding)&&row.terminal)assert(proof,'Finalized settlement original requires recovery.');
   if(proof){
    if(!row.terminal)await journal.publishTerminal({original:saved.original,proof});
    const terminal=requireCustodyNativeTerminal(proof,{store});
    if(terminal.outcome==='succeeded'&&row.request.adapter.kind==='v3-reward-funding-sol'){
     const {evidence}=await publishCustodyManagedFunding({store,generation,original:saved.original,proof});
     if(managedFunding)await projectCustodyManagedReward({store,generation,evidence});
    }
    if(terminal.outcome==='succeeded'&&opening)await publishCustodyCommunityOpening({store,generation,reservationId:row.reservationId});
    if(terminal.outcome==='succeeded'&&standard)await publishStandardAgencyLaunch({store,generation,original:saved.original,proof});
    if(terminal.outcome==='succeeded'&&promotion)await publishPromotionLaunch({store,generation,original:saved.original,proof});
    if(terminal.outcome==='succeeded'&&collection)await publishCustodyPumpCollection({store,generation,original:saved.original,proof});
    if(terminal.outcome==='succeeded'&&direct)await publishCustodyDirect({store,generation,original:saved.original,proof});
    if(terminal.outcome==='succeeded'&&settlement)await publishCustodyV3Settlement({store,generation,original:saved.original,proof});
   }
  }
  return status(locked);
 }
 async function permits(row){
  await current();const result=[];
  for(const source of row.request.sources){
   const request={source:source.kind==='app-trade-fee'?{kind:source.kind,quoteId:source.quoteId,signature:source.signature}:{kind:source.kind,mint:source.mint},operation:'custody-send',intentId:row.request.intentId,intentHash:row.request.intentHash,phase:row.request.phase,messageHash:row.messageHash,wireHash:row.original.wireHash,reservationId:row.reservationId,quoteHash:custodyHash(row.quote),family:row.request.family};
   const permit=await generation.requireSource(request);await assertDevnetGenerationSourcePermit({generation,permit,...request,store,rewardStore});result.push({permit,request});
  }
  assert(result.length>0);return result;
 }
 async function fresh(values,transport){await current();for(const {permit,request}of values)await assertDevnetGenerationSourcePermit({generation,permit,...request,store,rewardStore,...(transport?{transport}:{})});check();}
 const recover=input=>run(async()=>{const locked=scope(input);await current();return reconcile(locked,await read(locked));});
 const execute=input=>run(async()=>{
  const locked=scope(input);await current();let row=await read(locked);
  if(row.terminal||row.transport)return reconcile(locked,row);
  if(row.request.family==='paired'&&!pairedSignerUninvoked(row))return reconcile(locked,row);
  if(row.request.family==='community'&&!communitySignerUninvoked(row))return reconcile(locked,row);
  if(!row.original&&row.request.adapter.kind==='agency-buyback-v1'){
   const signerPublicKey=row.quote.policy.agencyPriceBudget?.priceSigner;assert(typeof signerPublicKey==='string','Actual retained independent price signer required.');
   if(!row.contributions?.some(c=>c.publicKey===signerPublicKey)){await pricePeer.ensureContribution({reservationId:locked.reservationId,signerPublicKey});await current();row=await read(locked);}
  }
  if(!row.original){
   const managed=new Set([g.deployment.authority,g.deployment.keeper,g.appTradeFees.referralVault,configuredDevnetProgram('devnet',g.deployment.programId)?.upgradeAuthority]);
   const contributed=key=>row.walletContributions.some(s=>s.publicKey===key)||row.contributions?.some(s=>s.publicKey===key);
   // Independent price or wallet signatures must already be archived. The
   // authority signs last, after every required nonresident contribution.
   assert(row.requiredSigners.every(key=>managed.has(key)||contributed(key)),'Required wallet or independent price contribution is not retained.');
   const missing=row.requiredSigners.filter(key=>managed.has(key)&&!contributed(key)).sort((a,b)=>Number(a===g.deployment.authority)-Number(b===g.deployment.authority));
   if(missing.some(key=>row.signerInvocations?.some(i=>i.publicKey===key)))return status(locked);
   for(const signerPublicKey of missing){await signer.signContribution({schemaVersion:1,reservationId:locked.reservationId,signerPublicKey});await current();}
   await journal.assembleOriginal(locked);row=await read(locked);
  }
  const values=await permits(row),saved=await journal.recoverOriginal(locked),preflight=await verifyCustodyNativeTransport({store,generation,original:saved.original});
  assert(preflight,'Exact native original is not eligible for transport.');await fresh(values);
  const reservation=await journal.reserveTransport({original:saved.original,preflight});if(!reservation.permit)return reconcile(locked,reservation.row);
  await fresh(values,reservation.permit);const send=consumeCustodyTransportReservation(reservation.permit,{store,reservationId:row.reservationId,messageHash:row.messageHash}),wire=decodeCustodyWire(row.original.transactionBase64);
  try{
   const signature=await connection.sendRawTransaction(wire.raw,{skipPreflight:false,maxRetries:0,preflightCommitment:'finalized'});
   assert.equal(signature,send.signature,'Transport acknowledgement differs.');await journal.recordTransportOutcome({permit:reservation.permit,outcome:'submitted',signature});
  }catch{
   await journal.recordTransportOutcome({permit:reservation.permit,outcome:'uncertain'}).catch(()=>{});
  }
  return status(locked);
 });
 function authorized(req){const path=env.FUNDED_SIGNER_TOKEN_FILE;assert(typeof path==='string'&&path.startsWith('/'),'Resident API token unavailable.');const token=readFileSync(path,'utf8').trim();assert(token.length>=32);const wanted=Buffer.from('Bearer '+token),got=Buffer.from(typeof req.headers.authorization==='string'?req.headers.authorization:'');return wanted.length===got.length&&timingSafeEqual(wanted,got);}
 const handle=(req,res)=>run(async()=>{
  const reply=(status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
  try{
   if(req.method==='GET'&&req.url==='/health'){await current();return reply(200,{ok:true,financialAdmission:false,signingAllowed:false,transportAllowed:false});}
   if(req.method!=='POST'||!['/custody/execute','/custody/recover'].includes(req.url))return reply(404,{error:'Not found.'});
   if(!authorized(req))return reply(401,{error:'Unauthorized.'});
   let raw='',size=0;for await(const chunk of req){size+=Buffer.byteLength(chunk);if(size>2048)return reply(413,{error:'Request too large.'});raw+=chunk;}
   return reply(200,await(req.url==='/custody/execute'?execute(JSON.parse(raw)):recover(JSON.parse(raw))));
  }catch{return reply(503,{error:'Exact resident custody status is pending recovery.',code:'CUSTODY_RESIDENT_ORIGINAL_PENDING',originalOnly:true,financialAdmission:false});}
 });
 return Object.freeze({execute,recover,handle,stop(){stopped=true;signer.stop();pricePeer.stop();journal.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await Promise.all([signer.drain(),pricePeer.drain(),journal.drain()]);}});
}
