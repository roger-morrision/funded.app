import assert from 'node:assert/strict';
import {open,realpath} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {constants} from 'node:fs';
import {QA_SOURCE_META,qaSourceDigest,qaSourceFenceConfiguration} from '../../server/devnet-qa-source-fence.mjs';

const tokens=new WeakMap(), paths=new Set(['/api/keeper/collect','/api/keeper/settle-v3','/api/keeper/reconcile-v3-collection']);
const exact=(v,keys)=>assert(v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).sort().join(',')===[...keys].sort().join(','));
const refuse=()=>{throw Error('Private QA source owner proof refused.');};
function validated(manifest){const d=manifest?.descriptor?.deployment;return qaSourceFenceConfiguration({manifest,env:{SOLANA_CLUSTER:'devnet',FUNDED_BUILD_ID:manifest?.descriptor?.build,FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED:'true',FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_SHA256:qaSourceDigest(manifest),FUNDED_V3_FEE_ROUTER_PROGRAM_ID:d?.programId,FUNDED_V3_PROGRAM_DATA_SHA256:d?.programDataSha256,FUNDED_DEVNET_QA_SOURCE_AUTHORITY:d?.authority,FUNDED_DEVNET_QA_SOURCE_KEEPER:d?.keeper,FUNDED_DEVNET_QA_REWARD_FILE_PATH_SHA256:d?.rewardFilePathSha256}});}
function mintToken(data){const token=Object.freeze({public:Object.freeze(structuredClone(data.public))});tokens.set(token,structuredClone(data));return token;}
function checkTime(d,now){const t=now();assert(Number.isSafeInteger(t)&&t>=Date.parse(d.issuedAt)&&t<Date.parse(d.deadlineAt)-30000);}
export function createQaSourceOwnerToken({manifest,capability,contract,now=Date.now}){try{
 const config=validated(manifest),d=config.manifest.descriptor;assert(/^[a-f0-9]{64}$/.test(capability)&&qaSourceDigest(capability)===manifest.capabilityHash);checkTime(d,now);
 assert(contract?.schemaVersion===1&&contract.enabled===true&&contract.mint===d.mint&&contract.reviewedManifestHash===config.manifestHash);
 const f=contract.fence;assert(f?.status==='active'&&f.manifestHash===config.manifestHash&&f.caseId===d.caseId&&f.leaseId===d.leaseId&&f.mint===d.mint&&f.deadlineAt===d.deadlineAt);
 return mintToken({descriptor:d,capability,public:{version:1,caseId:d.caseId,leaseId:d.leaseId,mint:d.mint,manifestHash:config.manifestHash,deadlineAt:d.deadlineAt}});
 }catch{refuse();}}
export function qaSourceOwnerHeaderFor(token,{path,mint,now=Date.now}){try{const t=tokens.get(token);assert(t?.capability&&paths.has(path)&&mint===t.descriptor.mint);checkTime(t.descriptor,now);return Buffer.from(JSON.stringify({caseId:t.descriptor.caseId,leaseId:t.descriptor.leaseId,capability:t.capability})).toString('base64url');}catch{refuse();}}
// Install before the existing source cost/lease guard, so this wrapper is the
// final API boundary after its awaited proofs. No generic headers are accepted.
export function installQaSourceOwnerPosts({ctx,token,now=Date.now}){const t=tokens.get(token);assert(t?.capability&&ctx?.api&&typeof ctx.api.post==='function');const post=ctx.api.post.bind(ctx.api);ctx.api.post=(path,input,options,...rest)=>{
 if(!paths.has(path))return post(path,input,options,...rest);
 try{assert(input&&Object.getPrototypeOf(input)===Object.prototype&&input.mint===t.descriptor.mint);const descriptors=Object.getOwnPropertyDescriptors(options);assert(Object.values(descriptors).every(v=>Object.hasOwn(v,'value')));const copy={...options};assert(copy.auth===true&&copy.qaSourceOwnerHeader===undefined&&copy.headers===undefined);
  // Proof-only reconciliation names the persisted original and needs no owner
  // permission; it must not serialize an expired capability.
  if(path==='/api/keeper/reconcile-v3-collection')return post(path,structuredClone(input),Object.freeze(copy),...rest);
  copy.qaSourceOwnerHeader=qaSourceOwnerHeaderFor(token,{path,mint:input.mint,now});return post(path,structuredClone(input),Object.freeze(copy),...rest);
 }catch{refuse();}
 };return ctx.api.post;}
function proveRow(state,spec,ref){const row=state.communityExecutions?.[QA_SOURCE_META]?.cases?.[ref.caseId];assert(row&&row.manifestHash===ref.manifestHash&&row.descriptor.leaseId===ref.leaseId&&row.descriptor.mint===spec.mint&&row.descriptor.build===ref.build&&row.descriptor.appId===ref.appId&&row.descriptor.deadlineAt===spec.deadlineAt&&row.collectionSignature===spec.source);assert(spec.cluster==='devnet'&&spec.orderKey===spec.source&&ref.source===spec.source&&ref.mint===spec.mint&&ref.deadlineAt===spec.deadlineAt);return row;}
export function qaSourceProbeOwnerFromBytes({bytes,spec,state,mode,now=Date.now}){try{
 assert(mode==='crash'&&Buffer.isBuffer(bytes)&&bytes.length<=8192);const raw=JSON.parse(bytes.toString('utf8'));exact(raw,['version','caseId','leaseId','capability','manifestHash','mint','source','build','appId','deadlineAt']);assert(raw.version===1&&/^[a-f0-9]{64}$/.test(raw.capability));
 const row=proveRow(state,spec,raw);validated({descriptor:row.descriptor,capabilityHash:row.capabilityHash});assert(row.status==='active'&&qaSourceDigest(raw.capability)===row.capabilityHash);checkTime(row.descriptor,now);
 const ref={...raw,capabilityHash:row.capabilityHash,privateProofSha256:qaSourceDigest(bytes)};delete ref.capability;
 if(spec.qaSourceIsolation)assert.deepEqual(spec.qaSourceIsolation,ref);
 return mintToken({descriptor:row.descriptor,capability:raw.capability,public:ref});
 }catch{refuse();}}
export async function loadQaSourceProbeOwner({spec,store,env=process.env,mode,now=Date.now}){try{
 if(!spec.qaSourceIsolation&&env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED!=='true')return null;
 assert(env.SOLANA_CLUSTER==='devnet');const state=await store.read();
 if(mode!=='crash'){
  assert(['recovery','timeout-recovery'].includes(mode));const ref=spec.qaSourceIsolation;exact(ref,['version','caseId','leaseId','manifestHash','mint','source','build','appId','deadlineAt','capabilityHash','privateProofSha256']);const row=proveRow(state,spec,ref);assert(row.capabilityHash===ref.capabilityHash&&/^[a-f0-9]{64}$/.test(ref.privateProofSha256));
  assert(state.v3BuybackOrders?.[spec.orderKey]?.signature,'An existing signed original is required for proof-only follow-up.');return mintToken({descriptor:row.descriptor,public:ref,reconcileOnly:true});
 }
 const file=resolve(env.FUNDED_DEVNET_QA_SOURCE_OWNER_PROOF_FILE||'');assert(file===resolve(dirname(spec.directory),'qa-source-owner-proof.json'));assert(await realpath(dirname(file))===dirname(file));const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
 try{const stat=await handle.stat();assert(stat.isFile()&&stat.size<=8192&&(stat.mode&0o077)===0);if(process.platform!=='win32')assert(stat.uid===process.getuid());const bytes=await handle.readFile();assert(bytes.length===stat.size);return qaSourceProbeOwnerFromBytes({bytes,spec,state,mode,now});}finally{await handle.close();}
 }catch{refuse();}}
export function qaSourceProbeRequest(token,{spec,mode,origin,now=Date.now}){try{
 assert(origin==='https://funded.vip');if(token===null)return{method:'POST',headers:{origin}};const t=tokens.get(token);assert(t&&spec.qaSourceIsolation);assert.deepEqual(spec.qaSourceIsolation,t.public);assert(spec.mint===t.public.mint&&spec.source===t.public.source&&spec.deadlineAt===t.public.deadlineAt);
 if(mode==='crash'){assert(!t.reconcileOnly&&t.capability);checkTime(t.descriptor,now);return{method:'POST',headers:{origin,'x-funded-devnet-qa-case':Buffer.from(JSON.stringify({caseId:t.descriptor.caseId,leaseId:t.descriptor.leaseId,capability:t.capability})).toString('base64url')}};}
 assert(t.reconcileOnly&&['recovery','timeout-recovery'].includes(mode));return{method:'POST',headers:{origin}};
 }catch{refuse();}}
export function requireQaSourceProbeOwner(token,{spec,now=Date.now}){try{const t=tokens.get(token);assert(t?.capability&&!t.reconcileOnly);assert.deepEqual(spec.qaSourceIsolation,t.public);assert(spec.mint===t.descriptor.mint&&spec.source===t.public.source&&spec.deadlineAt===t.descriptor.deadlineAt);checkTime(t.descriptor,now);return Object.freeze({descriptor:structuredClone(t.descriptor),public:structuredClone(t.public)});}catch{refuse();}}
