// Fixed-purpose app-to-primary bridge. Only typed public responses may cross it.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requirePostgresStoreIsolation} from './postgres-store.mjs';
import {validateDevnetGenerationCustodyAPISelection} from './devnet-generation-policy.mjs';
import {readCustodyResidentToken} from './custody-resident-token.mjs';
import {launchServiceExact as exact} from './custody-launch-service-quote.mjs';
import {agencyProtocolSplit} from '../agency-mint-router-v3.js';
import {MARKETING_AGENCY_POLICY,newLaunchAgencySelection} from '../config/marketing-agency.js';
import {validateServiceFees} from '../service-fees.js';
import {standardDeveloperConfig} from './custody-standard-developer.mjs';
import {createHash} from 'node:crypto';
import {decodeCustodyWire} from './custody-native-costs.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

export const standardLaunchActions=Object.freeze(['quote','prepare','archive','submit','recover','inspect','cancel-unprepared','setup']);
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function project(action,data,input,generation,deployment){
 if(action==='config'){
  const {programId,authority,programDataSha256}=deployment;
  assert(data.ready===true&&data.standardLaunch===true&&data.cluster==='devnet'&&data.programId===programId&&data.initialAuthority===authority
   &&data.programDataSha256===programDataSha256&&data.beneficiaryRoutingOnChainEnforced===true&&data.atomicLaunchV1?.enabled===false);
  assert.deepEqual(data.generationAdmission,generation.publicDescriptor());assert.deepEqual(data.protocolSplit,agencyProtocolSplit());
  const {lookupTable}=data.reserve;
  const developerTokenLock=Object.hasOwn(data.reserve,'developerTokenLock')?standardDeveloperConfig(deployment):null;
  assert.deepEqual(data.reserve,{authority,programId,lookupTable:String(new PublicKey(lookupTable)),...(developerTokenLock?{developerTokenLock}:{})});
  const {configRevision}=data.agency;assert(typeof configRevision==='string'&&/^[1-9]\d{0,19}$/.test(configRevision));
  assert.deepEqual(data.agency,{version:MARKETING_AGENCY_POLICY.version,configRevision,selectedAgents:newLaunchAgencySelection()});
  const {policy,revision,hash,recipient}=data.serviceFees;
  const fees=validateServiceFees(policy);
  assert(Number.isSafeInteger(revision)&&revision>=0&&String(new PublicKey(recipient))===recipient&&hash===createHash('sha256').update(JSON.stringify({policy:fees,revision})).digest('hex'));
  return {ready:true,cluster:'devnet',standardLaunch:true,programId,initialAuthority:authority,programDataSha256,generationAdmission:generation.publicDescriptor(),
   beneficiaryRoutingOnChainEnforced:true,atomicLaunchV1:{enabled:false},protocolSplit:agencyProtocolSplit(),agency:data.agency,reserve:data.reserve,serviceFees:{policy:fees,revision,hash,recipient},reasons:[]};
 }
 if(action==='metadata'){
  assert(data.mint===input.mint&&data.creator===input.creator&&data.kind===input.kind&&data.metadataStatementHash===input.metadataStatementHash&&typeof data.preparationId==='string'&&data.preparationId.length===36);
  assert.equal(typeof data.retired,'boolean');
  return {preparationId:data.preparationId,retired:data.retired};
 }
 if(action==='metadata-lease'){
  assert(data.mint===input.mint&&data.preparationId===input.preparationId&&typeof data.retired==='boolean');
  if(!data.retired)assert(Number.isSafeInteger(data.expiresAt)&&data.expiresAt>0);
  return exact(data,['mint','preparationId','retired',...(data.retired?[]:['expiresAt'])]);
 }
 if(action==='quote'){
  const quote=exact(data,['id','mint','payer','cluster','genesisHash','amountLamports','recipient','policyHash','createdAt','expiresAt']);
  assert(quote.mint===input.mint&&quote.cluster==='devnet'&&hex(quote.policyHash)&&/^launch_service_\d+_[a-f0-9]{16}$/.test(quote.id)&&/^\d+$/.test(quote.amountLamports));return quote;
 }
 if(action==='inspect'||action==='cancel-unprepared'){
  const {mint,creator,metadataPreparationId,registration,lastValidBlockHeight,transactionBase64,serviceQuoteId,...scope}=data;
  assert(mint===input.mint&&String(new PublicKey(creator))===creator&&typeof metadataPreparationId==='string'&&metadataPreparationId.length===36
   &&data.financialAdmission===false&&data.originalOnly===true);
  if(data.status==='cancelled-unprepared'||action==='inspect'&&data.status==='unprepared')
   return exact(data,['mint','creator','metadataPreparationId','status','originalOnly','financialAdmission']);
  assert(action==='inspect'&&Number.isSafeInteger(lastValidBlockHeight)&&lastValidBlockHeight>0&&/^launch_service_\d+_[a-f0-9]{16}$/.test(serviceQuoteId));
  exact(registration,['chain','cluster','mint','creatorWallet','communityAllocation','metadataUri','feeDistribution','pumpFeeRoute','marketingAgency','launchServiceFee']);
  const wire=decodeCustodyWire(transactionBase64);
  assert(wire.signatures.length===0&&scope.messageHash===wire.messageHash);assert.deepEqual(wire.requiredSigners,[creator,mint]);
  assert(registration.chain==='solana'&&registration.cluster==='devnet'&&registration.mint===mint&&registration.creatorWallet===creator
   &&registration.launchServiceFee.quoteId===serviceQuoteId&&!Object.hasOwn(registration.pumpFeeRoute,'transaction'));
  const recovery=project('recover',{mint,...scope},{mint,preparationId:scope.preparationId},generation,deployment);
  return {...recovery,creator,metadataPreparationId,registration,lastValidBlockHeight,transactionBase64,serviceQuoteId};
 }
 if(action==='setup'){
  assert(data.mint===input.mint&&hex(data.setupId)&&data.stage==='native-created-setup-pending');return exact(data,['mint','setupId','stage']);
 }
 assert(hex(data.preparationId)&&hex(data.messageHash)&&data.originalOnly===true&&data.financialAdmission===false);
 if(action!=='prepare')assert(data.preparationId===input.preparationId);
 if(action==='prepare'||action==='archive'){
  assert(data.kind==='protected-v3-launch-wallet'&&data.platformEconomicsApproved===false&&Array.isArray(data.walletSigners)&&data.walletSigners.length===2&&data.walletSigners[1]===input.mint);
  const prepared=action==='prepare'&&data.status==='prepared';
  assert(prepared||['wallet-archived','recovery-only'].includes(data.status));
  if(prepared){
   const costs=exact(data.economics,['creatorDebitLamports','networkFeeLamports','treasuryCreditLamports']);
   assert(Object.values(costs).every(v=>typeof v==='string'&&/^\d{1,20}$/.test(v))&&costs.treasuryCreditLamports===input.registration.launchServiceFee.amountLamports);
  }
  if(prepared)assert(data.unsignedTransactionBase64===input.transactionBase64&&data.walletSigners[0]===input.registration.creatorWallet);
  return exact(data,['schemaVersion','kind','preparationId','messageHash','walletSigners','status','originalOnly','platformEconomicsApproved','financialAdmission',...(prepared?['unsignedTransactionBase64','economics']:[])]);
 }
 assert(data.mint===input.mint&&(['prepared','wallet-archived','submitted','uncertain','finalized','failed'].includes(data.status)||action==='recover'&&data.status==='expired-unsigned'));
 assert(['prepared','expired-unsigned'].includes(data.status)?data.signature===null:typeof data.signature==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(data.signature));
 return exact(data,['mint','preparationId','messageHash','signature','status','originalOnly','financialAdmission']);
}
export function postStandardLaunch({generation,store,action,input}){
 return trackProcessOperation('standard-launch-client',async()=>{
  const {context,policy}=requireDevnetGenerationAdmission(generation),{env}=context;
  assert(!context.custodyBootstrap&&!context.priceBootstrap&&!context.residentBootstrap&&requirePostgresStoreIsolation(store).component==='app'&&validateDevnetGenerationCustodyAPISelection(env));
  assert([...standardLaunchActions,'config','metadata','metadata-lease'].includes(action));
  generation.assertStoreBindings({store});if(action!=='archive')await generation.assertReleaseCurrent();
  const url=new URL(env.FUNDED_SIGNER_URL);
  assert(['http:','https:'].includes(url.protocol)&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash);
  const response=await fetch(new URL('/custody/standard-launch/'+action,url),{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
   headers:{authorization:'Bearer '+readCustodyResidentToken(env),'content-type':'application/json'},body:JSON.stringify(input)});
  if(!response.ok){await response.body?.cancel();throw Error('Private Standard launch requires recovery.');}
  const chunks=[];let size=0;
  for await(const chunk of response.body){size+=chunk.byteLength;assert(size<=8192);chunks.push(Buffer.from(chunk));}
  await generation.assertReleaseCurrent();generation.assertStoreBindings({store});
  return project(action,JSON.parse(Buffer.concat(chunks).toString('utf8')),input,generation,policy.generation.deployment);
 });
}
