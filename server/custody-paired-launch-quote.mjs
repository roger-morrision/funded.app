// Private quote capture, never a launch permit. A separate paired creator
// statement, shared cross-lane wallet barrier and source verifier are required.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {getAssociatedTokenAddressSync} from '@solana/spl-token';
import {PUMP_SDK,PUMP_PROGRAM_ID,PUMP_FEE_PROGRAM_ID,PUMP_FEE_CONFIG_PDA,GLOBAL_PDA,
 QUOTE_CONTROL_PDA,getBuySolAmountFromTokenAmount} from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import {metadataStatementHash} from '../atomic-launch-authorization.js';
import {deriveAgencyConfigV3} from '../agency-mint-router-v3.js';
import {launchReserveAddresses,launchBuyCapacity} from '../launch-community-reserve.js';
import {allocationAuditHash as hash} from './allocation-audit-hash.mjs';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationLaunchPreparationIdentity,verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
import {requireMutableDevnetGenerationContext} from './devnet-generation-registry.mjs';
import {canonicalGenerationJSON,devnetGenerationDigests} from './devnet-generation-policy.mjs';
import {readCustodyLaunchServicePolicy,readCustodyPolicyFile} from './custody-launch-service-quote.mjs';
import {pairedFields,pairedKey,pairedLaunchInput,pairedLaunchBinding,pairedLaunchPolicyReferences,validatePairedLaunchPolicy,pairedQuoteDenied} from './custody-paired-launch-policy.mjs';
import {buildUnsignedPairedLaunch} from './custody-paired-launch-wire.mjs';
import {requirePairedLaunchQuoteSnapshot} from './postgres/paired-launch-quotes.mjs';
import * as factory from './postgres-store.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const transitions=new WeakMap(),selectors=new WeakMap();
// A repository read also needs the private policy owner. Plain selector JSON
// cannot supply the service policy, its byte pin or an alternate validator.
export function requirePairedLaunchQuoteSelector(value,repository){
 const owned=selectors.get(value);
 assert(owned&&owned.repository===repository,'Actual primary paired launch quote selector required.');
 return owned.guard;
}
export function consumePairedLaunchQuoteTransition(ticket,repository){
 const saved=transitions.get(ticket);
 assert(saved&&saved.repository===repository,'Actual private paired quote producer transition required.');
 transitions.delete(ticket);return saved;
}
function environment(context){
 const {env,policy}=context,g=policy.generation,{programId,programDataSha256,authority}=g.deployment;
 const selected=pairedLaunchPolicyReferences(env);
 assert(selected.enabled,'Private paired launch quotes disabled.');
 requireMutableDevnetGenerationContext(context);
 for(const flag of ['FUNDED_V3_LAUNCH_ENABLED','FUNDED_V3_AGENCY_ENABLED','FUNDED_V3_COLLECTION_ENABLED','FUNDED_V3_SETTLEMENT_ENABLED'])
  assert.equal(env[flag],'true','Paired native prerequisites unavailable.');
 assert(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID===programId&&env.FUNDED_V3_PROGRAM_DATA_SHA256===programDataSha256,'Paired native deployment differs.');
 const {generationIdentityDigest,runtimeReleaseDigest}=devnetGenerationDigests(policy);
 const binding=pairedLaunchBinding({generationId:g.generationId,generationIdentityDigest,runtimeReleaseDigest,
  programId,programDataSha256,authority,genesisHash:g.genesisHash});
 const base=structuredClone(readCustodyLaunchServicePolicy(context));assert(base.standardAgency,'Current agency pin required.');
 const {runtimeReleaseDigest:release,...stable}=binding;
 const pins={...stable,metadataOrigin:env.DEVNET_METADATA_ORIGIN,baseLaunchServicePolicySha256:base.servicePolicySha256};
 const paired=validatePairedLaunchPolicy(readCustodyPolicyFile(selected.policyFile,selected.policySha256),pins);
 const deployment={...stable,cluster:'devnet',metadataOrigin:paired.metadataOrigin,lookupTable:paired.lookupTable,
  lookupAuthority:paired.lookupAuthority,lookupTableHash:paired.lookupTableHash,agency:base.standardAgency,
  serviceAmountLamports:base.serviceFees.policy.launchLamports,serviceRecipient:base.recipient,servicePolicyHash:base.policyHash};
 return {binding,selected,base,paired,deployment};
}
function accountsFor(input,prepared,p){
 const {programId,authority,quoteMint,tokenProgram}=p,{mint,payer}=input;
 const reserve=launchReserveAddresses({mint,payer,programId,authority});
 const absent=[...new Set([...prepared.absence.addresses,String(reserve.source),String(reserve.destination)])].map(pairedKey);
 const required={global:GLOBAL_PDA,fees:PUMP_FEE_CONFIG_PDA,quoteControl:QUOTE_CONTROL_PDA,
  agency:deriveAgencyConfigV3(programId).address,mint:pairedKey(quoteMint),
  walletQuote:getAssociatedTokenAddressSync(pairedKey(quoteMint),pairedKey(payer),false,pairedKey(tokenProgram)),lookupTable:pairedKey(p.lookupTable)};
 const keys=[...absent,...Object.values(required)];
 assert(keys.length<=64&&new Set(keys.map(String)).size===keys.length,'Conflicting native quote accounts.');
 return {required,absent,keys};
}
function bankData(read,accounts,minSlot){
 const slot=read?.context?.slot,{required,keys,absent}=accounts;
 assert(Number.isSafeInteger(slot)&&slot>=minSlot&&Array.isArray(read.value)&&read.value.length===keys.length,'Coherent finalized quote bank required.');
 for(let i=0;i<absent.length;i++)assert.equal(read.value[i],null,'Launch mint or protected account already exists.');
 const data=Object.fromEntries(Object.entries(required).map(([name,address],k)=>{
  const a=read.value[k+absent.length];
  assert(a&&a.executable===false&&Buffer.isBuffer(a.data)&&a.data.length>0&&a.data.length<=24576,'Native paired launch account unavailable.');
  return [name,{address:String(address),owner:String(a.owner),executable:false,dataBase64:a.data.toString('base64')}];
 }));
 return {slot,data};
}
function priceFor(input,p,bank){
 const decode=(account,owner)=>{
  assert.equal(account.owner,String(owner),'Wrong paired pricing account owner.');
  return {data:Buffer.from(account.dataBase64,'base64')};
 };
 const global=PUMP_SDK.decodeGlobal(decode(bank.global,PUMP_PROGRAM_ID));
 const feeConfig=PUMP_SDK.decodeFeeConfig(decode(bank.fees,PUMP_FEE_PROGRAM_ID));
 const quoteControl=PUMP_SDK.decodeQuoteControl(decode(bank.quoteControl,PUMP_PROGRAM_ID));
 const {reserveBaseUnits}=launchBuyCapacity({global,decimals:6,reserveTokens:input.communityAllocation*10_000_000});
 const price=getBuySolAmountFromTokenAmount({global,feeConfig,quoteControl,quoteMint:pairedKey(p.quoteMint),
  amount:new BN(String(reserveBaseUnits)),mintSupply:null,bondingCurve:null});
 assert(price.gtn(0)&&BigInt(price.toString())<=BigInt(p.maximumQuoteUnits),'Quote exceeds operator ceiling or has no price.');
 return price.toString();
}
function projection(row,databaseNow){
 const w=row.wire;
 return Object.freeze({version:1,kind:row.kind,quoteId:row.id,...row.input,tokenProgram:w.tokenProgram,decimals:w.decimals,
  reserveBaseUnits:w.reserveBaseUnits,quotedQuoteUnits:w.quotedQuoteUnits,maximumQuoteUnits:w.maximumQuoteUnits,
  serviceFeeLamports:w.serviceFeeLamports,messageHash:w.messageHash,commitmentHash:row.commitmentHash,
  createdAt:row.createdAt,expiresAt:row.expiresAt,status:databaseNow>=Date.parse(row.expiresAt)?'expired':'retained',...pairedQuoteDenied});
}

export function createCustodyPairedLaunchQuoteProducer(options){
 const {custodyResident}=pairedFields(options,'custodyResident');
 const owner=requireDevnetGenerationCustodyResident(custodyResident),{generation,store,rewardStore}=owner;
 const {context}=requireDevnetGenerationAdmission(generation),{connection}=context,pins=environment(context);
 assert(typeof factory.requireOwnedPairedLaunchQuoteRepository==='function','Private paired quote factory wiring unavailable.');
 const repository=factory.requireOwnedPairedLaunchQuoteRepository(store);
 const {binding,selected,paired:p,deployment}=pins;
 const active=new Set();let stopped=false;
 function check(){
  assert(!stopped,'Paired launch quote producer stopped.');
  assert.equal(requireDevnetGenerationCustodyResident(custodyResident),owner);
  assert.equal(requireDevnetGenerationAdmission(generation).context,context);assert.equal(context.connection,connection);
  assert.equal(factory.requireOwnedPairedLaunchQuoteRepository(store),repository);generation.assertStoreBindings({store,rewardStore});
  assert(same(environment(context),pins),'Current paired launch policy changed.');
 }
 const after=async operation=>{const result=await operation;check();return result;};
 const current=async()=>{check();await after(custodyResident.assertCurrent());};
 function run(work){
  const op=trackProcessOperation('private-paired-launch-quote',async()=>{check();return work();});
  active.add(op);void op.then(()=>active.delete(op),()=>active.delete(op));return op;
 }
 function scope({mint,payer,preparationId,quoteMint},quoteId=null){
  assert(quoteMint===p.quoteMint,'Quote asset outside paired launch policy.');
  const selector=Object.freeze({binding,mint,payer,preparationId,quoteMint,quoteId});
  selectors.set(selector,{repository,guard(row){
   check();
   // The complete deployment includes the real base-policy SOL fee, treasury,
   // policy hash and agency snapshot, not just the internally consistent memo.
   if(row)assert(row.policySha256===selected.policySha256&&same(row.policy,p)&&same(row.capture.deployment,deployment),
    'Stored paired operator policy or captured deployment differs.');
  }});
  return selector;
 }
 async function read(identity){
  await current();
  const {receipt}=await after(repository.read(identity));
  const snapshot=requirePairedLaunchQuoteSnapshot(receipt,repository);
  if(snapshot.row)assert(snapshot.row.policySha256===selected.policySha256&&same(snapshot.row.policy,p)
   &&same(snapshot.row.capture.deployment,deployment),'Retained paired launch policy changed; original held.');
  return {receipt,...snapshot};
 }
 async function metadata(input){
  const {mint,preparationId,payer}=input;
  const prepared=await after(generation.inspectLaunchPreparation({mint,preparationId}));
  assert.equal(requireDevnetGenerationLaunchPreparationIdentity(prepared).generation,generation);
  assert(prepared.kind==='protected-v3-launch'&&prepared.id===preparationId&&prepared.mint===mint&&prepared.creator===payer
   &&prepared.creatorAuthorization.kind==='wallet-metadata-v1','Original wallet metadata preparation required.');
  const record=await after(store.readMetadata(mint));
  assert(record&&record.mint===mint&&record.creatorWallet===payer&&await after(metadataStatementHash(record))===prepared.metadataStatementHash,
   'Original signed paired metadata differs.');
  return prepared;
 }
 async function observe(input,first){
  const prepared=await metadata(input),accounts=accountsFor(input,prepared,p);
  const nativeContext=await after(verifyDevnetGenerationNativeContext({policy:context.policy,connection,minContextSlot:prepared.absence.slot}));
  const minContextSlot=Math.max(prepared.absence.slot,nativeContext.slot);
  const observeBank=async minimum=>bankData(await after(connection.getMultipleAccountsInfoAndContext(accounts.keys,
   {commitment:'finalized',minContextSlot:minimum})),accounts,minimum);
  const bank=await observeBank(minContextSlot);
  const blockTime=await after(connection.getBlockTime(bank.slot));
  assert(Number.isSafeInteger(blockTime)&&blockTime>0&&Number.isSafeInteger(blockTime*1000),'Finalized block time required.');
  const lifetime=await after(connection.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:bank.slot}));
  assert(Number.isSafeInteger(lifetime?.context?.slot)&&lifetime.context.slot>=bank.slot,'Finalized blockhash context required.');
  const {blockhash,lastValidBlockHeight}=lifetime.value;
  const blockHeight=await after(connection.getBlockHeight({commitment:'finalized',minContextSlot:lifetime.context.slot}));
  const quotedQuoteUnits=priceFor(input,p,bank.data),{name,symbol}=prepared.creatorAuthorization.record;
  const {preparationId,...selections}=input;
  const terms={...selections,name,symbol,solClaimPercent:0,tokenProgram:p.tokenProgram,decimals:p.decimals,
   feeRecipient:p.feeRecipient,buybackFeeRecipient:p.buybackFeeRecipient,quotedQuoteUnits,maximumQuoteUnits:quotedQuoteUnits};
  const {databaseNow:created,candidateId:id}=first;
  const createdAt=new Date(created).toISOString(),expiresAt=new Date(created+600000).toISOString();
  const service={cluster:'devnet',genesisHash:binding.genesisHash,id:'launch_service_'+created+'_'+id.slice(-16),payer:input.payer,
   mint:input.mint,recipient:deployment.serviceRecipient,policyHash:deployment.servicePolicyHash,amountLamports:deployment.serviceAmountLamports,
   createdAt,expiresAt};
  const native={...bank.data,commitment:'finalized',slot:bank.slot,minContextSlot,blockHeight,lastValidBlockHeight,blockhash};
  // The diagnostic hashes its input serialization. Give it canonical field
  // order so the original capture hash can be verified after jsonb readback.
  const capture=JSON.parse(canonicalGenerationJSON({terms,native,deployment,service}));
  const wire=await after(buildUnsignedPairedLaunch(capture));
  assert(same(await metadata(input),prepared),'Original paired preparation changed during quote.');
  const latest=await after(verifyDevnetGenerationNativeContext({policy:context.policy,connection,minContextSlot:lifetime.context.slot}));
  const reread=await observeBank(Math.max(latest.slot,lifetime.context.slot));
  assert(same(reread.data,bank.data),'Native paired account bytes changed during quote.');
  const config={commitment:'finalized',minContextSlot:reread.slot};
  const valid=await after(connection.isBlockhashValid(blockhash,config));
  const height=await after(connection.getBlockHeight(config));
  assert(valid?.value===true&&Number.isSafeInteger(valid.context?.slot)&&valid.context.slot>=reread.slot
   &&Number.isSafeInteger(height)&&height>=blockHeight&&height<lastValidBlockHeight,'Paired quote blockhash expired.');
  await current();
  const row={version:1,kind:'paired-v3-launch-quote',id,binding,input,policySha256:selected.policySha256,policy:p,
   metadataStatementHash:prepared.metadataStatementHash,createdAt,expiresAt,blockTime,capture,wire};
  return {...row,commitmentHash:hash(row)};
 }
 function retained(snapshot,input){
  const {row,databaseNow}=snapshot;
  assert(row&&same(row.input,input),'Original paired launch selections differ.');
  assert(databaseNow>=Date.parse(row.createdAt)&&databaseNow+60000<Date.parse(row.expiresAt),'Paired quote expired or within expiry margin. Original retained.');
  return projection(row,databaseNow);
 }
 check();
 return Object.freeze({
  async issue(value){
   const input=pairedLaunchInput(value),identity=scope(input);
   return run(async()=>{
    const first=await read(identity);
    if(first.row)return retained(first,input);
    const row=await observe(input,first),ticket=Object.freeze({});
    transitions.set(ticket,{repository,receipt:first.receipt,row});
    try{
     const {receipt}=await after(repository.issue(identity,ticket));
     const committed=requirePairedLaunchQuoteSnapshot(receipt,repository);
     const latest=await read(identity);
     assert(same(latest.row,committed.row),'Paired quote commit changed across current checks.');
     return retained(latest,input);
    }finally{transitions.delete(ticket);}
   });
  },
  async inspect(value){
   const i=pairedFields(value,'mint payer preparationId quoteMint quoteId');
   for(const v of Object.values(i))assert(typeof v==='string'&&v.length<=96,'Exact paired quote selector required.');
   const identity=scope(i,i.quoteId);
   return run(async()=>{
    const saved=await read(identity);assert(saved.row,'No matching original paired quote.');
    return projection(saved.row,saved.databaseNow);
   });
  },
  stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}
 });
}
