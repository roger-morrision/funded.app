// Root-owned one-source acceptance controls. These gates never sign or submit;
// they bind read-only evidence and immutable host lease identity to the caller.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {PROGRAM_ID,PROGRAM_DATA_SHA256,DEVNET_GENESIS_HASH} from './config.mjs';
import {deriveMintRouterV3} from '../../mint-router-v3.js';
const ROLES=['mint','funder','authority','keeper'],STAGES=['fresh-collection-cost-guard','fresh-settlement-cost-guard','fresh-balance-liability-guard'];
const installations=new WeakSet();
const expectedIdentity=expected=>{
 assert(/^[a-f0-9]{40}$/.test(expected?.build||''));
 for(const role of ROLES)assert.equal(new PublicKey(expected[role]).toBase58(),expected[role]);
};
const fresh=(value,now,maxAge,label)=>{const time=Date.parse(value),age=now()-time;assert(Number.isFinite(time)&&age>=0&&age<maxAge,`${label} evidence is stale or absent.`);return time;};
export function requireCurrentCostGuard(row,expected,{now=Date.now}={}){
 expectedIdentity(expected);assert(row?.readOnly===true&&row.costOnly===true&&row.build===expected.build);
 for(const role of ROLES){assert.equal(row[role],expected[role],`Cost ${role} differs from review.`);assert.equal(row.audit?.[role],expected[role],`Balance ${role} differs from review.`);}
 fresh(row.checkedAt,now,30000,'Cost');fresh(row.audit?.checkedAt,now,30000,'Balance/liability');
 for(const name of STAGES){const found=row.stages?.filter(stage=>stage.stage===name);assert.equal(found?.length,1,'Every independent cost stage must be measured once.');
  const start=fresh(found[0].startedAt,now,30000,name),end=fresh(found[0].checkedAt,now,30000,name);assert(start<=end);}
 assert.equal(row.collection?.keeper,expected.keeper);assert.equal(row.settlement?.authority,expected.authority);
 assert(row.collection.capSatisfied===true&&row.collection.feeLamports==='5000'&&row.collection.payerDebitLamports==='5000');
 assert(row.settlement.capSatisfied===true&&BigInt(row.settlement.authorityMaximumLamports)<=5000000n);
 assert(row.audit.liabilitiesMeasured===true&&row.audit.liabilitiesClear===true&&row.audit.authorityPendingLamports==='0');
 assert(BigInt(row.audit.authorityBalanceLamports)-BigInt(row.settlement.authorityMaximumLamports)>=3000000000n);
 assert(BigInt(row.audit.funderBalanceLamports)>=120000000n);
 assert(row.transactionsSigned===0&&row.transactionsSubmitted===0&&row.ledgerWrites===0);return row;
}
export function requireCurrentLeaseProof(proof,lease,expected,{now=Date.now}={}){
 expectedIdentity(expected);assert(lease&&proof?.checked===true&&proof.paused===true&&proof.appPaused===false&&proof.watchdogActive===true);
 for(const name of ['appId','workerId'])assert(/^[a-f0-9]{64}$/.test(expected[name]||''));
 for(const name of ['build','appId','workerId']){assert.equal(lease[name],expected[name]);assert.equal(proof[name],expected[name]);}
 assert.equal(proof.deadlineAt,lease.deadlineAt);assert(Number.isFinite(Date.parse(lease.deadlineAt))&&now()<Date.parse(lease.deadlineAt)-30000,'Bounded lease lacks financial signing time.');
 const start=fresh(proof.startedAt,now,12000,'Host lease'),end=fresh(proof.checkedAt,now,12000,'Host lease');assert(start<=end);
 assert.deepEqual(lease.caps,{buyLamports:'120000000',authorityLamports:'5000000',keeperLamports:'5000',authorityFloorLamports:'3000000000',holdSeconds:285});return proof;
}
const publicSignature=value=>typeof value==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value)?value:null;
const responseStatuses=new Set(['collected','verification-pending','finalized','nothing-to-collect','no-fees','collection-paused',
 'awaiting-automatic-settlement','awaiting-creator-settlement','verification-failed']);
const responseErrors=new Map([
 ['A previous fee collection needs operator reconciliation before retry.','collection-reconciliation-required'],
 ['Settle the existing V3 collection before collecting more fees. No transaction was submitted.','existing-collection-unsettled'],
 ['Fee collection is paused for this mint. Existing collection and settlement records remain available.','collection-paused'],
]);
// Do not retain arbitrary text: even an error/status field may contain auth,
// credentialed URLs, keys or transaction bytes. Only fixed enums and public IDs.
function sourceResponseEvidence(response,operation,mint){
 const row=response?.data,httpStatus=Number.isInteger(response?.status)&&response.status>=100&&response.status<=599?response.status:null;
 const status=responseStatuses.has(row?.status)?row.status:null;
 return{httpStatus,status,response:{kind:httpStatus!==200?'http-error':operation==='collect'
  ?['nothing-to-collect','no-fees'].includes(status)?'empty-collection':publicSignature(row?.signature)?'collection-identity':'malformed-response':operation==='reconcile'?'reconciliation-response':'settlement-response',
  mintMatches:row?.mint===mint,signature:publicSignature(row?.signature),collectionSignature:publicSignature(row?.collectionSignature),
  settlementSignature:publicSignature(row?.settlementSignature),hasSignature:row?.signature!=null,hasError:row?.error!=null,
  errorCode:row?.error==null?null:responseErrors.get(row.error)||'unrecognized-response-error'}};
}
function freshCollectionIdentity(response,mint){
 const row=response?.data;
 if(response?.status!==200||row?.mint!==mint||row.error!=null)return null;
 const amount=row.collectedLamports,positiveAmount=typeof amount==='number'?Number.isSafeInteger(amount)&&amount>0
  :typeof amount==='string'&&/^[1-9]\d{0,15}$/.test(amount)&&BigInt(amount)<=BigInt(Number.MAX_SAFE_INTEGER);
 if(row.status!=='verification-pending'&&!(row.status==='collected'&&row.onchainVerified===true&&positiveAmount))return null;
 const signature=publicSignature(row.signature);
 if(!signature||Object.hasOwn(row,'collectionSignature')&&publicSignature(row.collectionSignature)!==signature)return null;
 return signature;
}
// These are JSON request bodies, not live caller-owned objects. Capture only
// the approved primitive fields before any asynchronous callback can run.
function snapshotSourcePayload(input,fields){
 try{
  if(!input||typeof input!=='object'||Array.isArray(input))return null;
  const prototype=Object.getPrototypeOf(input);if(prototype!==Object.prototype&&prototype!==null)return null;
  const descriptors=Object.getOwnPropertyDescriptors(input),keys=Reflect.ownKeys(descriptors);
  if(keys.length!==fields.length||!fields.every(field=>keys.includes(field)))return null;
  const payload=Object.create(null);
  for(const field of fields){const row=descriptors[field];if(!row.enumerable||!Object.hasOwn(row,'value')||typeof row.value!=='string')return null;payload[field]=row.value;}
  return Object.freeze(payload);
 }catch{return null;}
}
function snapshotPostOptions(options){
 if(options.length===0||options[0]===undefined)return Object.freeze([...options]);
 const first=options[0];assert(first&&typeof first==='object'&&!Array.isArray(first),'Invalid request options.');
 const prototype=Object.getPrototypeOf(first);assert(prototype===Object.prototype||prototype===null,'Invalid request options.');
 const descriptors=Object.getOwnPropertyDescriptors(first),copy=Object.create(null);
 for(const key of Reflect.ownKeys(descriptors)){const row=descriptors[key];assert(Object.hasOwn(row,'value'),'Invalid request options.');copy[key]=row.value;}
 assert((copy.auth===undefined||typeof copy.auth==='boolean')&&(copy.cookie===undefined||typeof copy.cookie==='string')
  &&(copy.timeout===undefined||Number.isFinite(copy.timeout)&&copy.timeout>0),'Invalid request options.');
 return Object.freeze([Object.freeze(copy),...options.slice(1)]);
}
const leaseContext=lease=>({build:lease.build,appId:lease.appId,workerId:lease.workerId,deadlineAt:lease.deadlineAt,caps:{...lease.caps}});
const sameLeaseContext=(current,original)=>current&&['build','appId','workerId','deadlineAt'].every(key=>current[key]===original[key])
 &&Object.keys(current.caps||{}).length===Object.keys(original.caps).length&&Object.entries(original.caps).every(([key,value])=>current.caps[key]===value);
async function withinReconciliationDeadline(work,deadline,now){
 const remaining=deadline-now();assert(remaining>0,'Original reconciliation deadline exhausted.');let timer;
 try{return await Promise.race([work(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Original reconciliation deadline exhausted.')),remaining);})]);}
 finally{clearTimeout(timer);}
}
export function installBuybackSourcePostGuards({ctx,expected,getLease,refreshCost,verifyLease,journal,now=Date.now}){
 expectedIdentity(expected);assert(ctx?.api&&typeof ctx.api.post==='function'&&!installations.has(ctx.api));
 assert([getLease,refreshCost,verifyLease,journal].every(fn=>typeof fn==='function'));
 installations.add(ctx.api);const post=ctx.api.post.bind(ctx.api),admitted=new Set();let source=null,original=null,reconciliationVerified=false,reconcileAttempts=0,reconcileInFlight=false;
 const bound={api:ctx.api,chain:ctx.chain,connection:ctx.chain?.connection,config:ctx.config,programId:ctx.config?.programId,
  programDataSha256:ctx.config?.programDataSha256,appOrigin:ctx.config?.appOrigin,genesis:ctx.genesis};
 const requireReconciliationContext=()=>{
  assert(ctx.api===bound.api&&ctx.chain===bound.chain&&ctx.chain?.connection===bound.connection&&ctx.config===bound.config
   &&ctx.config?.appOrigin===bound.appOrigin&&ctx.config?.programId===bound.programId&&bound.programId===PROGRAM_ID
   &&ctx.config?.programDataSha256===bound.programDataSha256&&bound.programDataSha256===PROGRAM_DATA_SHA256
   &&ctx.genesis===bound.genesis&&bound.genesis===DEVNET_GENESIS_HASH,'Admitted program or context changed.');
  assert(original.programId===PROGRAM_ID&&original.cluster==='devnet'&&original.scope==='per-mint-v3'
   &&original.router===deriveMintRouterV3(PROGRAM_ID,expected.mint).address.toBase58(),'Admitted source program or router differs.');
  assert(sameLeaseContext(getLease(),original.lease),'Original reconciliation lease identity changed.');
  assert(now()<original.deadlineAt,'Original reconciliation context expired.');
 };
 const reconcile=async(input,options)=>{
  const validRequest=input&&input.mint===expected.mint&&input.signature===source;
  const attempt=++reconcileAttempts,deadline=original?.deadlineAt;reconciliationVerified=false;
  await journal({event:'fresh-source-reconciliation-request',operation:'reconcile',mint:expected.mint,collectionSignature:source,
   requestedMintMatches:input?.mint===expected.mint,requestedSignature:publicSignature(input?.signature),attempt,
   deadlineAt:Number.isFinite(deadline)?new Date(deadline).toISOString():null,existingOriginalOnly:true,financialSigning:false});
  assert(source&&original?.status==='verification-pending','Only the newly admitted pending original may be reconciled.');
  assert(validRequest,
   'Reconciliation must name only the exact admitted mint and signature.');
  assert(attempt<=5&&!reconcileInFlight&&now()<deadline,'Original reconciliation count or deadline exhausted.');
  requireReconciliationContext();
  assert(options[0]?.auth===true,'Original reconciliation requires authenticated proof access.');
  const requestedTimeout=options[0].timeout??120000;assert(Number.isFinite(requestedTimeout)&&requestedTimeout>0,'Invalid reconciliation timeout.');
  reconcileInFlight=true;
  try{
   let proof;
   try{const [status,receipt]=await withinReconciliationDeadline(()=>Promise.all([
    bound.connection.getSignatureStatus(source,{searchTransactionHistory:true}),
    bound.connection.getTransaction(source,{commitment:'finalized',maxSupportedTransactionVersion:1})]),deadline,now);
    const keys=receipt?.transaction?.message?.staticAccountKeys||receipt?.transaction?.message?.accountKeys||[];
    proof={finalized:status?.value?.confirmationStatus==='finalized'&&status.value.err===null,
     receiptMatches:receipt?.meta?.err===null&&receipt.transaction?.signatures?.includes(source)===true,
     payerMatches:String(keys[0])===expected.keeper,slot:Number.isSafeInteger(receipt?.slot)&&receipt.slot>0?receipt.slot:null};
   }catch(error){await journal({event:'fresh-source-reconciliation-proof',mint:expected.mint,collectionSignature:source,attempt,readFailed:true,financialSigning:false});throw error;}
   await journal({event:'fresh-source-reconciliation-proof',mint:expected.mint,collectionSignature:source,attempt,...proof,financialSigning:false});
   assert(proof.finalized&&proof.receiptMatches&&proof.payerMatches&&proof.slot,'Exact admitted original is not independently finalized.');
   requireReconciliationContext();
   const narrowedOptions=[{...options[0],timeout:Math.floor(Math.min(requestedTimeout,deadline-now()))},...options.slice(1)];
   let response;
   try{response=await withinReconciliationDeadline(()=>post('/api/keeper/reconcile-v3-collection',input,...narrowedOptions),deadline,now);}
   catch(error){await journal({event:'fresh-source-reconciliation-response',operation:'reconcile',mint:expected.mint,collectionSignature:source,attempt,
    httpStatus:null,status:null,response:{kind:'transport-failure',outcome:'unknown-read-same-original'},financialSigning:false,proofStateWritePossible:true});throw error;}
   const evidence=sourceResponseEvidence(response,'reconcile',expected.mint),row=response?.data;
   await journal({event:'fresh-source-reconciliation-response',operation:'reconcile',mint:expected.mint,collectionSignature:source,attempt,...evidence,
    programMatches:row?.programId===original.programId,routerMatches:row?.router===original.router,
    financialSigning:false,proofStateWritePossible:true});
   requireReconciliationContext();
   // These responses may reread only this same original through postRetry.
   if([429,502,503,504].includes(response?.status))return response;
   assert(freshCollectionIdentity(response,expected.mint)===source&&row.status==='collected'&&row.programId===original.programId
    &&row.router===original.router&&row.cluster==='devnet'&&row.scope==='per-mint-v3','Reconciliation response differs from the exact admitted original.');
   reconciliationVerified=true;return response;
  }finally{reconcileInFlight=false;}
 };
 ctx.api.post=async(path,input,...options)=>{
  if(path==='/api/keeper/reconcile-v3-collection')return reconcile(snapshotSourcePayload(input,['mint','signature']),snapshotPostOptions(options));
  const operation=path==='/api/keeper/collect'?'collect':path==='/api/keeper/settle-v3'?'settle':null;
  if(!operation)return post(path,input,...options);
  input=snapshotSourcePayload(input,operation==='collect'?['mint']:['mint','collectionSignature']);
  assert(input,'Protected operation requires its exact plain JSON payload.');
  options=snapshotPostOptions(options);
  assert.equal(input.mint,expected.mint);assert(!admitted.has(operation),'Only one collection and one settlement POST are admitted.');admitted.add(operation);
  if(operation==='settle')assert(source&&input.collectionSignature===source&&(original?.status!=='verification-pending'||reconciliationVerified),'Settlement must use the finalized original admitted collection.');
  const cost=await refreshCost({operation,mint:expected.mint,collectionSignature:source});requireCurrentCostGuard(cost,expected,{now});
  const proof=await verifyLease({lease:getLease(),expected,operation});requireCurrentLeaseProof(proof,getLease(),expected,{now});
  await journal({event:'fresh-source-operation-admission',operation,mint:expected.mint,collectionSignature:source,cost,leaseProof:proof});
  // No awaited work may appear between these final checks and the actual POST.
  requireCurrentCostGuard(cost,expected,{now});requireCurrentLeaseProof(proof,getLease(),expected,{now});
  const admittedLease=operation==='collect'?leaseContext(getLease()):null;
  let response;
  try{response=await post(path,input,...options);}catch(error){
   await journal({event:'fresh-source-operation-response',operation,mint:expected.mint,collectionSignature:source,httpStatus:null,status:null,
    response:{kind:'transport-failure',outcome:'unknown-reconcile-original'}});throw error;
  }
  const candidate=operation==='collect'?freshCollectionIdentity(response,expected.mint):source;
  const evidence=sourceResponseEvidence(response,operation,expected.mint);
  await journal({event:'fresh-source-operation-response',operation,mint:expected.mint,collectionSignature:candidate,...evidence,
   settlementSignature:evidence.response.settlementSignature});
  if(operation==='collect'){
   assert(candidate,'Collection response lacks a fresh bound identity; reconcile the original response/journal before any further operation.');
   source=candidate;const row=response.data;original={status:row.status,programId:row.programId,router:row.router,cluster:row.cluster,scope:row.scope,
    lease:admittedLease,deadlineAt:Math.min(now()+120000,Date.parse(admittedLease.deadlineAt)-30000)};
  }
  return response;
 };return{get collectionSignature(){return source;}};
}
export function createBuybackSourceSigningGuard({expected,getLease,verifyLease,journal,now=Date.now}){
 expectedIdentity(expected);assert(typeof getLease==='function'&&typeof verifyLease==='function');
 return async({mint,payer,quoteExpiresAt})=>{
  assert.equal(mint,expected.mint);assert.equal(payer,expected.funder);
  const proof=await verifyLease({lease:getLease(),expected,operation:'buy-signing'});
  if(journal)await journal({event:'fresh-source-final-financial-signing-admission',mint,payer,quoteExpiresAt,leaseProof:proof});
  requireCurrentLeaseProof(proof,getLease(),expected,{now});
  assert(Date.parse(quoteExpiresAt)>now()+15000,'Reviewed quote expired before financial transaction signing.');
 };
}
