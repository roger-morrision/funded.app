// Selected Devnet only. The API can request an authenticated migration capture.
// The bounded primary worker decides whether native custody work is due.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {parseCommunityPreparation} from './custody-community-preparation.mjs';
import {requireCommunityCustodyPolicy} from './custody-native-community-adapter.mjs';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {communityAddresses} from './community-claim-chain.mjs';
import {verifySnapshotApprovalAccount} from './community-approval-journal.mjs';
import {createMigrationCandidateReader,findRecentCommunityMigration,latestCommunityPoolSlot} from './community-migration-discovery.mjs';
import {captureManagedCommunityMigration} from './community-claim-service.mjs';
import {mapBounded} from './bounded-map.mjs';
import {processLifecycle} from './process-lifecycle.mjs';

const kinds={approve:'community-approval-v1',open:'community-open-v1',deliver:'community-delivery-v1',close:'community-close-v1'};
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function communityCaptureInput(input){
 assert(input&&Object.getPrototypeOf(input)===Object.prototype);
 const d=Object.getOwnPropertyDescriptors(input);
 assert(Reflect.ownKeys(d).length===2&&['mint','migrationSignature'].every(k=>d[k]?.enumerable&&Object.hasOwn(d[k],'value')));
 const mint=d.mint.value,migrationSignature=d.migrationSignature.value;
 assert(typeof mint==='string'&&String(new PublicKey(mint))===mint);
 assert(typeof migrationSignature==='string'&&migrationSignature.length<=88&&bs58.decode(migrationSignature).length===64
   &&bs58.encode(bs58.decode(migrationSignature))===migrationSignature);
 return {mint,migrationSignature};
}

export async function advanceCommunityAction({execution,kind,inputs,recoveryOnly=false,stopped=()=>false}){
 const selected=parseCommunityPreparation({kind,inputs}),lookup={schemaVersion:1,...selected};
 const prior=await execution.inspectCommunityIdentity(selected);
 if(stopped())return 'stopped';
 if(!prior&&recoveryOnly)return 'absent';
 let preview=prior||await execution.prepare(lookup);
 for(let n=0;n<2;n++){
  assert(preview.kind===kind&&kinds[preview.phase]===kind&&hex(preview.preparationId)&&hex(preview.messageHash)
   &&hex(preview.intentHash)&&preview.intentId==='community:v1:'+preview.intentHash
   &&preview.walletSigners.length===0&&preview.financialAdmission===false,'Exact private community preparation required.');
  const target={schemaVersion:1,preparationId:preview.preparationId};
  const sameOriginal=record=>{
   assert(record.family==='community'&&record.phase===preview.phase&&record.intentId===preview.intentId
    &&record.intentHash===preview.intentHash&&record.messageHash===preview.messageHash,'Community original identity changed.');
   if(record.terminalOutcome)assert(record.originalArchived===true);
   return record.terminalOutcome||'pending';
  };
  const saved=await execution.recover(target);
  if(stopped())return 'stopped';
  if(saved.status==='prepared'){
   assert(saved.preparationId===target.preparationId&&saved.messageHash===preview.messageHash);
   if(recoveryOnly)return 'unsigned';
   if(prior&&!n){
    const fresh=await execution.prepare(lookup);
    assert(fresh.intentId===preview.intentId&&fresh.intentHash===preview.intentHash);
    if(fresh.preparationId!==target.preparationId){preview=fresh;continue;}
    assert(fresh.messageHash===preview.messageHash);
    preview=fresh;
   }
   if(preview.status==='recovery-only')return 'pending';
  }else{
   const status=sameOriginal(saved);
   if(saved.terminalOutcome||saved.transportState)return status;
   assert(saved.transportState===null&&saved.terminalOutcome===null&&typeof saved.originalArchived==='boolean');
   if(saved.originalArchived||await execution.communityUninvoked(target)!==true)return 'pending';
   // Preflight may revisit this exact reservation after expiry and owner
   // checks. Expired delivery reservations still block closing the drop.
   if(recoveryOnly)return ['open','approve'].includes(preview.phase)?'unsent':'pending';
  }
  if(stopped())return 'stopped';
  return sameOriginal(await execution.execute(target));
 }
 return 'pending';
}

export function createPrivateCommunityWorker({custodyResident,execution}){
 const {store,generation,rewardStore}=requireDevnetGenerationCustodyResident(custodyResident);
 const {context,policy}=requireDevnetGenerationAdmission(generation),{env,connection}=context;
 assert(context.custodyBootstrap&&context.store===store&&context.rewardStore===rewardStore);
 const deployment=policy.generation.deployment;
 for(const name of ['FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED','FUNDED_COMMUNITY_APP_OWNER_APPROVAL_ENABLED']){
  assert(env[name]===undefined||['true','false'].includes(env[name]),'Boolean community policy required.');
 }
 const enabled=env.FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED==='true';
 if(enabled)requireCommunityCustodyPolicy({env,deployment,kind:kinds.open});
 if(env.FUNDED_COMMUNITY_APP_OWNER_APPROVAL_ENABLED==='true')requireCommunityCustodyPolicy({env,deployment,kind:kinds.approve});
 const cursors=new Map();
 let timer,stopped=false;
 const closed=()=>stopped||!enabled||env.FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED!=='true'||processLifecycle.isSealed('worker');
 async function capture(input){
  assert(!closed(),'Private community capture disabled.');
  await custodyResident.assertCurrent();
  return captureManagedCommunityMigration({generation,store,...communityCaptureInput(input)});
 }
 async function advance(mint,record){
  const progress=(phase,recipient,recoveryOnly=false)=>advanceCommunityAction({execution,kind:kinds[phase],
   inputs:recipient?{mint,recipient}:{mint},recoveryOnly,stopped:closed});
  assert(record.snapshotBasis==='pump-migration'&&record.automaticDeliveryVersion===2&&record.snapshotEvidence&&record.mint===mint);
  if(!record.openingSignature){
   const opening=await progress('open',null,true);
   if(!['absent','unsigned','unsent'].includes(opening))return opening;
   const approvalState=await progress('approve',null,true);
   if(['pending','failed','stopped'].includes(approvalState))return approvalState;
   if(record.manifest.expiresAt<=Math.floor(Date.now()/1000))return 'expired';
   const {approval}=communityAddresses({programId:deployment.programId,authority:deployment.authority,mint});
   const info=await connection.getAccountInfo(approval,'finalized');
   if(!info){
    if(env.FUNDED_COMMUNITY_APP_OWNER_APPROVAL_ENABLED!=='true')return 'awaiting-owner';
    return progress('approve');
   }
   const appOwner=requireCommunityCustodyPolicy({env,deployment,kind:kinds.open});
   verifySnapshotApprovalAccount({info,record,appOwner,approval});
   return progress('open');
  }
  return advanceCommunityLeaves({manifest:record.manifest,mint,cursors,progress,closed});
 }
 async function load(){
  await custodyResident.assertCurrent();
  const state=await store.read(),ledger=await rewardStore.read();
  const candidates=Object.keys(state.launches||{}).filter(mint=>{
   const launch=state.launches[mint];
   return launch?.mint===mint&&launch.communityReserve?.verified===true
    &&state.devnetGenerationSources?.['protected-v3-launch:'+mint]?.native?.signature===launch.signature;
  });
  return {mints:candidates,drops:ledger.communityDrops||{}};
 }
 const passes=createCommunityPasses({connection,load,advance,capture,closed});
 return Object.freeze({enabled,capture,tick:passes.tick,start(){
  if(!closed()&&!timer){timer=setInterval(passes.run,15000);timer.unref();passes.run();}
 },stop(){stopped=true;clearInterval(timer);},drain:passes.drain});
}

export async function advanceCommunityLeaves({manifest,mint,cursors,progress,closed}){
  const {leaves,expiresAt}=manifest;
  const start=(cursors.get(mint)||0)%leaves.length;
  let pending=false;
  for(let i=0;i<Math.min(4,leaves.length)&&!closed();i++){
   const at=(start+i)%leaves.length;
   cursors.set(mint,(at+1)%leaves.length);
   const expired=expiresAt<=Math.floor(Date.now()/1000);
   const status=await progress('deliver',leaves[at].recipient,expired);
   if(status==='pending')pending=true;
   if(status==='stopped'||(status==='failed'&&!expired))return status;
   // A proved terminal failure has already released its resource. The
   // immutable leaf cannot be paid again; its remainder belongs to close.
  }
  // The journal's exclusive close lock also covers unresolved leaves outside
  // this bounded pass. A timeout never unlocks an earlier delivery.
  if(pending)return 'pending';
  if(closed())return 'stopped';
  if(expiresAt<=Math.floor(Date.now()/1000)){
   const status=await progress('close');
   if(status==='succeeded'){cursors.delete(mint);return 'closed';}
   return status;
  }
  return 'scanned';
 }

// Scheduling owns no custody capability. Production binds load, capture and
// advance above to the same isolated resident for its entire lifetime.
export function createCommunityPasses({connection,load,advance,capture,closed}){
 const scanPools=createMigrationCandidateReader({retainUnprobed:true}),lastAttempt=new Map(),retired=new Set();
 const firstSeen=new Map(),exhausted=new Set(),reported=new Set();
 let discovery,delivery,reading,poolCursor='',deliveryCursor='',sequence=0;
 // Concurrent starts share only the PG/FILE read, never delivery or proof work.
 const snapshot=()=>reading??=load().finally(()=>{reading=null;});
 const batch=(mints,cursor,limit)=>{
  const start=mints.findIndex(mint=>mint>cursor);
  return mints.slice(Math.max(0,start),Math.max(0,start)+limit);
 };
 async function discoverWork(){
  const {mints,drops}=await snapshot();
  const unprepared=mints.filter(m=>!drops[m]&&!exhausted.has(m)).sort();
  const poolBatch=batch(unprepared,poolCursor,90);
  if(!poolBatch.length||closed())return {pending:0,failed:0};
  poolCursor=poolBatch.at(-1);
  const pools=await scanPools(connection,poolBatch);
  // Probe every present pool in this 90-mint batch before allocating scarce
  // transaction scans. A restart can find many old pools and just one new one.
  const missedWindow=[];
  let failed=0;
  const miss=mint=>{if(!reported.has(mint)){reported.add(mint);missedWindow.push(mint);}};
  const probes=await mapBounded([...pools],8,async([mint,slot])=>{
   if(closed())return null;
   if(!firstSeen.has(mint))firstSeen.set(mint,slot);
   try{
    const latest=await latestCommunityPoolSlot(connection,mint,slot),head=Math.max(slot,latest);
    if(head-latest>256||head-firstSeen.get(mint)>256){
     miss(mint);exhausted.add(mint);return null;
    }
    return [mint,head,latest];
   }catch{
    // An incomplete probe never retires a pool, even past first sight.
    if(slot-firstSeen.get(mint)>256&&!reported.has(mint))miss(mint);
    else failed++;
    return null;
   }
  });
  const fresh=probes.filter(Boolean).sort(([a,,sa],[b,,sb])=>
   (lastAttempt.get(a)||0)-(lastAttempt.get(b)||0)||sb-sa).slice(0,4);
  const results=await mapBounded(fresh,2,async([mint,slot])=>{
   if(closed())return 0;
   lastAttempt.set(mint,++sequence);
   try{
    const migrationSignature=await findRecentCommunityMigration(connection,mint,slot);
    if(migrationSignature&&!closed())await capture({mint,migrationSignature});
    return 0;
   }catch{return 1;}
  });
  return {pending:0,failed:failed+missedWindow.length+results.reduce((n,v)=>n+v,0),
   ...(missedWindow.length?{missedWindow:missedWindow.sort()}:{})};
 }
 async function deliverWork(){
  const {mints,drops}=await snapshot();
  const prepared=mints.filter(m=>drops[m]&&!retired.has(m)).sort();
  let pending=0,failed=0;
  for(const mint of batch(prepared,deliveryCursor,4)){
   if(closed())break;
   deliveryCursor=mint;
   try{
    const status=await advance(mint,drops[mint]);
    if(status==='pending'||status==='awaiting-owner')pending++;
    if(status==='closed')retired.add(mint);
    if(status==='failed')failed++;
   }catch{failed++;}
  }
  return {pending,failed};
 }
 function discover(){
  if(closed())return Promise.resolve({disabled:true});
  return discovery??=processLifecycle.runRoot({group:'worker',name:'community-discovery'},discoverWork).finally(()=>{discovery=null;});
 }
 function deliver(){
  if(closed())return Promise.resolve({disabled:true});
  return delivery??=processLifecycle.runRoot({group:'worker',name:'private-community'},deliverWork).finally(()=>{delivery=null;});
 }
 async function tick(){
  if(closed())return {disabled:true};
  const [a,b]=await Promise.all([discover(),deliver()]);
  return {pending:a.pending+b.pending,failed:a.failed+b.failed,...(a.missedWindow?{missedWindow:a.missedWindow}:{})};
 }
 const observe=operation=>void operation.then(result=>{
  if(result.missedWindow)console.warn(JSON.stringify({event:'community_migration_window_missed',mints:result.missedWindow}));
  if(result.failed)console.warn(JSON.stringify({event:'community_recovery_required',count:result.failed}));
 },()=>console.warn(JSON.stringify({event:'community_scan_unavailable'})));
 function run(){
  if(!discovery)observe(discover());
  if(!delivery)observe(deliver());
 }
 return Object.freeze({tick,discover,run,async drain(){await Promise.allSettled([discovery,delivery].filter(Boolean));}});
}
