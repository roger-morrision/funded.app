// Primary resident only. The scan is a bounded discovery hint, never a source
// of economic inputs. Every reservation re-proves the signed native launch.
import assert from 'node:assert/strict';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {standardDeveloperConfig} from './custody-standard-developer.mjs';
import {developerReleaseKind} from './custody-native-developer-adapter.mjs';
import {processLifecycle} from './process-lifecycle.mjs';

const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export async function advanceDeveloperRelease({execution,mint,connection,unlockAt,stopped=()=>false}){
 const lookup={schemaVersion:1,kind:developerReleaseKind,inputs:{mint}};
 let preparation=await execution.inspectDeveloperIdentity({mint});
 const retained=Boolean(preparation);
 if(stopped())return 'stopped';
 if(!preparation){
  // This is a scheduling hint only. The native quote independently verifies
  // the clock and amount against the signed launch and finalized escrow.
  const read=await connection.getLatestBlockhashAndContext({commitment:'finalized'});
  assert(Number.isSafeInteger(read.context?.slot)&&read.context.slot>0&&Number.isSafeInteger(unlockAt)&&unlockAt>0);
  const time=await connection.getBlockTime(read.context.slot);
  assert(Number.isSafeInteger(time)&&time>0,'Finalized developer release time unavailable.');
  if(stopped())return 'stopped';
  if(time<unlockAt)return 'locked';
  preparation=await execution.prepare(lookup);
 }
 for(let n=0;n<2;n++){
  assert(preparation.kind===developerReleaseKind&&preparation.phase==='release'&&preparation.intentId.endsWith(':'+mint)
   &&hex(preparation.preparationId)&&hex(preparation.messageHash)&&hex(preparation.intentHash)
   &&preparation.walletSigners.length===0&&preparation.financialAdmission===false,'Exact retained developer preparation required.');
  const target={schemaVersion:1,preparationId:preparation.preparationId};
  const prior=await execution.recover(target);
  if(stopped())return 'stopped';
  assert(prior.messageHash===preparation.messageHash,'Retained developer release message changed.');
  if(prior.status==='prepared'){
   assert(prior.preparationId===target.preparationId);
   if(!n&&retained){
    // Only after verifying that no reservation exists may a producer refresh
    // a provably expired unsigned preview. A concurrent original still wins.
    const fresh=await execution.prepare(lookup);
    if(stopped())return 'stopped';
    assert(fresh.intentId===preparation.intentId&&fresh.intentHash===preparation.intentHash);
    if(fresh.preparationId!==preparation.preparationId){preparation=fresh;continue;}
    assert(fresh.messageHash===preparation.messageHash);
    preparation=fresh;
   }
   if(preparation.status==='recovery-only')return 'pending';
  }else{
   assert(prior.family==='developer'&&prior.phase==='release'&&prior.intentId===preparation.intentId
    &&prior.intentHash===preparation.intentHash,'Retained developer release identity changed.');
   if(prior.terminalOutcome||prior.transportState||preparation.status==='recovery-only')return prior.terminalOutcome||'pending';
   assert(prior.transportState===null&&prior.terminalOutcome===null&&typeof prior.originalArchived==='boolean');
  }
  // A concurrent driver can only consume the same journal ticket once.
  const result=await execution.execute(target);
  assert(result.family==='developer'&&result.phase==='release'&&result.messageHash===preparation.messageHash
   &&result.intentHash===preparation.intentHash&&result.intentId===preparation.intentId);
  return result.terminalOutcome||'pending';
 }
 return 'pending';
}

export function createPrivateDeveloperWorker({custodyResident,execution}){
 const {store,generation}=requireDevnetGenerationCustodyResident(custodyResident);
 const {context}=requireDevnetGenerationAdmission(generation);
 assert(context.custodyBootstrap&&context.store===store&&!context.priceBootstrap&&!context.residentBootstrap);
 const configured=()=>standardDeveloperConfig(context.policy.generation.deployment,context.env);
 const enabled=Boolean(configured());
 let stopped=false,timer,active,cursor='';
 const closed=()=>stopped||!enabled||!configured()||processLifecycle.isSealed('worker');
 async function scan(){
  await custodyResident.assertCurrent();
  const state=await store.read();
  const candidates=Object.keys(state.launches||{}).filter(mint=>{
   const row=state.launches[mint];
   return row?.developerTokenLock?.status==='funded'&&row.marketingAgency&&row.mint===mint
    &&state.devnetGenerationSources?.['protected-v3-launch:'+mint]?.native?.signature===row.signature;
  }).sort();
  const first=candidates.findIndex(mint=>mint>cursor),start=first<0?0:first;
  let pending=0,failed=0;
  for(const mint of candidates.slice(start,start+4)){
   if(closed())break;
   cursor=mint;
   try{
    const status=await advanceDeveloperRelease({execution,mint,connection:context.connection,unlockAt:state.launches[mint].developerTokenLock.unlockAt,stopped:closed});
    if(status==='pending')pending++;
    if(status==='failed')failed++;
   }catch{failed++;}
  }
  return {pending,failed};
 }
 function tick(){
  if(closed())return Promise.resolve({disabled:true});
  if(!active){
   active=processLifecycle.runRoot({group:'worker',name:'private-developer-release'},scan).finally(()=>{active=null;});
  }
  return active;
 }
 function run(){void tick().then(result=>{
  if(result.failed)console.warn(JSON.stringify({event:'developer_release_recovery_required',count:result.failed}));
 },()=>console.warn(JSON.stringify({event:'developer_release_scan_unavailable'})));}
 return Object.freeze({enabled,tick,start(){if(!closed()&&!timer){timer=setInterval(run,60000);timer.unref();run();}},
  stop(){stopped=true;clearInterval(timer);},async drain(){if(active)await Promise.allSettled([active]);}});
}
