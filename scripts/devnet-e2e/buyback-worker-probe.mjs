import{requireQaInertBinding,takeQaPrestartedChild}from'./qa-source-inert-v5.mjs';
import{loadQaSourceProbeOwner}from'./qa-source-owner-v4.mjs';
import assert from 'node:assert/strict';import {fork} from 'node:child_process';
import {parseArgs} from 'node:util';import {readFile,mkdir,open,rename,realpath} from 'node:fs/promises';
import {resolve,dirname,basename} from 'node:path';import {randomBytes} from 'node:crypto';import {fileURLToPath} from 'node:url';
import {buybackHash,requireBuybackProbe,requireBuybackWire,actualBuybackCrashEstablished} from './buyback-worker-acceptance.mjs';
import {VersionedTransaction} from '@solana/web3.js';
import {buybackProbeStore,buybackProbeConnection,prepareBuybackProbe} from './buyback-worker-runtime.mjs';
import {productionCandidateBytes,requireProductionSpec} from './buyback-production-review.mjs';
export const recoveryBuybackEnvironment=env=>Object.fromEntries(['PATH','SystemRoot','WINDIR','TEMP','TMP','HOME','SOLANA_CLUSTER','SOLANA_RPC_URL','SOLANA_RPC_URL_FILE',
 'DATABASE_URL','DATABASE_URL_FILE','DATABASE_SSL','DATABASE_CA_CERT_PATH','CORS_ORIGIN','FUNDED_BUILD_ID','FUNDED_V3_BUYBACK_ENABLED','FUNDED_V3_FEE_ROUTER_PROGRAM_ID',
 'FUNDED_DEVNET_QA_SOURCE_CONTROL_DIR','FUNDED_DEVNET_QA_SOURCE_CONTROL_CODE_GO_SHA256','FUNDED_DEVNET_QA_SOURCE_FENCE_DATABASE_SHA256','AUTOMATIC_REWARD_STORE_PATH','FUNDED_DEVNET_QA_SOURCE_AUTHORITY','FUNDED_DEVNET_QA_SOURCE_KEEPER','FUNDED_DEVNET_QA_REWARD_FILE_PATH_SHA256','FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED','FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_FILE','FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_SHA256','FUNDED_DEVNET_QA_SOURCE_FENCE_DATABASE_SHA256','FUNDED_V3_PROGRAM_DATA_SHA256','FUNDED_V3_BUYBACK_LOOKUP_TABLE','FUNDED_V3_SETTLEMENT_ENABLED','FUNDED_V3_CURVE_BUYBACK_ENABLED'].filter(key=>env[key]!==undefined).map(key=>[key,env[key]]));
async function durable(path,value,{exclusive=false}={}){
 const temporary=exclusive?path:path+'.part',file=await open(temporary,exclusive?'wx':'w',0o600);
 try{await file.writeFile(JSON.stringify(value,null,2)+'\n');await file.sync();}finally{await file.close();}
 if(!exclusive)await rename(temporary,path);
}
async function forkProbeChild(spec,planPath,digest,mode,onAccepted=async()=>{},onCandidate,onLifetimeSeal,onSignedOriginal){
 const env=mode==='crash'?process.env:recoveryBuybackEnvironment(process.env);
 const processHandle=fork(fileURLToPath(new URL('./buyback-worker-child.mjs',import.meta.url)),['--plan',planPath,'--digest',digest,'--mode',mode],{env,stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});
 const timeout=mode==='crash'?Math.min(180000,Math.max(1,Date.parse(spec.deadlineAt)-Date.now())):180000;
 return observeBuybackProbeChild(processHandle,{mode,timeout,onAccepted,onCandidate,onLifetimeSeal,onSignedOriginal});
}
export function observeBuybackProbeChild(processHandle,{mode,timeout,onAccepted=async()=>{},onCandidate=async()=>{throw Error('Exact production candidate review is required.');},
 onLifetimeSeal=async()=>{throw Error('Durable signing-lifetime seal is required.');},onSignedOriginal=async()=>{throw Error('Independent signed-original archive is required.');}}){
 return new Promise((resolveResult,reject)=>{
  const messages=[],seals=new Map();let killed=false,diagnostic='',failure=null,timedOut=false,settled=false,pendingAcceptance=null,pendingCandidate=null;
  const result=(code=null,signal=null)=>({mode,killedChild:killed&&signal==='SIGKILL',killedPid:killed?processHandle.pid:null,pid:processHandle.pid,exitCode:code,signal,timedOut,messages});
  const fail=(error,detail)=>{if(settled)return;settled=true;error.probeChildResult=detail;reject(error);};
  const timer=setTimeout(()=>{timedOut=true;failure=Error('Only the probe child timed out; retain the production journal and use --recover.');processHandle.kill('SIGKILL');},timeout);
  processHandle.stderr.on('data',bytes=>{diagnostic=(diagnostic+String(bytes)).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]').slice(-1000);});
  processHandle.on('message',message=>{
   messages.push(message);
   if(['signing-lifetime-sealed','signed-original-before-transport'].includes(message.type)){
    if(mode!=='crash'||seals.has(message.type)){failure=Error('A durable buyback seal cannot be replaced.');processHandle.kill('SIGKILL');return;}
    const lifetime=message.type==='signing-lifetime-sealed',callback=lifetime?onLifetimeSeal:onSignedOriginal;
    const pending=Promise.resolve().then(()=>callback(message)).then(()=>{if(!settled&&!timedOut)processHandle.send({type:lifetime?'ack-signing-lifetime-seal':'ack-signed-original',digest:message.digest});})
     .catch(error=>{failure=error;processHandle.kill('SIGKILL');});seals.set(message.type,pending);
   }
   if(message.type==='production-unsigned-candidate'){
    if(mode!=='crash'||pendingCandidate){failure=Error('Only one production unsigned candidate may be reviewed.');processHandle.kill('SIGKILL');return;}
    pendingCandidate=Promise.resolve().then(()=>onCandidate(message)).then(approval=>{if(!settled&&!timedOut)processHandle.send({type:'approve-production-candidate',...approval});})
     .catch(error=>{failure=error;processHandle.kill('SIGKILL');});
   }
   if(mode==='crash'&&message.type==='submitted-before-worker-confirmation'&&!pendingAcceptance){
    pendingAcceptance=Promise.resolve().then(async()=>{
     assert.equal(message.counters.broadcastCalls,1);assert.equal(message.counters.confirmationCalls,0);
     assert.equal(message.pid,processHandle.pid);
     await onAccepted(message);if(!settled&&!timedOut)killed=processHandle.kill('SIGKILL');
    }).catch(error=>{failure=error;processHandle.kill('SIGKILL');});
   }
  });
  processHandle.on('error',async error=>{clearTimeout(timer);await pendingCandidate;await Promise.all(seals.values());await pendingAcceptance;fail(error,result());});
  processHandle.on('exit',async(code,signal)=>{clearTimeout(timer);await pendingCandidate;await Promise.all(seals.values());await pendingAcceptance;if(settled)return;const detail=result(code,signal);
   if(!failure&&mode==='crash'&&detail.killedChild){settled=true;return resolveResult(detail);}
   const complete=messages.find(row=>row.type==='completed');if(!failure&&code===0&&complete){settled=true;return resolveResult(detail);}
   fail(failure||Error(messages.find(row=>row.type==='error')?.reason||diagnostic||'Probe child exited without its required acceptance boundary.'),detail);
  });
 });
}
export async function runBuybackWorkerProbe(values,{binding=null}={}){
 assert(values&&Object.getPrototypeOf(values)===Object.prototype);assert(Object.keys(values).every(k=>['prepare','run','recover','mint','source','qa-artifact','directory','plan','digest','deadline','authority-cap','vault-cap','one-fresh-signing-lifetime'].includes(k)));assert(Object.values(Object.getOwnPropertyDescriptors(values)).every(v=>Object.hasOwn(v,'value')));values=Object.freeze({...values});
 if(binding)requireQaInertBinding(binding,{role:'qa-buyback-parent',mode:values.recover?'retention':'fresh'});else assert(!process.env.FUNDED_DEVNET_QA_SOURCE_CONTROL_DIR,'Configured isolation requires the prestarted private probe parent.');
 let recovered=0;const child=async(spec,plan,digest,mode,...callbacks)=>{if(!binding)return forkProbeChild(spec,plan,digest,mode,...callbacks);const role=mode==='crash'?'qa-buyback-crash':mode==='timeout-recovery'?'qa-buyback-timeout':recovered++===0?'qa-buyback-recovery':'qa-buyback-duplicate',processHandle=takeQaPrestartedChild(binding,{role,plan,digest});return observeBuybackProbeChild(processHandle,{mode,timeout:mode==='crash'?Math.min(180000,Math.max(1,Date.parse(spec.deadlineAt)-Date.now())):180000,onAccepted:callbacks[0],onCandidate:callbacks[1],onLifetimeSeal:callbacks[2],onSignedOriginal:callbacks[3]});};
 assert.equal([values.prepare,values.run,values.recover].filter(Boolean).length,1,'Choose exactly one explicit prepare/run/recover mode.');
 assert.equal(process.env.SOLANA_CLUSTER,'devnet');
 if(values['one-fresh-signing-lifetime'])assert(values.prepare,'Signing-lifetime policy must be bound in the initial reviewed plan.');
 if(values.prepare){
  assert(values.mint&&values.source&&values['qa-artifact']&&values.directory);const store=await buybackProbeStore();
  try{const connection=await buybackProbeConnection(),spec=await prepareBuybackProbe({store,connection,mint:values.mint,source:values.source,qaArtifact:values['qa-artifact'],
   deadlineAt:values.deadline,maximumAuthorityDebitLamports:values['authority-cap']||'5000000',maximumVaultDebitLamports:values['vault-cap']||'100000'});
   if(values['one-fresh-signing-lifetime'])spec.lifetimePolicy='one-confirmed-after-template-review';
   spec.runId=randomBytes(8).toString('hex');spec.directory=resolve(values.directory,'funded-buyback-worker-crash-'+spec.runId);await mkdir(spec.directory,{recursive:false,mode:0o700});
   const qaOwner=await loadQaSourceProbeOwner({spec,store,mode:'crash'});if(qaOwner)spec.qaSourceIsolation=qaOwner.public;
   const planPath=resolve(spec.directory,'plan.json');await durable(planPath,spec,{exclusive:true});const digest=buybackHash(await readFile(planPath));
   const result={mode:'read-only-prepare',planPath,digest,spec,transactionsSigned:0,transactionsSubmitted:0};console.log(JSON.stringify(result));return result;
  }finally{await store.close();}return;
 }
 assert(values.plan&&/^[a-f0-9]{64}$/.test(values.digest||''));const planPath=resolve(values.plan),bytes=await readFile(planPath);assert.equal(buybackHash(bytes),values.digest);
 const spec=requireBuybackProbe(JSON.parse(bytes));assert.equal(await realpath(dirname(planPath)),spec.directory);assert.equal(basename(spec.directory),'funded-buyback-worker-crash-'+spec.runId);
 if(values.run)assert.equal(process.env.FUNDED_BUYBACK_CRASH_LIVE,'devnet-reviewed-single-source','Live financial acceptance awaits the exact public plan and root budget approval.');
 const path=resolve(spec.directory,'report.json');let previous={};
 if(values.run)try{await readFile(path);assert.fail('An existing report must use --recover; never replace an unknown attempt.');}catch(error){assert.equal(error.code,'ENOENT');}
 if(values.recover)try{previous=JSON.parse(await readFile(path,'utf8'));assert.equal(previous.planDigest,values.digest);}catch(error){if(error.code!=='ENOENT')throw error;}
 const report={...previous,mode:values.run?'actual-accepted-send-crash':'original-recovery',planDigest:values.digest,scope:'one-real-source-production-buyback-journal',venue:spec.venue,startedAt:previous.startedAt||new Date().toISOString(),status:'incomplete'};
 let executionSpec=spec,executionPlanPath=planPath,executionDigest=values.digest,reviewedProductionSpec=null;
 if(values.recover&&previous.approvedProductionPlan){const approved=previous.approvedProductionPlan;assert.equal(dirname(resolve(approved.path)),spec.directory);
  const saved=await readFile(approved.path);assert.equal(buybackHash(saved),approved.digest);executionSpec=requireProductionSpec(spec,JSON.parse(saved));executionPlanPath=approved.path;executionDigest=approved.digest;}
 await durable(path,report);let stage;
 try{
  if(values.run){stage='crash';report.crash=await child(spec,planPath,values.digest,'crash',async message=>{report.acceptedSendBoundary=message;await durable(path,report);},async message=>{
   const candidate=message.candidate;assert.equal(candidate.initialPlanDigest,values.digest);requireProductionSpec(spec,candidate.spec);
   reviewedProductionSpec=candidate.spec;
   assert.equal(buybackHash(productionCandidateBytes(candidate)),message.candidateDigest);
   const proposalPath=resolve(spec.directory,'production-candidate.json');await durable(proposalPath,candidate,{exclusive:true});
   report.productionCandidate={path:proposalPath,digest:message.candidateDigest,messageHash:candidate.messageHash};await durable(path,report);
   console.log(JSON.stringify({event:'production-candidate-awaiting-root',candidateDigest:message.candidateDigest,messageHash:candidate.messageHash,initialPlanDigest:values.digest,source:spec.source,build:process.env.FUNDED_BUILD_ID,candidate}));
   const approvalPath=resolve(spec.directory,'production-approval.json'),until=Math.min(Date.parse(spec.deadlineAt)-30000,Date.now()+60000);let approval;
   while(Date.now()<until){try{approval=JSON.parse(await readFile(approvalPath,'utf8'));break;}catch(error){if(error.code!=='ENOENT')throw error;}await new Promise(resolve=>setTimeout(resolve,100));}
   assert(approval,'Exact production approval timed out; no signing authorized.');assert.equal(approval.action,'approve-production-candidate');assert.equal(approval.candidateDigest,message.candidateDigest);
   assert.equal(approval.messageHash,candidate.messageHash);assert.equal(approval.initialPlanDigest,values.digest);assert.equal(approval.source,spec.source);assert.equal(approval.build,process.env.FUNDED_BUILD_ID);
   if(spec.lifetimePolicy==='one-confirmed-after-template-review')assert.equal(approval.allowFreshSigningLifetime,true,'Explicit root one-fresh-lifetime approval is required.');
   assert(Date.now()<Date.parse(spec.deadlineAt)-30000,'Original signing window expired during review.');
   executionSpec=requireProductionSpec(spec,candidate.spec);executionPlanPath=resolve(spec.directory,'approved-production-plan.json');await durable(executionPlanPath,executionSpec,{exclusive:true});executionDigest=buybackHash(await readFile(executionPlanPath));
   report.approvedProductionPlan={path:executionPlanPath,digest:executionDigest,candidateDigest:message.candidateDigest,messageHash:candidate.messageHash};await durable(path,report);
   return{candidateDigest:message.candidateDigest,messageHash:candidate.messageHash,allowFreshSigningLifetime:approval.allowFreshSigningLifetime===true};
  },async message=>{
   const seal=message.record;assert(reviewedProductionSpec);assert.equal(seal.initialPlanDigest,values.digest);assert.equal(seal.candidateDigest,report.productionCandidate.digest);
   requireProductionSpec(reviewedProductionSpec,seal.spec);assert.equal(seal.spec.messageTemplateHash,reviewedProductionSpec.messageTemplateHash);assert.deepEqual(seal.spec.quote,reviewedProductionSpec.quote);
   if(spec.lifetimePolicy!=='one-confirmed-after-template-review')assert.equal(seal.spec.unsignedTransactionBase64,reviewedProductionSpec.unsignedTransactionBase64);
   const tx=VersionedTransaction.deserialize(Buffer.from(seal.spec.unsignedTransactionBase64,'base64'));assert.equal(tx.message.recentBlockhash,seal.lifetime.blockhash);assert.equal(buybackHash(tx.message.serialize()),seal.messageHash);
   assert.equal(buybackHash(productionCandidateBytes(seal)),message.digest);assert.equal(seal.lifetime.commitment,'confirmed');
   await durable(resolve(spec.directory,'signing-lifetime-seal.json'),seal,{exclusive:true});executionSpec=seal.spec;executionPlanPath=resolve(spec.directory,'sealed-production-plan.json');
   await durable(executionPlanPath,executionSpec,{exclusive:true});executionDigest=buybackHash(await readFile(executionPlanPath));report.approvedProductionPlan={path:executionPlanPath,digest:executionDigest,candidateDigest:seal.candidateDigest,messageHash:seal.messageHash};
   report.signingLifetimeSeal={path:resolve(spec.directory,'signing-lifetime-seal.json'),digest:message.digest,lifetime:seal.lifetime,messageHash:seal.messageHash};await durable(path,report);
  },async message=>{
   const record=message.record,saved=requireBuybackWire(record.row,executionSpec);assert.equal(saved.wireHash,record.wireHash);assert.equal(saved.messageHash,record.messageHash);assert.equal(buybackHash(productionCandidateBytes(record)),message.digest);
   const originalPath=resolve(spec.directory,'original-signed-attempt.json');await durable(originalPath,record,{exclusive:true});
   report.originalSignedAttempt={path:originalPath,digest:message.digest,signature:record.row.signature,wireHash:record.wireHash,messageHash:record.messageHash};await durable(path,report);
  });await durable(path,report);}
  stage='timeout';report.timeout=await child(executionSpec,executionPlanPath,executionDigest,'timeout-recovery');await durable(path,report);
  stage='recovery';report.recovery=await child(executionSpec,executionPlanPath,executionDigest,'recovery');await durable(path,report);
  stage='duplicate';report.duplicate=await child(executionSpec,executionPlanPath,executionDigest,'recovery');
  const proof=report.recovery.messages.find(message=>message.type==='proof')?.proof,duplicate=report.duplicate.messages.find(message=>message.type==='proof')?.proof;
  assert(proof&&duplicate&&proof.signature===duplicate.signature&&proof.wireHash===duplicate.wireHash&&proof.messageHash===duplicate.messageHash);
  if(report.acceptedSendBoundary){const submitted=report.acceptedSendBoundary;assert.equal(proof.signature,submitted.identity.signature);assert.equal(proof.wireHash,submitted.wireHash);}
  report.actualCrashAcceptance=actualBuybackCrashEstablished(report,proof);
  report.status=report.actualCrashAcceptance?'verified':'original-proof-verified-fault-not-established';report.completedAt=new Date().toISOString();
  report.limits='Real source and production route/journal. One child accepted-send fault, not an app-container crash or post-migration acceptance unless actual venue is amm. Initial normal production route may request two identical authority signatures; recovery requests none.';
 }catch(error){if(stage&&error.probeChildResult)report[stage]=error.probeChildResult;report.error=String(error.message).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]').slice(0,400);process.exitCode=1;}
 await durable(path,report);const result={reportPath:path,...report};console.log(JSON.stringify(result));return result;
}
async function main(){const{values}=parseArgs({options:{prepare:{type:'boolean'},run:{type:'boolean'},recover:{type:'boolean'},mint:{type:'string'},source:{type:'string'},'qa-artifact':{type:'string'},directory:{type:'string'},plan:{type:'string'},digest:{type:'string'},deadline:{type:'string'},'authority-cap':{type:'string'},'vault-cap':{type:'string'},'one-fresh-signing-lifetime':{type:'boolean'}}});return runBuybackWorkerProbe({...values});}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(String(error.message).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]'));process.exitCode=1;});
