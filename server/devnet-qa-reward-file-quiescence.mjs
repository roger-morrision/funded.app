// Actual FILE observations/proofs only. No actor facade or X adapter import.
import assert from'node:assert/strict';
import{Transaction}from'@solana/web3.js';
import bs58 from'bs58';
import{requireAutomaticRewardStoreIdentity,requireAutomaticRewardStoreCommit}from'./automatic-reward-file-repository.mjs';
import{qaSourceDigest,QA_SOURCE_META}from'./devnet-qa-source-fence.mjs';
import{requireQaCaseReservation,requireQaCaseReservationStore}from'./devnet-qa-source-contract-v4.mjs';
import{requireQaFileWritePermit,requireQaFileWritePermitStore,requireQaActorReservation,requireQaActorReservationStore,readQaActorSnapshot}from'./devnet-qa-source-actor-state-v4.mjs';
const contexts=new WeakMap(),observations=new WeakMap(),proofs=new WeakMap(),mutations=new WeakMap(),witnesses=new WeakMap(),archivePermissions=new WeakMap();
const own=(value,key)=>Object.prototype.hasOwnProperty.call(value,key),plain=value=>Boolean(value&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value)));
const buckets=['programs','schedules','rewardPools','obligations','batches','buyOrders','fundingRequests','dailyBonusSnapshots','nativeBudgets','communityDrops','financialReconciliation'];
function containsMint(value,mint,seen=new Set()){
 if(value===mint)return true;if(value===null||typeof value!=='object')return false;assert(!seen.has(value),'Cyclic reward FILE data is not a serialized observation.');seen.add(value);
 let found=false;for(const[key,d]of Object.entries(Object.getOwnPropertyDescriptors(value))){assert(own(d,'value'),'Reward FILE observation must be plain data.');if(key===mint||containsMint(d.value,mint,seen))found=true;}seen.delete(value);return found;
}
const originalMarker=value=>value!==null&&typeof value==='object'&&Object.entries(value).some(([k,v])=>/^(?:signature|transactionBase64|signingToken|signingBinding|payoutAttempts|xWalletAttempts|hold|holds)$/.test(k)||originalMarker(v));
function schedule(row,key,mint){
 assert(plain(row),'Corrupt reward schedule row.');if(row.mint!==mint)return;
 assert(typeof row.id==='string'&&row.id===key,'Reward FILE schedule key and ID differ.');
 for(const field of['xWalletAttempts','payoutAttempts','bitmapAttempts','expiryAttempt','receiptCleanup','payments'])if(own(row,field))assert(plain(row[field]),'Corrupt selected reward original container.');
}
export function qaRewardFileFinancialProjection(state,mint){
 assert(plain(state)&&[1,2].includes(state.version)&&typeof mint==='string'&&mint,'Actual reward FILE schema and selected mint required.');
 const projection={version:state.version},unknownSelected={};
 for(const bucket of buckets){const rows=state[bucket];assert(rows===undefined||plain(rows),'Corrupt reward FILE financial bucket.');projection[bucket]={};for(const[key,row]of Object.entries(rows||{})){if(bucket==='schedules')schedule(row,key,mint);if(key===mint||containsMint(row,mint))projection[bucket][key]=structuredClone(row);}}
 for(const[key,row]of Object.entries(state))if(key!=='version'&&!buckets.includes(key)&&(key===mint||containsMint(row,mint)||originalMarker(row)))unknownSelected[key]=structuredClone(row);
 projection.unknownSelected=unknownSelected;return projection;
}
export function registerQaRewardFileContext({rewardStore,sourceStore,configuration,reserveArchive}){
 const identity=requireAutomaticRewardStoreIdentity(rewardStore),d=configuration?.manifest?.descriptor;
 assert(configuration.manifestHash===qaSourceDigest(configuration.manifest)&&identity.pathSha256===d?.deployment?.rewardFilePathSha256,'Configured actual reward FILE path differs.');
 const prior=contexts.get(rewardStore);if(prior){assert(prior.sourceStore===sourceStore&&prior.configuration.manifestHash===configuration.manifestHash);return prior;}
 const context=Object.freeze({rewardStore,sourceStore,configuration,identity,reserveArchive});contexts.set(rewardStore,context);return context;
}
export function requireQaRewardFileContext(rewardStore){const c=contexts.get(rewardStore);assert(c&&requireAutomaticRewardStoreIdentity(rewardStore)===c.identity,'Configured actual FILE repository required.');return c;}
export function captureQaRewardArchivePermit({rewardStore,permit}){
 const context=requireQaRewardFileContext(rewardStore);requireQaFileWritePermitStore(permit,context.sourceStore);const descriptor=requireQaFileWritePermit(permit);assert(descriptor.archiveBinding&&descriptor.actorId&&!descriptor.readOnlySelected&&!archivePermissions.has(permit)&&descriptor.deployment.rewardFilePathSha256===context.identity.pathSha256,'Exact unused pre-sign FILE archive permission required.');assert(typeof context.reserveArchive==='function');const archiveSlot=context.reserveArchive();archivePermissions.set(permit,{context,descriptor,archiveSlot});return permit;
}
export function requireCapturedQaRewardArchivePermit(permit,{rewardStore}){
 const saved=archivePermissions.get(permit);assert(saved&&saved.context.rewardStore===rewardStore&&requireAutomaticRewardStoreIdentity(rewardStore)===saved.context.identity,'Exact pre-admitted actual repository archive slot required.');return{descriptor:structuredClone(saved.descriptor),archiveSlot:saved.archiveSlot};
}
const generation=(state,mint)=>qaSourceDigest(qaRewardFileFinancialProjection(state,mint));
function parseCommit(rewardStore,receipt){const c=requireAutomaticRewardStoreCommit(receipt,rewardStore);assert(c.after.length<=67108864&&(c.before===null||c.before.length<=67108864),'Bounded actual FILE observation exceeded.');return{...c,beforeState:c.before===null?{version:2}:JSON.parse(c.before.toString()),afterState:JSON.parse(c.after.toString())};}
export function createQaRewardFileMutationProof({rewardStore,permit,receipt}){
 const context=requireQaRewardFileContext(rewardStore),d=requireQaFileWritePermit(permit);assert(d.manifestHash===context.configuration.manifestHash&&d.deployment?.rewardFilePathSha256===context.identity.pathSha256,'FILE permit belongs to another configured source.');
 const c=parseCommit(rewardStore,receipt),beforeHash=generation(c.beforeState,d.mint),afterHash=generation(c.afterState,d.mint);if(d.readOnlySelected)assert.equal(afterHash,beforeHash,'Readonly FILE permit cannot change selected financial projection.');
 const token=Object.freeze({}),value={version:4,permitId:d.permitId,mint:d.mint,manifestHash:d.manifestHash,actorId:d.actorId,beforeHash,afterHash,generationHash:afterHash,fileBytesSha256:qaSourceDigest(c.after),publishedBefore:c.published};mutations.set(token,{permit,value,context,receipt});return token;
}
export function requireQaRewardFileMutationProof(token,{permit}){const p=mutations.get(token);assert(p&&p.permit===permit,'Actual durable FILE mutation proof required.');requireQaRewardFileContext(p.context.rewardStore);const d=requireQaFileWritePermit(permit);assert(p.value.permitId===d.permitId&&p.value.actorId===d.actorId);return Object.freeze(structuredClone(p.value));}
function dormant(row){const fields=new Set(['id','mint','kind','asset','periodStart','cutoffAt','payoutAt','status','payments','createdAt','reason','lastCheckedAt','cluster','genesisHash']);return row.kind==='holder'&&['indexing','blocked','deferred','skipped'].includes(row.status)&&Object.keys(row).every(k=>fields.has(k))&&plain(row.payments)&&Object.keys(row.payments).length===0&&[row.periodStart,row.cutoffAt,row.payoutAt].every(Number.isSafeInteger);}
function assertNativeProjection(projection){
 assert(Object.keys(projection.unknownSelected).length===0,'Unsupported selected FILE financial bucket requires original proof.');
 const programFields=new Set(['mint','enabled','asset','kind','quoteMint','periodSeconds','sampleIntervalSeconds','payoutDelaySeconds','activatedAt','firstPeriodStart','eligibilityPolicy','qaMinimums','excludedWallets','updatedAt']);
 for(const[key,p]of Object.entries(projection.programs))assert(plain(p)&&key===p.mint&&p.kind==='holder'&&Object.keys(p).every(k=>programFields.has(k))&&!originalMarker(p),'Unsupported selected FILE program metadata requires original proof.');
 for(const row of Object.values(projection.schedules))assert(row.kind==='x'||dormant(row),'Selected native FILE schedule requires exact original proof; paid labels do not establish quiescence.');
 for(const b of buckets)if(!['programs','schedules'].includes(b))assert(Object.keys(projection[b]).length===0,'Selected FILE funding/cleanup obligation requires explicit original proof: '+b);
}
export function beginQaRewardFileObservation({rewardStore,reservation,state,published}){
 const context=requireQaRewardFileContext(rewardStore);requireQaCaseReservationStore(reservation,context.sourceStore);const d=requireQaCaseReservation(reservation);assert(published,'A published actual FILE ledger is required; missing is not empty proof.');
 const projection=qaRewardFileFinancialProjection(state,d.mint);assertNativeProjection(projection);const token=Object.freeze({}),value={context,reservation,descriptor:d,projection,hash:qaSourceDigest(projection),plans:Object.values(projection.schedules).map(p=>structuredClone(p)),valid:true};observations.set(token,value);return token;
}
export function recheckQaRewardFileObservation(token,{reservation,state}){const o=observations.get(token);assert(o?.valid&&o.reservation===reservation,'Actual locked FILE observation required.');requireQaCaseReservation(reservation);assert.equal(generation(state,o.descriptor.mint),o.hash,'Selected FILE projection changed during proof collection.');}
export function requireQaRewardFileXObservation(token,{reservation}){const o=observations.get(token);assert(o?.valid&&o.reservation===reservation,'Private actual FILE observation required.');requireQaCaseReservationStore(reservation,o.context.sourceStore);return Object.freeze({generationHash:o.hash,plans:structuredClone(o.plans)});}
export function commitQaRewardFileProof({rewardStore,reservation,observation,receipt,startedAt,checkedAt}){
 const o=observations.get(observation),context=requireQaRewardFileContext(rewardStore);assert(o?.valid&&o.context===context&&o.reservation===reservation,'Actual FILE observation and reservation differ.');const c=parseCommit(rewardStore,receipt);assert(c.published&&generation(c.beforeState,o.descriptor.mint)===o.hash&&generation(c.afterState,o.descriptor.mint)===o.hash,'Actual committed FILE bytes differ from locked observation.');
 assert(Number.isSafeInteger(startedAt)&&Number.isSafeInteger(checkedAt)&&checkedAt>=startedAt&&checkedAt-startedAt<30000,'FILE proof became stale or ahead.');const token=Object.freeze({}),value={version:4,reservationId:o.descriptor.reservationId,mint:o.descriptor.mint,manifestHash:o.descriptor.manifestHash,generationHash:o.hash,startedAt,checkedAt,xPlanIds:o.plans.filter(p=>p.kind==='x').map(p=>p.id).sort(),nativeCoverage:'no-unproved-native-obligations'};proofs.set(token,{reservation,context,value,receipt});return token;
}
export function requireQaRewardFileProof(token,{reservation,committed=true}={}){const p=proofs.get(token);assert(committed===true&&p&&p.reservation===reservation,'Committed actual FILE proof required after transaction durability.');requireQaCaseReservationStore(reservation,p.context.sourceStore);requireQaCaseReservation(reservation);requireAutomaticRewardStoreCommit(p.receipt,p.context.rewardStore);return Object.freeze(structuredClone(p.value));}
export function invalidateQaRewardFileObservation(token){const o=observations.get(token);if(o)o.valid=false;}
export async function createQaRewardFileXOriginalWitness({rewardStore,actor,contextHash,phase,receipt}){
 const context=requireQaRewardFileContext(rewardStore);requireQaActorReservationStore(actor,context.sourceStore);const state=await readQaActorSnapshot(actor),d=requireQaActorReservation(actor),actorRow=state.communityExecutions[QA_SOURCE_META].actors[d.actorId];assert(d.actor==='x-wallet'&&d.manifestHash===context.configuration.manifestHash&&d.nativeBinding.contextHash===contextHash&&d.nativeBinding.phase===phase,'Exact archived X actor context required.');
 const committed=parseCommit(rewardStore,receipt);assert(committed.published,'Published original FILE required.');const projection=qaRewardFileFinancialProjection(committed.afterState,d.mint),hash=qaSourceDigest(projection);assert.equal(generation(committed.beforeState,d.mint),hash,'FILE original observation changed during serialization.');
 const matches=Object.values(projection.schedules).filter(p=>p.kind==='x'&&p.xWalletAttempts?.[phase]?.contextHash===contextHash);assert(matches.length===1,'Exact unique actual FILE X plan required.');const plan=matches[0],attempt=plan.xWalletAttempts[phase];assert(attempt.phase===phase&&typeof attempt.transactionBase64==='string'&&attempt.transactionBase64.length>0,'Actual FILE full original required.');
 const raw=Buffer.from(attempt.transactionBase64,'base64'),tx=Transaction.from(raw),original={signature:bs58.encode(tx.signature),messageHash:qaSourceDigest(tx.serializeMessage()),wireHash:qaSourceDigest(raw)};assert(tx.verifySignatures()&&attempt.signature===original.signature&&attempt.messageHash===original.messageHash,'Actual FILE full original signature or message differs.');
 if(d.original)assert.deepEqual(d.original,original,'Actual FILE original differs from owned archived wire.');
 else{const b=actorRow.signingBinding;assert(d.status==='sign-admitted'&&b?.stage==='sign'&&b.contextHash===contextHash&&b.phase===phase&&b.messageHash===original.messageHash&&b.requestHash===qaSourceDigest(attempt.request)&&b.walletSignedWireHash===qaSourceDigest(Buffer.from(attempt.walletSignedTransaction,'base64')),'Unbound FILE original differs from its exact pre-sign reservation.');const walletTx=Transaction.from(Buffer.from(attempt.walletSignedTransaction,'base64'));assert(qaSourceDigest(walletTx.serializeMessage())===original.messageHash,'Wallet-approved message differs from retained full original.');}
 const token=Object.freeze({});witnesses.set(token,{actor,context,receipt,original,value:{generationHash:hash,plan:structuredClone(plan),attempt:structuredClone(attempt),contextHash,phase}});return token;
}
export function requireQaRewardFileXOriginalWitness(token,{actor}){
 const w=witnesses.get(token);assert(w&&w.actor===actor,'Private actual FILE original witness required.');requireQaRewardFileContext(w.context.rewardStore);requireQaActorReservationStore(actor,w.context.sourceStore);const d=requireQaActorReservation(actor);if(d.original)assert.deepEqual(d.original,w.original,'Owned actor original changed after FILE observation.');else assert(d.status==='sign-admitted','Unbound original cannot grant a new actor state.');requireAutomaticRewardStoreCommit(w.receipt,w.context.rewardStore);return Object.freeze(structuredClone(w.value));
}
