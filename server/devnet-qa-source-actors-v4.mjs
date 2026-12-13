// Server-private fixed native-adapter facade. Request JSON supplies no verifier,
// store, callback, actor label, environment or proof constructor.
import assert from'node:assert/strict';import{lstatSync,readFileSync}from'node:fs';
import{qaSourceFenceConfiguration,qaSourceDigest,requireQaSourceArmedControl,qaSourceConfigurationControl}from'./devnet-qa-source-fence.mjs';import{createQaSourceFencePostgres,requireQaSourceFencePostgres}from'./devnet-qa-source-postgres.mjs';
import{getQaRootControl}from'./devnet-qa-root-control.mjs';
import * as core from'./devnet-qa-source-actor-state-v4.mjs';
const owners=new WeakMap(),configured=new Map();
let rootConfigured=null,configuredClose;
function configuredStores(){
 const facades=[...configured.values()];
 if(rootConfigured)facades.push(rootConfigured.facade);
 // Use the original owned store even if its adapter has become poisoned.
 return [...new Set(facades.map(facade=>owners.get(facade).store))];
}
async function joinConfiguredStores(action){
 const results=await Promise.allSettled(configuredStores().map(store=>store[action]()));
 if(results.some(result=>result.status==='rejected'))
  throw Object.assign(new Error('Configured source-fence database completion unconfirmed.'),{code:'PROCESS_DRAIN_UNCONFIRMED'});
}
export const configuredQaSourceFenceShutdown=Object.freeze({
 // Existing FILE and HTTP owners can still resolve their facade until the final pool close.
 stop(){},
 drain:()=>joinConfiguredStores('drain'),
 close:()=>configuredClose??=joinConfiguredStores('close'),
});
const nativeX=()=>import('./devnet-qa-x-quiescence.mjs');
const nativeFile=()=>import('./devnet-qa-reward-file-quiescence.mjs');
export function requireQaSourceActorFacade(facade,{store,configuration}={}){const e=owners.get(facade);assert(e,'Actual configured PG native-actor facade required.');requireQaSourceFencePostgres(e.store,e.configuration);if(store)assert.equal(e.store,store,'Facade belongs to another actual store.');if(configuration)assert.equal(e.configuration.manifestHash,configuration.manifestHash,'Facade belongs to another root configuration.');return facade;}
export function requireQaSourceActorFacadeContext(facade){requireQaSourceActorFacade(facade);const e=owners.get(facade);return Object.freeze({store:e.store,configuration:e.configuration});}
export function createQaSourceActorFacade({store,configuration,now=Date.now}){requireQaSourceFencePostgres(store,configuration);const check=actor=>core.requireQaActorReservationStore(actor,store),bind=(intent,actor)=>{const d=core.requireQaActorReservation(actor);assert(intent.mint===d.mint&&intent.actor===d.actor&&intent.key===d.key&&intent.intentHash===d.intentHash,'Native intent belongs to another original actor.');};
 const facade=Object.freeze({mint:configuration.manifest.descriptor.mint,
  requireFreshPreparation(){requireQaSourceFencePostgres(store,configuration);requireQaSourceArmedControl(configuration);assert(!qaSourceConfigurationControl(configuration),'New selected X preparation is unsupported in the first AMM source-only case.');},
  async reserveActor({nativeIntent}){requireQaSourceArmedControl(configuration);assert(!qaSourceConfigurationControl(configuration),'New selected native actors are unsupported in the first AMM source-only case; exact originals may reconcile.');const binding=(await nativeX()).requireQaXActorIntent(nativeIntent);assert.equal(binding.nativeBinding.stage,'draft');return core.reserveQaNativeActor({store,configuration,binding,now});},
  async lookupActor({nativeIntent}){const binding=(await nativeX()).requireQaXActorIntent(nativeIntent);return core.lookupQaNativeActor({store,configuration,binding,now});},
  observeActor(actor){check(actor);return core.observeQaActor(actor);},
  async beforeSign(actor,{nativeIntent,observed}){check(actor);const binding=(await nativeX()).requireQaXActorIntent(nativeIntent);bind(binding,actor);return core.beforeQaActorSign(actor,{binding,observed,now});},
  async bindArchived(actor,original){check(actor);await core.bindQaActorArchived(actor,original);await core.readQaActorSnapshot(actor);},
  async beforeTransport(actor,{nativeIntent,observed}){check(actor);const binding=(await nativeX()).requireQaXActorIntent(nativeIntent);bind(binding,actor);return core.beforeQaActorTransport(actor,{binding,observed,now});},
  async completeOriginal(actor,proof){check(actor);const result=(await nativeX()).requireQaXOriginalProof(proof,{actor}),d=core.requireQaActorReservation(actor);assert(result.actorId===d.actorId&&result.mint===d.mint&&result.finalized===true&&result.failed===false);return core.finalizeQaNativeActor(actor,{signature:result.signature,messageHash:result.messageHash,wireHash:result.wireHash});},
  refuseUnsigned(actor){check(actor);return core.refuseQaActorUnsigned(actor);},
  async reserveFileWritePermit({actorToken=null,archiveIntent=null,rewardStore=null}={}){let archiveBinding=null,fileAdapter=null;if(actorToken){check(actorToken);if(archiveIntent){assert(rewardStore,'Exact actual FILE store is required before archive signing.');fileAdapter=await nativeFile();const context=fileAdapter.requireQaRewardFileContext(rewardStore);assert(context.sourceStore===store&&context.configuration.manifestHash===configuration.manifestHash,'Archive FILE/source store differs.');const intent=(await nativeX()).requireQaXActorIntent(archiveIntent);bind(intent,actorToken);assert.equal(intent.nativeBinding.stage,'sign');const n=intent.nativeBinding;archiveBinding={actorId:core.requireQaActorReservation(actorToken).actorId,contextHash:n.contextHash,phase:n.phase,requestHash:n.requestHash,messageHash:n.messageHash,walletSignedWireHash:n.walletSignedWireHash};}}else assert.equal(archiveIntent,null);const permit=await core.reserveQaFileWritePermit({store,configuration,mint:configuration.manifest.descriptor.mint,actorToken,archiveBinding,now});if(archiveIntent)fileAdapter.captureQaRewardArchivePermit({rewardStore,permit});return permit;},
  async completeFileWritePermit(permit,proof){const binding=(await nativeFile()).requireQaRewardFileMutationProof(proof,{permit});return core.completeQaFileWritePermit(permit,binding);},
  close:()=>store.close()
 });owners.set(facade,{store,configuration});return facade;
}
function legacyFacade(env){if(env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED!=='true')return null;assert.equal(env.SOLANA_CLUSTER,'devnet');const path=env.FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_FILE;assert(typeof path==='string'&&/^\/app\/data\/qa\/source-fence-v4-[a-f0-9]{16}\.json$/.test(path),'Fixed root-reviewed V4 manifest required.');const stat=lstatSync(path);assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.uid===0&&(stat.mode&0o022)===0&&stat.size<=32000);const manifest=JSON.parse(readFileSync(path,'utf8')),configuration=qaSourceFenceConfiguration({env,manifest});assert.equal(path,'/app/data/qa/source-fence-v4-'+manifest.descriptor.caseId+'.json');const url=env.DATABASE_URL||(env.DATABASE_URL_FILE?readFileSync(env.DATABASE_URL_FILE,'utf8').trim():'');assert(url&&qaSourceDigest(url)===env.FUNDED_DEVNET_QA_SOURCE_FENCE_DATABASE_SHA256,'Configured DB differs from root review.');const key=configuration.manifestHash+':'+qaSourceDigest(url);if(!configured.has(key))configured.set(key,createQaSourceActorFacade({store:createQaSourceFencePostgres({env,manifest}),configuration}));return requireQaSourceActorFacade(configured.get(key));}

export function getQaSourceActorFacade({env=process.env,mode='fresh'}={}){
 assert(['fresh','metadata','retention'].includes(mode),'Fixed facade mode required.');
 if(env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED!=='true'){getQaRootControl({env});return null;}
 assert(!configuredClose,'Configured source-fence database is closed.');
 const rootMode=env.FUNDED_DEVNET_QA_SOURCE_CONTROL_DIR!==undefined||env.FUNDED_DEVNET_QA_SOURCE_CONTROL_CODE_GO_SHA256!==undefined;
 if(!rootMode)return legacyFacade(env);
 const control=getQaRootControl({env}),bound=control.requireBound({mode:mode==='retention'&&rootConfigured?'retention':'metadata'}),url=env.DATABASE_URL||(env.DATABASE_URL_FILE?readFileSync(env.DATABASE_URL_FILE,'utf8').trim():'');
 assert(url&&qaSourceDigest(url)===bound.deployment.databaseSha256&&qaSourceDigest(url)===env.FUNDED_DEVNET_QA_SOURCE_FENCE_DATABASE_SHA256,'Actual root-bound database differs.');
 if(!rootConfigured){const configuration=qaSourceFenceConfiguration({env,manifest:bound.manifest}),store=createQaSourceFencePostgres({env,manifest:bound.manifest});rootConfigured={control,identityHash:bound.identityHash,facade:createQaSourceActorFacade({store,configuration})};}
 assert(rootConfigured.control===control&&rootConfigured.identityHash===bound.identityHash,'A process cannot rebind another root case.');const facade=requireQaSourceActorFacade(rootConfigured.facade);if(mode==='fresh')requireQaSourceArmedControl(requireQaSourceActorFacadeContext(facade).configuration);return facade;
}
