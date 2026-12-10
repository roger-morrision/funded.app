import{createQaProbeBridge}from'../../server/devnet-qa-source-physical-v4.mjs';
import{createQaBuybackOriginalGate}from'./qa-buyback-original-v4.mjs';
import{loadQaSourceProbeOwner,qaSourceProbeRequest}from'./qa-source-owner-v4.mjs';
// Production route + production SQL journal. This process alone may be killed;
// it is never an app container, scheduled worker, or replacement journal.
import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {parseArgs} from 'node:util';import{resolve}from'node:path';import{fileURLToPath}from'node:url';
import {PublicKey,VersionedTransaction,MessageV0} from '@solana/web3.js';import nacl from 'tweetnacl';
import {createV3BuybackRoutes} from '../../server/routes/v3-buyback.mjs';
import {quoteV3Buyback} from '../../server/v3-buyback-quote.mjs';
import {loadServerEnvironment} from '../../server/environment.mjs';import {createFeeRouterService} from '../../server/fee-router-service.mjs';
import {buybackProbeStore,buybackProbeConnection,checkBuybackUnsigned,proveOriginalBuyback} from './buyback-worker-runtime.mjs';
import {buybackHash,requireBuybackProbe,requireBuybackWire,guardBuybackJournal,guardBuybackBroadcast,createBuybackSignedOriginalGate,buybackAttemptIdentity} from './buyback-worker-acceptance.mjs';
import {waitForProbeTermination} from './probe-child-checkpoint.mjs';
import {productionCandidate,productionCandidateBytes,waitForProductionApproval,awaitDurableBuybackAck} from './buyback-production-review.mjs';
import {acquireApprovedBuybackLifetime,verifyBuybackLifetime} from '../../server/buyback-signing-lifetime.mjs';
import {messageTemplateHash} from './buyback-worker-acceptance.mjs';
import {submitV3BuybackTransaction} from '../../server/v3-buyback-transaction.mjs';
export async function runBuybackWorkerChild(values){
assert(values&&Object.getPrototypeOf(values)===Object.prototype&&Object.keys(values).sort().join(',')==='digest,mode,plan');assert(Object.values(Object.getOwnPropertyDescriptors(values)).every(v=>Object.hasOwn(v,'value')));values=Object.freeze({...values});assert(typeof values.plan==='string'&&resolve(values.plan)===values.plan&&/^[a-f0-9]{64}$/.test(values.digest||''));
assert(process.send,'Buyback child requires the parent IPC fault controller.');
assert(['crash','timeout-recovery','recovery'].includes(values.mode));
const bytes=await readFile(values.plan);assert.equal(buybackHash(bytes),values.digest);const spec=requireBuybackProbe(JSON.parse(bytes));
const counters={priceSigningRequests:0,authoritySigningCalls:0,broadcastCalls:0,freshBlockhashCalls:0,quoteCalls:0,confirmationCalls:0,injectedReadTimeouts:0};
let baseStore,stage='connection',lastLifetimeObservation=null;const started=performance.now();
const timing=()=>({stage,elapsedMs:Math.round(performance.now()-started),remainingWindowMs:Date.parse(spec.deadlineAt)-Date.now(),...(lastLifetimeObservation?{lifetimeObservation:lastLifetimeObservation}:{})});
const checkpoint=name=>{stage=name;process.send({type:'stage',...timing(),counters:{...counters}});};
try{
 checkpoint('connection');
 const connection=await buybackProbeConnection();checkpoint('journal');baseStore=await buybackProbeStore({write:true});
 // Preparation, the production route and the final independent proof each
 // verify readiness and settlement. Child admission needs only the journal;
 // repeating chain proofs here consumes the bounded pre-sign watchdog.
 const state=await baseStore.read(),original=state.v3BuybackOrders?.[spec.orderKey];
 const qaOwner=await loadQaSourceProbeOwner({spec,store:baseStore,mode:values.mode});
 const actualQaRequest=qaSourceProbeRequest(qaOwner,{spec,mode:values.mode,origin:process.env.CORS_ORIGIN||'https://funded.vip'}),qaRequest=()=>actualQaRequest;
 const qaBridge=qaOwner&&values.mode==='crash'?createQaProbeBridge({connection,spec,owner:qaOwner,request:actualQaRequest}):null;
 checkpoint('journal-admission');
 if(values.mode==='crash'){
  assert.equal(process.env.FUNDED_BUYBACK_CRASH_LIVE,'devnet-reviewed-single-source');
  assert(!original?.signature,'A pre-existing signed burn cannot be relabelled a new crash.');
  const age=Date.now()-Date.parse(spec.preparedAt);assert(age>=0&&age<300000,'A fresh read-only quote and exact root-reviewed plan are required.');
  assert(Date.now()<Date.parse(spec.deadlineAt)-30000,'The bounded QA pause window has insufficient signing time; leave the source unverified.');
 }else requireBuybackWire(original,spec);
 const store=guardBuybackJournal(baseStore,spec,{original:values.mode==='crash'?undefined:original});
 const actualLatest=connection.getLatestBlockhash.bind(connection),actualContext=connection.getLatestBlockhashAndContext.bind(connection),actualSend=connection.sendRawTransaction.bind(connection),actualStatus=connection.getSignatureStatuses.bind(connection);
 let accepted=null,authority,activeLifetime=null,sealedMessageHash=null,sealedPreflightAt=0,physicalOptions=null;
 const signedOriginalGate=qaBridge?createQaBuybackOriginalGate({store,spec}):createBuybackSignedOriginalGate({store,spec,submit:submitV3BuybackTransaction,archive:async({wire,row})=>{
  assert.equal(values.mode,'crash','Recovery cannot archive a replacement original.');checkpoint('signed-original-archive');
  const record={version:1,kind:'signed-buyback-before-post-sign-submit-guards',row,wireHash:buybackHash(wire),messageHash:buybackHash(requireBuybackWire(row,spec).transaction.message.serialize()),lifetime:activeLifetime,lifetimeObservation:lastLifetimeObservation,lifetimeObservationScope:'last-successful-pre-authority-guard',archivedAt:new Date().toISOString(),sendOptions:{skipPreflight:false,preflightCommitment:'confirmed',maxRetries:2,minContextSlot:activeLifetime.minContextSlot}};
  await awaitDurableBuybackAck(process,record,{type:'signed-original-before-transport',ackType:'ack-signed-original',deadlineAt:spec.deadlineAt});
 }});
 connection.getLatestBlockhash=async(...args)=>{counters.freshBlockhashCalls++;assert.equal(values.mode,'crash','Recovery cannot request a new signing lifetime.');return actualLatest(...args);};
 connection.getLatestBlockhashAndContext=async(...args)=>{counters.freshBlockhashCalls++;assert.equal(values.mode,'crash','Recovery signing lifetime prohibited.');
  assert(counters.freshBlockhashCalls<=(spec.lifetimePolicy==='one-confirmed-after-template-review'?2:1),'Only the explicitly reviewed signing lifetime may be selected.');return actualContext(...args);};
 if(values.mode==='crash'){
  const gate=guardBuybackBroadcast({store,spec,broadcast:async(wire,row)=>{
   const witness=signedOriginalGate.requireArchived(wire,row);
   const sendOptions={skipPreflight:false,preflightCommitment:'confirmed',maxRetries:2,minContextSlot:activeLifetime.minContextSlot};
   const physical=qaBridge?await qaBridge.prepareSend({wire,witness,options:physicalOptions}):null;
   if(physical)lastLifetimeObservation=physical.observation;else lastLifetimeObservation=await verifyBuybackLifetime(connection,activeLifetime,{minimumRemainingBlocks:10,deadlineAt:spec.deadlineAt});
   checkpoint('broadcast');const pendingSend=physical?physical.send():actualSend(wire,sendOptions);counters.broadcastCalls++;assert.equal(counters.broadcastCalls,1);const signature=await pendingSend;
   assert.equal(signature,row.signature);accepted={identity:buybackAttemptIdentity(row),...requireBuybackWire(row,spec)};return signature;
  }});
  connection.sendRawTransaction=async(wire,options)=>{physicalOptions=options;await gate(wire);throw Error('Injected network timeout after actual buyback RPC acknowledgement.');};
  connection.getSignatureStatuses=async(...args)=>{
   if(accepted&&args[0]?.includes(accepted.identity.signature)){
    process.send({type:'submitted-before-worker-confirmation',pid:process.pid,identity:accepted.identity,wireHash:accepted.wireHash,messageHash:accepted.messageHash,...timing(),counters});
    await waitForProbeTermination();
   }counters.confirmationCalls++;return actualStatus(...args);
  };
 }else{
  connection.sendRawTransaction=async()=>{counters.broadcastCalls++;throw Error('Recovery broadcast prohibited.');};
  if(values.mode==='timeout-recovery'){
   const read=connection.getTransaction.bind(connection);connection.getTransaction=async(signature,...args)=>{
    if(signature===original.signature){counters.injectedReadTimeouts++;throw Error('Injected original buyback archival timeout.');}return read(signature,...args);
   };
  }
 }
 const publicAuthority={publicKey:new PublicKey(spec.authority),remoteSign:async()=>{counters.authoritySigningCalls++;throw Error('Recovery authority signing prohibited.');}};
 const getAuthority=()=>{
  if(values.mode!=='crash')return publicAuthority;
  if(!authority){loadServerEnvironment();const signer=createFeeRouterService({store:baseStore,solanaCluster:'devnet',env:process.env}).v3AuthorityKeypair();
   assert(signer?.publicKey?.equals(publicAuthority.publicKey));authority={publicKey:signer.publicKey,remoteSign:async(message,version)=>{
    checkpoint('authority-signing');assert.equal(version,'v0');assert(counters.authoritySigningCalls===0,'The saved authority signature must never be generated again.');
    assert(Date.now()<Date.parse(spec.deadlineAt)-30000,'QA window ended before authority signing.');
    // The request guard separately validated the complete actual message. Both
    // production authority calls must exactly match that authorized message.
    assert.equal(buybackHash(message),spec.authorizedMessageHash);
    if(qaBridge){const permit=await qaBridge.beforeSigner({role:'authority',messageBytes:message});lastLifetimeObservation=permit.observation;permit.check();}else{await checkBuybackUnsigned(connection,spec,new VersionedTransaction(MessageV0.deserialize(message)),{lifetime:activeLifetime});lastLifetimeObservation=await verifyBuybackLifetime(connection,activeLifetime,{minimumRemainingBlocks:20,deadlineAt:spec.deadlineAt});assert(Date.now()<Date.parse(spec.deadlineAt)-30000,'QA window ended during authority preflight.');}
    counters.authoritySigningCalls++;if(typeof signer.remoteSign==='function')return signer.remoteSign(message,version);
    return nacl.sign.detached(message,signer.secretKey);
   }};
  }return authority;
 };
 let response;
 const env={...process.env,FUNDED_V3_BUYBACK_MAX_ORDER_LAMPORTS:spec.maximumVaultDebitLamports};
 const route=createV3BuybackRoutes({body:async()=>({}),store,solanaCluster:'devnet',solanaRpcUrl:'unused-by-injected-factory',env,
  v3AuthorityKeypair:getAuthority,connectionFactory:()=>connection,respond:(_res,status,body)=>{response={status,body};},
  submit:input=>{assert.equal(values.mode,'crash','Recovery cannot submit a replacement original.');if(qaBridge)signedOriginalGate.setSigningEvidence({lifetime:activeLifetime,observation:lastLifetimeObservation});return signedOriginalGate.submit(input);},
  reviewUnsigned:async actual=>{
   assert.equal(values.mode,'crash','Recovery cannot propose another unsigned transaction.');checkpoint('actual-production-review');
   const candidate=productionCandidate({initial:spec,initialPlanDigest:values.digest,...actual});
   candidate.spec.preflight=qaBridge?await qaBridge.preflight({transaction:actual.transaction,actualSpec:candidate.spec,lifetime:actual.lifetime}):await checkBuybackUnsigned(connection,candidate.spec,actual.transaction,{lifetime:actual.lifetime});
   const approved=await waitForProductionApproval(process,candidate,{deadlineAt:spec.deadlineAt});
   Object.assign(spec,approved);assert.equal(buybackHash(actual.transaction.message.serialize()),candidate.messageHash);activeLifetime=actual.lifetime;
   if(spec.lifetimePolicy==='one-confirmed-after-template-review'){
    activeLifetime=await acquireApprovedBuybackLifetime(connection,actual.transaction,{allowFreshSigningLifetime:true,policy:spec.lifetimePolicy});
    assert.equal(messageTemplateHash(actual.transaction.message),candidate.messageTemplateHash,'A signing lifetime cannot change the reviewed instruction template.');
    spec.unsignedTransactionBase64=Buffer.from(actual.transaction.serialize()).toString('base64');spec.signingLifetime=activeLifetime;
   }
   spec.preflight=qaBridge?await qaBridge.preflight({transaction:actual.transaction,lifetime:activeLifetime}):await checkBuybackUnsigned(connection,spec,actual.transaction,{lifetime:activeLifetime});sealedPreflightAt=Date.now();
   lastLifetimeObservation=await verifyBuybackLifetime(connection,activeLifetime,{minimumRemainingBlocks:40,deadlineAt:spec.deadlineAt});
   sealedMessageHash=buybackHash(actual.transaction.message.serialize());
   const seal={version:1,kind:'actual-buyback-signing-lifetime',initialPlanDigest:values.digest,candidateDigest:buybackHash(productionCandidateBytes(candidate)),spec:structuredClone(spec),lifetime:activeLifetime,lifetimeObservation:lastLifetimeObservation,messageHash:sealedMessageHash,wireHash:buybackHash(actual.transaction.serialize())};
   await awaitDurableBuybackAck(process,seal,{type:'signing-lifetime-sealed',ackType:'ack-signing-lifetime-seal',deadlineAt:spec.deadlineAt});
   assert(Date.now()<Date.parse(spec.deadlineAt)-30000,'QA window ended during exact production review.');
   return{lifetime:activeLifetime};
  },
  requestPriceSignature:async(url,init)=>{
   checkpoint('price-signing');assert.equal(values.mode,'crash');assert.equal(counters.priceSigningRequests,0);
   assert(Date.now()<Date.parse(spec.deadlineAt)-30000,'QA window ended before independent price signing.');
   const transaction=VersionedTransaction.deserialize(Buffer.from(JSON.parse(init.body).transaction,'base64'));assert.equal(buybackHash(transaction.message.serialize()),sealedMessageHash);
   spec.authorizedTemplateWire=Buffer.from(transaction.serialize()).toString('base64');spec.authorizedMessageHash=buybackHash(transaction.message.serialize());
   if(qaBridge){const permit=await qaBridge.beforeSigner({role:'price',messageBytes:transaction.message.serialize()});lastLifetimeObservation=permit.observation;permit.check();}else{if(Date.now()-sealedPreflightAt>=5000)await checkBuybackUnsigned(connection,spec,transaction,{lifetime:activeLifetime});lastLifetimeObservation=await verifyBuybackLifetime(connection,activeLifetime,{minimumRemainingBlocks:40,deadlineAt:spec.deadlineAt});assert(Date.now()<Date.parse(spec.deadlineAt)-30000,'QA window ended during price preflight.');}
   counters.priceSigningRequests++;return fetch(url,init);
  },quote:async args=>{checkpoint('quote');counters.quoteCalls++;assert.equal(values.mode,'crash','Recovery quote prohibited.');return quoteV3Buyback(args);}});
 checkpoint('production-route');
 if(values.mode==='timeout-recovery'){
  await route(qaRequest(),{},new URL(`https://funded.vip/api/tokens/${spec.mint}/v3-buyback/${spec.source}`));
  assert(counters.injectedReadTimeouts>0,'Production recovery must encounter the injected original archival timeout.');
  assert.deepEqual(buybackAttemptIdentity((await store.read()).v3BuybackOrders[spec.orderKey]),buybackAttemptIdentity(original));
  for(const name of ['priceSigningRequests','authoritySigningCalls','broadcastCalls','freshBlockhashCalls','quoteCalls'])assert.equal(counters[name],0);
  const routeTimeouts=counters.injectedReadTimeouts;
  checkpoint('independent-proof');await assert.rejects(proveOriginalBuyback({connection,store,spec}));assert(counters.injectedReadTimeouts>routeTimeouts);
 }else{
  const current=(await store.read()).v3BuybackOrders?.[spec.orderKey];
  if(current?.status!=='finalized')await route(qaRequest(),{},new URL(`https://funded.vip/api/tokens/${spec.mint}/v3-buyback/${spec.source}`));
  assert.notEqual(values.mode,'crash','Crash mode must reach real accepted-send confirmation gate.');
  checkpoint('independent-proof');const proof=await proveOriginalBuyback({connection,store,spec});process.send({type:'proof',proof,responseStatus:response?.status??null,...timing()});
 }
 const after=(await store.read()).v3BuybackOrders[spec.orderKey];assert.deepEqual(buybackAttemptIdentity(after),buybackAttemptIdentity(original));
 for(const name of ['priceSigningRequests','authoritySigningCalls','broadcastCalls','freshBlockhashCalls','quoteCalls'])assert.equal(counters[name],0);
 process.send({type:'completed',mode:values.mode,identity:buybackAttemptIdentity(after),counters});
}catch(error){process.send({type:'error',reason:String(error.message).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]').slice(0,300),...timing(),counters});process.exitCode=1;}
finally{await baseStore?.close();process.disconnect();}

}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){assert(process.send,'Buyback child requires the parent IPC fault controller.');const{values}=parseArgs({options:{plan:{type:'string'},digest:{type:'string'},mode:{type:'string'}}});runBuybackWorkerChild({...values}).catch(()=>{console.error('Buyback child refused before application execution.');process.exitCode=1;process.disconnect?.();});}
