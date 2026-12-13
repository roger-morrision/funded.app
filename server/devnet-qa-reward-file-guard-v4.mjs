// Actual FILE object/queue and one-time boundary; no synthetic PG/proof facade.
import assert from'node:assert/strict';
import{installAutomaticRewardStoreBoundary,reserveAutomaticRewardStoreArchive,commitAutomaticRewardStoreTransaction,requireAutomaticRewardStoreIdentity,REWARD_LEDGER_UNCHANGED}from'./automatic-reward-file-repository.mjs';
import{abandonUnsignedAutomaticRewardStoreArchive,markAutomaticRewardStoreArchiveSigning}from'./automatic-reward-file-repository.mjs';
import{getQaSourceActorFacade,requireQaSourceActorFacade,requireQaSourceActorFacadeContext,createQaSourceActorFacade}from'./devnet-qa-source-actors-v4.mjs';
import{requireQaFileWritePermit,requireQaFileWritePermitStore,requireQaActorReservation,requireQaActorReservationStore,readQaActorSnapshot}from'./devnet-qa-source-actor-state-v4.mjs';
import{requireQaCaseReservation,requireQaCaseReservationStore,readQaCaseSnapshot}from'./devnet-qa-source-contract-v4.mjs';
import{qaSourceDigest,QA_SOURCE_META,QA_SOURCE_MINT}from'./devnet-qa-source-fence.mjs';
import{getQaRootControl,requireQaRootControl}from'./devnet-qa-root-control.mjs';
import*as file from'./devnet-qa-reward-file-quiescence.mjs';
const guards=new WeakMap(),claimed=new WeakSet(),selectedHash=(state,mint)=>qaSourceDigest(file.qaRewardFileFinancialProjection(state,mint));
export function installConfiguredQaRewardFileGuard({rewardStore,env=process.env}){
 if(env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED!=='true'){getQaRootControl({env});return null;}
 if(env.FUNDED_DEVNET_QA_SOURCE_CONTROL_DIR!==undefined){const control=getQaRootControl({env});assert.equal(requireAutomaticRewardStoreIdentity(rewardStore).pathSha256,env.FUNDED_DEVNET_QA_REWARD_FILE_PATH_SHA256,'Actual configured reward FILE path differs.');const old=guards.get(rewardStore);if(old){assert(old.control===control);return old.runtime;}return makeGuard({rewardStore,control,env}).runtime;}
 const facade=getQaSourceActorFacade({env}),{store:sourceStore,configuration}=requireQaSourceActorFacadeContext(facade);return createQaRewardFileGuard({rewardStore,sourceStore,configuration,facade});
}
export function createQaRewardFileGuard({rewardStore,sourceStore,configuration,facade=createQaSourceActorFacade({store:sourceStore,configuration})}){
 requireQaSourceActorFacade(facade,{store:sourceStore,configuration});const old=guards.get(rewardStore);if(old){old.attach({sourceStore,configuration,facade});return old.runtime;}return makeGuard({rewardStore,sourceStore,configuration,facade}).runtime;
}
function makeGuard({rewardStore,sourceStore=null,configuration=null,facade=null,control=null,env=null}){
 requireAutomaticRewardStoreIdentity(rewardStore);if(control)requireQaRootControl(control);let capability;
 const g={rewardStore,sourceStore:null,configuration:null,facade:null,context:null,control,env};
 g.markArchiveSigning=archiveSlot=>markAutomaticRewardStoreArchiveSigning(rewardStore,capability,archiveSlot);
 g.abandonUnsignedArchive=archiveSlot=>abandonUnsignedAutomaticRewardStoreArchive(rewardStore,capability,archiveSlot);
 g.attach=next=>{
  requireQaSourceActorFacade(next.facade,{store:next.sourceStore,configuration:next.configuration});
  if(control){const bound=control.requireBound({manifestHash:next.configuration.manifestHash,mode:'metadata'});assert.equal(bound.deployment.rewardFilePathSha256,requireAutomaticRewardStoreIdentity(rewardStore).pathSha256);}
  if(g.context){assert(g.sourceStore===next.sourceStore&&g.configuration.manifestHash===next.configuration.manifestHash,'Actual FILE binding cannot reset or change.');return g;}
  g.context=file.registerQaRewardFileContext({...next,rewardStore,reserveArchive:()=>reserveAutomaticRewardStoreArchive(rewardStore,capability)});Object.assign(g,next);return g;
 };
 const bind=(mode='metadata')=>{
  if(control)control.requireBound({manifestHash:g.configuration?.manifestHash,mode});
  if(!g.context){assert(control&&mode==='metadata','No retained actual FILE binding.');const actual=getQaSourceActorFacade({env:g.env,mode:'metadata'}),owner=requireQaSourceActorFacadeContext(actual);g.attach({sourceStore:owner.store,configuration:owner.configuration,facade:actual});}return g;
 };
 const current=(d,{retention=false}={})=>{if(!control)return;if(retention){assert(d.readOnlySelected&&!d.actorId&&!d.archiveBinding);control.requireBound({manifestHash:g.configuration.manifestHash,mode:'retention'});}else{control.requireBound({manifestHash:g.configuration.manifestHash,mode:'metadata'});if(!d.readOnlySelected)control.requireArmed({manifestHash:g.configuration.manifestHash});}};
 g.execute=async(permit,mutator,retainedArchive=null,{retention=false}={})=>{
  const d=retainedArchive?.descriptor||requireQaFileWritePermit(permit);if(!retainedArchive){requireQaFileWritePermitStore(permit,g.sourceStore);current(d,{retention});}
  assert(d.manifestHash===g.configuration.manifestHash&&d.deployment?.rewardFilePathSha256===g.context.identity.pathSha256&&!claimed.has(permit),'Exact unused FILE permit and configured path required.');claimed.add(permit);
  const committed=await commitAutomaticRewardStoreTransaction(rewardStore,capability,async(state,meta)=>{
   // The retained raw archive must run before ANY new control/PG/native check.
   if(retainedArchive)return mutator(state,meta);
   if(control)assert(meta.published,'Missing published FILE history cannot bootstrap isolation.');current(d,{retention});const before=selectedHash(state,d.mint),result=await mutator(state,meta);
   if(d.readOnlySelected)assert.equal(selectedHash(state,d.mint),before,'Readonly selected FILE financial mutation refused.');else current(d,{retention});return result;
  },{archiveSlot:retainedArchive?.archiveSlot||null});
  const proof=file.createQaRewardFileMutationProof({rewardStore,permit,receipt:committed.receipt});
  if(retainedArchive&&control)control.requireArmed({manifestHash:g.configuration.manifestHash});else current(d,{retention});
  await g.facade.completeFileWritePermit(permit,proof);return{...committed,proof};
 };
 capability=installAutomaticRewardStoreBoundary(rewardStore,async mutator=>{
  if(control&&control.read().phase==='STANDBY'){
   // No selected actor/preparation exists in standby. This is not a PG proof.
   const committed=await commitAutomaticRewardStoreTransaction(rewardStore,capability,async(state,meta)=>{assert(meta.published,'Missing published FILE history cannot bootstrap isolation.');const before=selectedHash(state,QA_SOURCE_MINT),result=await mutator(state,meta);assert.equal(selectedHash(state,QA_SOURCE_MINT),before,'Readonly selected FILE standby mutation refused.');return result;});return committed.result;
  }
  bind();const permit=await g.facade.reserveFileWritePermit();return(await g.execute(permit,mutator)).result;
 });
 g.runtime=Object.freeze({
  async withQaRewardFileBarrier({reservation,connection,work}){
   bind();assert(typeof work==='function');requireQaCaseReservationStore(reservation,g.sourceStore);const d=requireQaCaseReservation(reservation),startedAt=Date.now();assert.equal(await connection.getGenesisHash(),d.deployment.genesisHash);await readQaCaseSnapshot(reservation);const permit=await g.facade.reserveFileWritePermit();let observation,proofs;
   try{const committed=await g.execute(permit,async(state,meta)=>{observation=file.beginQaRewardFileObservation({rewardStore,reservation,state,published:meta.published});proofs=await work(observation);file.recheckQaRewardFileObservation(observation,{reservation,state});await readQaCaseSnapshot(reservation);return REWARD_LEDGER_UNCHANGED;});const finalState=await readQaCaseSnapshot(reservation);assert(!Object.values(finalState.communityExecutions?.[QA_SOURCE_META]?.filePermits||{}).some(p=>p.mint===d.mint&&p.status!=='complete'),'Unresolved FILE mutation remains quarantined.');const fileProof=file.commitQaRewardFileProof({rewardStore,reservation,observation,receipt:committed.receipt,startedAt,checkedAt:Date.now()});return{fileProof,proofs};}catch(error){file.invalidateQaRewardFileObservation(observation);throw error;}
  },
  async captureQaRewardFileXOriginal({actor,contextHash,phase}){
   bind('retention');requireQaActorReservationStore(actor,g.sourceStore);await readQaActorSnapshot(actor);const d=requireQaActorReservation(actor);assert(d.nativeBinding.contextHash===contextHash&&d.nativeBinding.phase===phase&&(d.original||d.status==='sign-admitted'),'Exact owned X original selector required.');
   const permit=await g.facade.reserveFileWritePermit(),committed=await g.execute(permit,()=>REWARD_LEDGER_UNCHANGED,null,{retention:true});await readQaActorSnapshot(actor);return file.createQaRewardFileXOriginalWitness({rewardStore,actor,contextHash,phase,receipt:committed.receipt});
  }
 });guards.set(rewardStore,g);if(sourceStore)g.attach({sourceStore,configuration,facade});return g;
}
export function commitQaRewardFileArchive({rewardStore,permit,mutator}){
 requireAutomaticRewardStoreIdentity(rewardStore);const g=guards.get(rewardStore),cached=file.requireCapturedQaRewardArchivePermit(permit,{rewardStore});assert(g&&typeof mutator==='function','Exact pre-admitted FILE archive permit required.');return g.execute(permit,mutator,cached).then(result=>result.result);
}
export function markQaRewardFileArchiveSigning({rewardStore,permit}){
 const {archiveSlot}=file.requireCapturedQaRewardArchivePermit(permit,{rewardStore});
 guards.get(rewardStore).markArchiveSigning(archiveSlot);
}
export function abandonUnsignedQaRewardFileArchive({rewardStore,permit}){
 const {archiveSlot}=file.requireCapturedQaRewardArchivePermit(permit,{rewardStore});
 // Drop only this process's capacity slot. The durable permit and signing row remain.
 guards.get(rewardStore).abandonUnsignedArchive(archiveSlot);
}
export function captureQaRewardFileXOriginal({actor,rewardStore,contextHash,phase}){
 requireAutomaticRewardStoreIdentity(rewardStore);const g=guards.get(rewardStore);assert(g,'Configured actual FILE guard required.');return g.runtime.captureQaRewardFileXOriginal({actor,contextHash,phase});
}
export function commitQaRewardFileMutation({rewardStore,permit,mutator}){
 requireAutomaticRewardStoreIdentity(rewardStore);const g=guards.get(rewardStore),d=requireQaFileWritePermit(permit);assert(g&&d.actorId&&!d.archiveBinding&&!d.readOnlySelected&&typeof mutator==='function','Exact live actor FILE mutation permit required.');requireQaFileWritePermitStore(permit,g.sourceStore);return g.execute(permit,mutator).then(result=>result.result);
}
export async function commitQaRewardFileActorMutation({rewardStore,actor,mutator}){
 requireAutomaticRewardStoreIdentity(rewardStore);const g=guards.get(rewardStore);assert(g?.context&&typeof mutator==='function','Actual configured FILE actor mutation required.');if(g.control)g.control.requireArmed({manifestHash:g.configuration.manifestHash});requireQaActorReservationStore(actor,g.sourceStore);const permit=await g.facade.reserveFileWritePermit({actorToken:actor});return commitQaRewardFileMutation({rewardStore,permit,mutator});
}
