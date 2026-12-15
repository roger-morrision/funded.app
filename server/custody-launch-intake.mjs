// The private primary accepts only the fixed creator-paid Standard launch.
// Browser data never selects a custody signer, destination or program.
import {finalizedMessageFee} from './finalized-message-fee.mjs';
import assert from 'node:assert/strict';
import {lstatSync,realpathSync} from 'node:fs';
import {inspectStandardVaultBudget} from './custody-reservation-journal.mjs';
import {buildCustodyRewardTransaction} from './custody-native-reward-builders.mjs';
import {observeCustodyAuthorityBalance} from './custody-native-costs.mjs';
import {PublicKey,AddressLookupTableAccount,AddressLookupTableProgram} from '@solana/web3.js';
import {GLOBAL_PDA,PUMP_SDK,PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';
import {agencyProtocolSplit,deriveAgencyConfigV3} from '../agency-mint-router-v3.js';
import {MARKETING_AGENCY_POLICY} from '../config/marketing-agency.js';
import {verifyStandardAgencyConfig} from './custody-launch-agency.mjs';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission,verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
import {standardDeveloperConfig} from './custody-standard-developer.mjs';
import {createCustodyLaunchWallet,standardMetadataLease} from './custody-launch-wallet.mjs';
import {createLaunchSetupProducer} from './devnet-generation-launch-setup.mjs';
import {createLaunchServiceQuoteProducer,launchServiceExact as exact,readCustodyLaunchServicePolicy} from './custody-launch-service-quote.mjs';
import {bindCustodyResidentRole,requireCustodyResidentRole} from './custody-resident-role.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const transports=new WeakMap(),budgets=new WeakMap();
export async function requireStandardLaunchTransport(input,resident,heldId=null){
 const saved=transports.get(input);
 assert(saved&&saved.resident===resident,'Actual private Standard intake required before creator transport.');
 return budgets.get(await saved.config(heldId));
}
export function createStandardLaunchIntake(options){
 const {custodyResident}=exact(options,['custodyResident']),actual=requireDevnetGenerationCustodyResident(custodyResident);
 const {generation,policy,store,rewardStore}=actual,{context}=requireDevnetGenerationAdmission(generation),{env,connection}=context;
 const {programId,authority,programDataSha256}=policy.generation.deployment;
 const pinned=readCustodyLaunchServicePolicy(context);assert(pinned.standardAgency,'Pinned Standard agency policy required.');
 const wallet=createCustodyLaunchWallet(options),quote=createLaunchServiceQuoteProducer(options),setup=createLaunchSetupProducer(options);
 let stopped=false;const active=new Set();
 const check=()=>{assert(!stopped);assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);generation.assertStoreBindings({store,rewardStore});};
 async function config(heldId=null){
  check();await custodyResident.assertCurrent();assert.deepEqual(readCustodyLaunchServicePolicy(context),pinned);
  for(const flag of ['FUNDED_V3_LAUNCH_ENABLED','FUNDED_V3_COLLECTION_ENABLED','FUNDED_V3_SETTLEMENT_ENABLED','FUNDED_V3_AGENCY_ENABLED'])assert.equal(env[flag],'true');
  assert(env.FUNDED_V3_X_CLAIMS_ENABLED!=='true'&&env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID===programId&&env.FUNDED_V3_PROGRAM_DATA_SHA256===programDataSha256);
  const role=await bindCustodyResidentRole({resident:custodyResident,signerPublicKey:authority});
  const reference=requireCustodyResidentRole(role,{resident:custodyResident,role:'authority',publicKey:authority});
  // Check availability without opening signing material before reservation.
  const file=lstatSync(reference.keyFile);
  assert(file.isFile()&&file.uid===0&&(file.mode&0o077)===0&&file.size>=64&&file.size<=4096&&realpathSync(reference.keyFile)===reference.keyFile,'Private authority reference unavailable.');
  const table=new PublicKey(env.FUNDED_LAUNCH_RESERVE_LOOKUP_TABLE),native=await verifyDevnetGenerationNativeContext({policy,connection});
  const read=await connection.getMultipleAccountsInfoAndContext([deriveAgencyConfigV3(programId).address,table,GLOBAL_PDA],{commitment:'finalized',minContextSlot:native.slot});
  assert(Number.isSafeInteger(read?.context?.slot)&&read.context.slot>=native.slot&&read.value.length===3);
  const [agency,lookup,global]=read.value;
  verifyStandardAgencyConfig(agency,programId,pinned.standardAgency);
  assert(lookup?.owner?.equals(AddressLookupTableProgram.programId)&&lookup.executable===false);
  const lut=new AddressLookupTableAccount({key:table,state:AddressLookupTableAccount.deserialize(lookup.data)});
  assert(lut.isActive()&&lut.state.lastExtendedSlot<read.context.slot&&lut.state.addresses.length>0,'Active mature reserve lookup table required.');
  assert(global?.owner?.equals(PUMP_PROGRAM_ID)&&global.executable===false);
  const pump=PUMP_SDK.decodeGlobal(global);assert(pump.createV2Enabled&&String(pump.tokenTotalSupply)==='1000000000000000');
  const lifetime=await connection.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:read.context.slot});
  assert(Number.isSafeInteger(lifetime?.context?.slot)&&lifetime.context.slot>=read.context.slot);
  const {blockhash,lastValidBlockHeight}=lifetime.value;
  // Only a fee query. The actual new mint receives a separate exact vault
  // quote and reservation after its creator transaction is finalized.
  const sample=buildCustodyRewardTransaction({kind:'reward-vault-v1',authority,input:{cluster:'devnet',programId,programDataSha256,mint:String(table),blockhash,lastValidBlockHeight}});
  const fee=await finalizedMessageFee(connection,sample.compileMessage(),lifetime.context.slot);
  const rent=await connection.getMinimumBalanceForRentExemption(73,'finalized');
  assert(Number.isSafeInteger(fee?.context?.slot)&&fee.context.slot>=lifetime.context.slot&&Number.isSafeInteger(fee.value)&&fee.value>0&&Number.isSafeInteger(rent)&&rent>0);
  const balance=await observeCustodyAuthorityBalance({store,generation,authority,minContextSlot:fee.context.slot});
  const budget=await inspectStandardVaultBudget({store,generation,balance,maximumDebitLamports:fee.value+rent,heldId});
  await custodyResident.assertCurrent();check();assert.deepEqual(readCustodyLaunchServicePolicy(context),pinned);
  const developerTokenLock=standardDeveloperConfig(policy.generation.deployment,env);
  const result={ready:true,cluster:'devnet',standardLaunch:true,programId,initialAuthority:authority,programDataSha256,generationAdmission:generation.publicDescriptor(),
   beneficiaryRoutingOnChainEnforced:true,atomicLaunchV1:{enabled:false},protocolSplit:agencyProtocolSplit(),
   agency:{version:MARKETING_AGENCY_POLICY.version,configRevision:pinned.standardAgency.revision,selectedAgents:[...pinned.standardAgency.selectedAgents]},
   reserve:{authority,programId,lookupTable:String(table),...(developerTokenLock?{developerTokenLock}:{})},serviceFees:{...structuredClone(pinned.serviceFees),hash:pinned.policyHash,recipient:pinned.recipient},reasons:[]};
  budgets.set(result,budget);return result;
 }
 async function dispatch(action,raw){
  check();
  if(action==='config'){exact(raw,[]);return config();}
  if(action==='metadata-lease')return standardMetadataLease({generation,...exact(raw,['mint','preparationId']),reserve:true});
  if(action==='archive')return wallet.submitWallet(exact(raw,['mint','preparationId','walletTransactionBase64']));
  if(action==='recover')return wallet.recoverStandard(raw);
  if(action==='inspect')return wallet.inspectStandard(raw);
  if(action==='cancel-unprepared')return wallet.cancelUnprepared(raw);
  if(action==='setup'){
   const registration=await wallet.finalizedRegistration(raw);check();
   const {mint,stage,setupId}=await setup.recordNativeCreation(registration);check();
   return {mint,stage,setupId};
  }
  const input=structuredClone(raw);if(action!=='submit'){await config();check();}
  if(action==='metadata'){
   const request=exact(input,['mint','creator','kind','metadataStatementHash','mintIntentSignature','creatorAuthorization']);
   assert(request.kind==='protected-v3-launch'&&!request.creatorAuthorization.authorization);
   const prepared=await generation.prepareLaunch(request);
   const {retired}=await standardMetadataLease({generation,mint:prepared.mint,preparationId:prepared.preparationId});
   return {...prepared,retired};
  }
  if(action==='quote'){
   const {mint}=exact(input,['mint']),saved=(await store.read()).devnetGenerationLaunchPreparations?.[mint];
   assert(saved?.kind==='protected-v3-launch'&&saved.creatorAuthorization.kind==='wallet-metadata-v1');
   await generation.inspectLaunchPreparation({mint,preparationId:saved.id});check();
   const row=await quote.issue({mint,payer:saved.creator});
   return Object.fromEntries(['id','mint','payer','cluster','genesisHash','amountLamports','recipient','policyHash','createdAt','expiresAt'].map(k=>[k,row[k]]));
  }
  if(action==='prepare')return (await wallet.prepare(input)).preparation;
  if(action==='submit'){
   transports.set(input,{resident:custodyResident,config});
   try{return await wallet.submitStandard(input);}finally{transports.delete(input);}
  }
  throw Error('Unsupported Standard launch operation.');
 }
 const request=(action,input)=>{
  const operation=trackProcessOperation('standard-launch-intake',()=>dispatch(action,input));active.add(operation);
  void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;
 };
 return Object.freeze({request,stop(){stopped=true;wallet.stop();quote.stop();setup.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await Promise.all([wallet.drain(),quote.drain(),setup.drain()]);}});
}
