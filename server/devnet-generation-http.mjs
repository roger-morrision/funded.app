import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {validateDevnetGenerationSelection,devnetGenerationDigest} from './devnet-generation-policy.mjs';
import {getDevnetGenerationAdmission,requireDevnetGenerationAdmission,assertDevnetGenerationSourcePermit} from './devnet-generation-admission.mjs';

// Selection only; this never establishes ownership or grants admission.
export const generationHttpBoundarySelected=generation=>generation!==undefined&&generation!==null||Boolean(getDevnetGenerationAdmission())||process.env.FUNDED_DEVNET_GENERATION_POLICY_FILE!==undefined||process.env.FUNDED_DEVNET_GENERATION_POLICY_SHA256!==undefined;

// This is request admission only. Physical sign/send boundaries independently
// require their own exact message/original permit and durable reservation.
export async function admitGenerationHttpSources({generation,store,rewardStore,mints,req,url,input=null,readInput,context=null,respond,res}){
 try{
  const active=getDevnetGenerationAdmission();if(generation===undefined)generation=active;
  if(generation===null){assert(!active&&!validateDevnetGenerationSelection(process.env),'Selected generation requires its actual owner.');return true;}
  requireDevnetGenerationAdmission(generation);
  assert(Array.isArray(mints)&&mints.length>0,'Economic source mints required.');
  const sources=[...new Set(mints.map(mint=>{assert(typeof mint==='string'&&new PublicKey(mint).toBase58()===mint,'Canonical source mint required.');return mint;}))];
  assert(req?.method==='POST'&&typeof url?.pathname==='string'&&url.pathname.startsWith('/api/'),'Exact mutating request required.');
  const method=req.method,path=url.pathname,contextSnapshot=structuredClone(context),inputSnapshot=readInput?null:structuredClone(input);
  const bindings={store,...(rewardStore?{rewardStore}:{})};generation.assertStoreBindings(bindings);await generation.assertReleaseCurrent();
  const exactInput=readInput?structuredClone(await readInput()):inputSnapshot;
  const scope={operation:'http-request',phase:'request',intentId:`${method} ${path}`,intentHash:devnetGenerationDigest({method,path,input:exactInput,context:contextSnapshot,sources})};
  // Complete the batch before any caller starts a job, preparation or signer.
  // A request permit is never returned over HTTP or promoted into a send permit.
  for(const mint of sources){
   const request={source:{kind:'protected-v3-launch',mint},...scope};
   const permit=await generation.requireSource(request);await assertDevnetGenerationSourcePermit({generation,permit,...request,...bindings});
  }
  return true;
 }catch{
  respond(res,503,{error:'This source is unavailable in the active Devnet generation.',code:'DEVNET_GENERATION_HTTP_SOURCE_UNAVAILABLE',financialAdmission:false});return false;
 }
}

// Autonomous candidate selection is observational. It cannot supply a physical
// permit or reduce a financial batch's source allocation.
export async function filterGenerationHttpCandidates({generation,store,rewardStore,rows,respond,res}){
 try{
  const active=getDevnetGenerationAdmission();if(generation===undefined)generation=active;
  if(generation===null){assert(!active&&!validateDevnetGenerationSelection(process.env),'Selected generation requires its actual owner.');return{active:false,rows};}
  requireDevnetGenerationAdmission(generation);generation.assertStoreBindings({store,...(rewardStore?{rewardStore}:{})});await generation.assertReleaseCurrent();
  const selected=await generation.filterLaunchRows(rows,{kind:'protected-v3-launch'});
  assert(Array.isArray(selected)&&selected.every(row=>rows.includes(row)),'Candidate selection must retain actual input rows.');
  return{active:true,rows:selected};
 }catch{
  respond(res,503,{error:'Generation source selection is unavailable.',code:'DEVNET_GENERATION_HTTP_SOURCE_UNAVAILABLE',financialAdmission:false});return null;
 }
}
