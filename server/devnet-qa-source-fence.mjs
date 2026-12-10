import assert from 'node:assert/strict';
import {createHash,timingSafeEqual} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {v3BuybackSourceSpent} from './v3-buyback-orders.mjs';
import{getQaRootControl}from'./devnet-qa-root-control.mjs';

export const QA_SOURCE_META='__devnet_qa_source_fences_v1';
export const QA_SOURCE_MINT='Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6';
export const QA_SOURCE_GENESIS='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const configurations=new WeakMap(),proofBrands=new WeakMap(),canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
export const qaSourceDigest=v=>createHash('sha256').update(Buffer.isBuffer(v)||typeof v==='string'?v:JSON.stringify(canonical(v))).digest('hex');
const exact=(v,keys)=>assert(v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).sort().join(',')===[...keys].sort().join(','),'Unknown or missing QA fence fields.');
const hex=(v,n)=>typeof v==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(v),sig=v=>typeof v==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(v);
const copy=v=>structuredClone(v),CAPS=Object.freeze({buyLamports:'120000000',authorityLamports:'5000000',keeperLamports:'5000',authorityFloorLamports:'3000000000',holdSeconds:285});
const COMMANDS=Object.freeze({'buyback-worker':['node','scripts/run-v3-buyback-worker.mjs'],'fee-collector':['node','scripts/run-fee-collector.mjs']});
export function qaSourceFenceConfiguration({env=process.env,manifest}){
 if(env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED!=='true')return null;
 assert.equal(env.SOLANA_CLUSTER,'devnet','QA source fencing is Devnet only.');
 const rootMode=env.FUNDED_DEVNET_QA_SOURCE_CONTROL_DIR!==undefined||env.FUNDED_DEVNET_QA_SOURCE_CONTROL_CODE_GO_SHA256!==undefined,control=rootMode?getQaRootControl({env}):null,bound=control?.requireBound({mode:'metadata'});if(bound)assert.deepEqual(manifest,bound.manifest,'Root control manifest differs.');
 exact(manifest,['descriptor','capabilityHash']);const d=manifest.descriptor;
 exact(d,['version','cluster','caseId','mint','build','image','appId','leaseId','leaseDigest','issuedAt','deadlineAt','caps','roles','deployment']);
 exact(d.deployment,['cluster','genesisHash','programId','programDataSha256','authority','keeper','rewardFilePathSha256']);assert(d.deployment.cluster==='devnet'&&d.deployment.genesisHash===QA_SOURCE_GENESIS&&hex(d.deployment.programDataSha256,64)&&hex(d.deployment.rewardFilePathSha256,64));for(const k of['programId','authority','keeper'])assert(new PublicKey(d.deployment[k]).toBase58()===d.deployment[k]);assert.notEqual(d.deployment.keeper,d.deployment.authority);assert.equal(d.deployment.programId,env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID);assert.equal(d.deployment.programDataSha256,env.FUNDED_V3_PROGRAM_DATA_SHA256);assert.equal(d.deployment.authority,env.FUNDED_DEVNET_QA_SOURCE_AUTHORITY);assert.equal(d.deployment.keeper,env.FUNDED_DEVNET_QA_SOURCE_KEEPER);assert.equal(d.deployment.rewardFilePathSha256,env.FUNDED_DEVNET_QA_REWARD_FILE_PATH_SHA256);
 assert(d.version===1&&d.cluster==='devnet'&&d.mint===QA_SOURCE_MINT&&hex(d.caseId,16)&&hex(d.build,40)&&hex(d.appId,64)&&hex(d.leaseId,32)&&hex(d.leaseDigest,64));
 assert.equal(d.build,env.FUNDED_BUILD_ID);assert(/^sha256:[a-f0-9]{64}$/.test(d.image));assert(hex(manifest.capabilityHash,64));assert.deepEqual(d.caps,CAPS);
 const issued=Date.parse(d.issuedAt),deadline=Date.parse(d.deadlineAt);assert(Number.isFinite(issued)&&new Date(issued).toISOString()===d.issuedAt&&new Date(deadline).toISOString()===d.deadlineAt&&deadline-issued===285000,'The original host lease must be exactly285s.');
 assert(Array.isArray(d.roles)&&d.roles.length===2);assert.deepEqual(d.roles.map(r=>r.service),Object.keys(COMMANDS));
 for(const r of d.roles){exact(r,['service','id','image','command']);assert(hex(r.id,64)&&r.image===d.image);assert.deepEqual(r.command,COMMANDS[r.service]);}
 assert(new Set([d.appId,...d.roles.map(r=>r.id)]).size===3);
 const manifestHash=qaSourceDigest(manifest);assert.equal(manifestHash,bound?bound.manifestHash:env.FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_SHA256,'Only the exact root-reviewed source fence is admitted.');
 const configuration=Object.freeze({manifest:copy(manifest),manifestHash});configurations.set(configuration,{control,bound:bound?copy(bound):null});return configuration;
}
export function requireQaSourceFenceConfiguration(configuration){assert(configurations.has(configuration)&&configuration.manifestHash===qaSourceDigest(configuration.manifest),'Actual validated source configuration required.');return configuration;}
export function qaSourceConfigurationControl(configuration){requireQaSourceFenceConfiguration(configuration);const value=configurations.get(configuration).bound;return value?Object.freeze(copy(value)):null;}
export function requireQaSourceBoundControl(configuration){requireQaSourceFenceConfiguration(configuration);const e=configurations.get(configuration);return e.control?e.control.requireBound({manifestHash:configuration.manifestHash,mode:'metadata'}):null;}
export function requireQaSourceArmedControl(configuration){requireQaSourceFenceConfiguration(configuration);const e=configurations.get(configuration);return e.control?e.control.requireArmed({manifestHash:configuration.manifestHash,identityHash:e.bound.identityHash}):null;}
const readMeta=state=>state.communityExecutions?.[QA_SOURCE_META]||{version:1,cases:{},tickets:{}};
const mutable=state=>{state.communityExecutions||={};return state.communityExecutions[QA_SOURCE_META]||={version:1,cases:{},tickets:{}};};
const dFor=c=>{requireQaSourceFenceConfiguration(c);return c.manifest.descriptor;};
const active=(row,now)=>row?.status==='active'&&now<Date.parse(row.descriptor.deadlineAt);
// Expiry stops new work; it does not prove old wires absent or clear ownership.
const current=(state,mint,_now)=>Object.values(readMeta(state).cases).find(row=>row.descriptor.mint===mint&&!['released','expired'].includes(row.status));
// Missing is permitted. A present malformed value is never an absence sentinel.
export function qaSourceCollectionAlert(state,mint){
 const alerts=state.alerts;if(alerts===undefined)return null;
 assert(alerts&&Object.getPrototypeOf(alerts)===Object.prototype,'Malformed collection alert bucket.');
 const key='fee-collect:'+mint;if(!Object.hasOwn(alerts,key))return null;
 const alert=alerts[key];assert(alert&&Object.getPrototypeOf(alert)===Object.prototype,'Malformed present collection alert.');return alert;
}
function financialSnapshot(state,mint){
 const buckets=['collections','v3Settlements','v3MintAutomationInitializations','v3BuybackOrders','v3AgencyExecutions','v3AgencyPromotions','v3CommunityFunding','v3CreatorRewardFunding','v3HolderRewardFunding','v3CreatorWalletPayout','v3ReferralPayouts','v3OperationsPayout','v3XClaims'];
 const result={launch:state.launches?.[mint]||null,alert:qaSourceCollectionAlert(state,mint)};
 for(const b of buckets)result[b]=Object.fromEntries(Object.entries(state[b]||{}).filter(([,r])=>r?.mint===mint||r?.intent?.mint===mint));
 result.tickets=Object.fromEntries(Object.entries(readMeta(state).tickets).filter(([,r])=>r.mint===mint));return result;
}
function assertQuiescent(snapshot,state,mint){
 assert(snapshot.launch?.cluster==='devnet'&&snapshot.launch.onchainVerified===true&&snapshot.launch.pumpFeeRoute?.scope==='per-mint-v3'&&snapshot.launch.pumpFeeRoute.verified===true,'Verified selected Devnet launch required.');
 const a=snapshot.alert;assert(a===null||['complete','nothing-to-collect','no-fees'].includes(a.status)||a.status==='retryable-before-submission'&&a.transactionSubmitted===false&&!a.signature,'Existing collection lock requires reconciliation.');
 assert(!Object.values(snapshot.tickets).some(t=>!['finalized','unsigned-refused'].includes(t.status)),'Existing in-flight admission requires original reconciliation.');
 for(const[b,rows]of Object.entries(snapshot)){
  if(['launch','alert','tickets'].includes(b))continue;
  for(const[key,row]of Object.entries(rows)){
   assert(b!=='v3XClaims','X paid/payment and reward-file original proofs require the explicit maintained contract; source admission is unsupported.');
   if(b==='collections'&&row.status==='collected'){
    const settled=state.v3Settlements?.[row.signature],budget=settled?.allocationPlan?.protocol?.buybackLamports;
    assert(row.onchainVerified===true&&settled?.status==='finalized'&&budget!==undefined&&BigInt(budget)<=v3BuybackSourceSpent(state,row.signature,row.programId),'An existing collection has an unspent or unverified allocation.');
   }else assert(row.status==='finalized'||row.status==='no-fees'&&row.onchainVerified===true,'A queued/preparing/unverified original blocks acquisition: '+b+':'+key);
   const signature=row.signature||row.settlementSignature;assert(sig(signature),'Every prior financial row requires an exact original signature.');
  }
 }
}
export async function verifyQaMintQuiescence({store,connection,configuration,now=Date.now}){
 const d=dFor(configuration),started=now();assert.equal(await connection.getGenesisHash(),QA_SOURCE_GENESIS);const state=await store.read(),snapshot=financialSnapshot(state,d.mint);assertQuiescent(snapshot,state,d.mint);
 const signatures=[...new Set(Object.entries(snapshot).flatMap(([b,rows])=>['launch','alert'].includes(b)?[]:b==='tickets'?Object.values(rows).map(t=>t.responseSignature||t.original?.signature).filter(Boolean):Object.values(rows).map(r=>r.signature||r.settlementSignature)))];assert(signatures.length<=128,'Bounded source audit exhausted.');
 for(let i=0;i<signatures.length;i+=16){const chunk=signatures.slice(i,i+16),result=await connection.getSignatureStatuses(chunk,{searchTransactionHistory:true});assert(result.value?.length===chunk.length);for(let j=0;j<chunk.length;j++){const status=result.value[j];assert(status?.confirmationStatus==='finalized'&&status.err===null&&Number.isSafeInteger(status.slot),'Prior original is not successfully finalized.');const tx=await connection.getTransaction(chunk[j],{commitment:'finalized',maxSupportedTransactionVersion:1});assert(tx?.meta?.err===null&&tx.slot===status.slot&&tx.transaction.signatures[0]===chunk[j],'Prior original transaction and status disagree.');}}
 const ended=now();assert(ended>=started&&ended-started<30000,'Quiescence work became stale.');const proof={version:1,mint:d.mint,manifestHash:configuration.manifestHash,stateHash:qaSourceDigest(snapshot),startedAt:started,checkedAt:ended,signatures};proofBrands.set(proof,qaSourceDigest(proof));return proof;
}
export function acquireQaSourceFence(state,{configuration,proof,now=Date.now()}){
 const d=dFor(configuration),meta=mutable(state),old=meta.cases[d.caseId];
 if(old){assert.equal(old.manifestHash,configuration.manifestHash,'Same run cannot alter its lease or owner.');assert(active(old,now),'Released/expired run cannot reacquire.');return copy(old);}
 assert(now>=Date.parse(d.issuedAt)&&now<Date.parse(d.deadlineAt)-30000,'Insufficient original lease signing reserve.');assert(!current(state,d.mint,now),'Another case owns this mint.');
 assert(proofBrands.get(proof)===qaSourceDigest(proof)&&proof.manifestHash===configuration.manifestHash&&proof.mint===d.mint,'Genuine same-process readonly original proof required.');assert(now>=proof.checkedAt&&now-proof.startedAt<30000,'Original proof is stale/ahead.');const snapshot=financialSnapshot(state,d.mint);assert.equal(proof.stateHash,qaSourceDigest(snapshot),'Financial state changed after original proof.');assertQuiescent(snapshot,state,d.mint);
 const row={version:1,manifestHash:configuration.manifestHash,descriptor:copy(d),capabilityHash:configuration.manifest.capabilityHash,status:'active',acquiredAt:now,operations:{}};meta.cases[d.caseId]=row;return copy(row);
}
function ownerMatches(row,owner){assert(owner&&hex(owner.capability,64)&&owner.caseId===row.descriptor.caseId&&owner.leaseId===row.descriptor.leaseId,'Private exact case ownership required.');const actual=Buffer.from(qaSourceDigest(owner.capability),'hex'),expected=Buffer.from(row.capabilityHash,'hex');assert(timingSafeEqual(actual,expected),'Private case capability differs.');}
export function parseQaSourceOwner(req){try{const raw=req?.headers?.['x-funded-devnet-qa-case'];if(raw===undefined)return undefined;assert(typeof raw==='string'&&raw.length<=512&&/^[A-Za-z0-9_-]+$/.test(raw));const owner=JSON.parse(Buffer.from(raw,'base64url').toString('utf8'));exact(owner,['caseId','leaseId','capability']);assert(Buffer.from(JSON.stringify(owner)).toString('base64url')===raw);return owner;}catch{throw Error('Invalid private QA owner proof.');}}
export function admitQaSourceOperation(state,{configuration,mint,kind,operationId,owner,sourceSignature=null,now=Date.now()}){
 if(!configuration||mint!==QA_SOURCE_MINT)return null;const d=dFor(configuration);assert(['collection','settlement','buyback','agency','disbursement'].includes(kind)&&hex(operationId,32));const meta=mutable(state);assert(!meta.tickets[operationId],'Existing operation is original reconciliation only; no replay.');const row=current(state,mint,now);
 if(owner&&!row)throw Error('Owner lease is released/expired; no new work.');
 if(!row&&sourceSignature&&Object.values(meta.cases).some(c=>c.collectionSignature===sourceSignature))throw Error('A QA original source is reconciliation-only; replacement is forbidden after release/expiry.');
 if(row){assert.equal(row.status,'active','Source is reserving, closing or quarantined; no new financial work.');assert.equal(row.manifestHash,configuration.manifestHash);ownerMatches(row,owner);assert(now>=row.acquiredAt&&now<Date.parse(d.deadlineAt)-30000,'Original lease lacks signing reserve.');assert(['collection','settlement','buyback'].includes(kind),'Competing financial actor is fenced.');assert(!row.operations[kind],'Only one original operation per case is admitted.');if(kind==='collection')assert(sourceSignature===null);else assert(sig(sourceSignature)&&sourceSignature===row.collectionSignature,'Only the exact newly admitted original source is permitted.');row.operations[kind]=operationId;}
 // Agency already owns a durable preparing journal before any await/signer.
 // Its transaction needs the finite deny, not a second lifetime/retention journal.
 if(!row&&kind==='agency')return null;
 const ticket={version:1,operationId,mint,kind,caseId:row?.descriptor.caseId||null,manifestHash:row?.manifestHash||null,sourceSignature,status:'admitted',createdAt:now};meta.tickets[operationId]=ticket;return copy(ticket);
}
function actualTicket(state,configuration,ticket){dFor(configuration);const row=readMeta(state).tickets[ticket?.operationId];assert(row&&row.mint===ticket.mint&&row.kind===ticket.kind&&row.caseId===ticket.caseId&&row.manifestHash===ticket.manifestHash,'Exact persisted operation admission required.');return row;}
export function assertQaSourceTicket(state,{configuration,ticket,now=Date.now()}){if(!ticket)return;const t=actualTicket(state,configuration,ticket);assert(['admitted','signing','signed'].includes(t.status));if(t.caseId){const row=readMeta(state).cases[t.caseId];assert(active(row,now)&&now>=row.acquiredAt&&now<Date.parse(row.descriptor.deadlineAt)-30000,'Original lease deadline/reserve elapsed.');}else assert(!current(state,t.mint,now),'Competing admission cannot sign during a case.');}
export function beginQaSourceSigning(state,{configuration,ticket,now=Date.now()}){assertQaSourceTicket(state,{configuration,ticket,now});const t=actualTicket(state,configuration,ticket);assert.equal(t.status,'admitted','Signing may begin exactly once.');t.status='signing';t.signingStartedAt=now;return copy(t);}
export function bindQaSourceOriginal(state,{configuration,ticket,original,now=Date.now()}){const t=actualTicket(state,configuration,ticket);assert(['signing','signed'].includes(t.status),'Durable signing reservation required before archiving.');exact(original,['signature','messageHash']);assert(sig(original.signature)&&hex(original.messageHash,64));if(t.original)assert.deepEqual(t.original,original,'Original identity cannot change.');else{t.original=copy(original);t.status='signed';}if(t.caseId&&t.kind==='collection'){const row=readMeta(state).cases[t.caseId];assert(!row.collectionSignature||row.collectionSignature===original.signature);row.collectionSignature=original.signature;}return copy(t.original);}
export function reconcileQaSourceOriginal(state,{configuration,ticket,original}){const t=actualTicket(state,configuration,ticket);assert.deepEqual(t.original,original,'Reconcile only the exact persisted original.');return copy(t.original);}
export function finishQaSourceOperation(state,{configuration,ticket,original,outcome,now=Date.now()}){const t=actualTicket(state,configuration,ticket);if(outcome==='unsigned-refused'){assert(t.status==='admitted'&&!t.original&&original===undefined,'Signed/unknown original cannot be released as unsigned.');t.status=outcome;}else{assert.equal(outcome,'finalized');assert(t.original&&original,'An exact signed original is required for finality.');assert.deepEqual(t.original,original);t.status=outcome;}t.completedAt=now;return copy(t);}
export function releaseQaSourceFence(state,{configuration,caseId,leaseId,now=Date.now()}){const d=dFor(configuration),meta=readMeta(state),row=meta.cases[caseId];assert(row&&caseId===d.caseId&&leaseId===d.leaseId&&row.manifestHash===configuration.manifestHash,'Release cannot affect another case/lease.');if(['released','expired'].includes(row.status))return publicRow(row,now);const pending=[...Object.values(meta.tickets),...Object.values(meta.actors||{})].some(t=>t.mint===d.mint&&!['finalized','unsigned-refused'].includes(t.status))||Object.values(meta.filePermits||{}).some(p=>p.mint===d.mint&&p.status!=='complete');row.status=pending?'quarantined':now>=Date.parse(d.deadlineAt)?'expired':'released';row.closedAt=now;return publicRow(row,now);}
export function qaSourceFencePublic(state,mint,now=Date.now()){const row=Object.values(readMeta(state).cases).filter(r=>r.descriptor.mint===mint).sort((a,b)=>Number(active(b,now))-Number(active(a,now))||b.acquiredAt-a.acquiredAt||a.descriptor.caseId.localeCompare(b.descriptor.caseId))[0];if(!row)return null;return publicRow(row,now);}
function publicRow(row,now){return{version:1,manifestHash:row.manifestHash,caseId:row.descriptor.caseId,mint:row.descriptor.mint,leaseId:row.descriptor.leaseId,deadlineAt:row.descriptor.deadlineAt,status:row.status==='active'&&now>=Date.parse(row.descriptor.deadlineAt)?'expired':row.status,collectionSignature:row.collectionSignature||null};}
