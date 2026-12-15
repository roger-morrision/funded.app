// Creator consent only. Proposed protocol economics are NOT platform approval.
// This proof cannot authorize a source, reservation, key, signature or transport.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,TransactionMessage,AddressLookupTableAccount,AddressLookupTableProgram} from '@solana/web3.js';
import {GLOBAL_PDA,PUMP_SDK,PUMP_PROGRAM_ID,pumpIdl,getBuySolAmountFromTokenAmount} from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationLaunchPreparationIdentity,verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
import {requireLaunchSetupContext} from './custody-launch-setup-eligibility.mjs';
import {launchServiceExact as exact,readCustodyLaunchServicePolicy} from './custody-launch-service-quote.mjs';
import {requireOwnedLaunchServiceQuoteRepository} from './postgres-store.mjs';
import {requireLaunchServiceQuoteSnapshot} from './postgres/launch-service-quotes.mjs';
import {decodeCustodyWire,custodyHash} from './custody-native-costs.mjs';
import {canonicalLaunchPolicy,launchPolicyStatement} from '../launch-policy-auth.js';
import {metadataStatementHash} from '../atomic-launch-authorization.js';
import {buildAgencyMintV3InitializeInstruction,deriveAgencyConfigV3} from '../agency-mint-router-v3.js';
import {verifyStandardAgencyTerms,verifyStandardAgencyConfig} from './custody-launch-agency.mjs';
import {buildProtectedMintRouterV3InitializeInstruction} from '../mint-router-v3.js';
import {standardDeveloperConfig,standardDeveloperPurchase} from './custody-standard-developer.mjs';
import {developerLockAddresses} from '../developer-token-lock.js';
import {launchReserveInstructions} from '../launch-community-reserve.js';
import {launchServiceFeeInstructions} from '../launch-service-fee.js';
import {devnetLaunchMetadataUri,normalizeDevnetMetadataOrigin} from '../devnet-metadata.js';
import {normalizeLaunchInput} from '../launch-core.js';
import {trackProcessOperation} from './process-lifecycle.mjs';
const proofs=new WeakMap(),registrationFields=['chain','cluster','mint','creatorWallet','signature','communityAllocation','metadataUri','feeDistribution','pumpFeeRoute','launchServiceFee','policyStatement','policySignature'];
function key(v){assert(typeof v==='string'&&String(new PublicKey(v))===v&&v!==String(PublicKey.default),'Canonical nondefault creator policy key required.');return new PublicKey(v);}
function snapshot(value,depth=0){
 assert(depth<12,'Bounded creator policy data required.');if(value===null||typeof value==='boolean')return value;if(typeof value==='string'){assert(value.length<16384);return value;}if(typeof value==='number'){assert(Number.isFinite(value));return value;}
 assert(value&&typeof value==='object'&&(Object.getPrototypeOf(value)===Object.prototype||Array.isArray(value)),'Plain creator policy data required.');const d=Object.getOwnPropertyDescriptors(value),names=Reflect.ownKeys(d);assert(names.length<200,'Bounded creator policy fields required.');
 if(Array.isArray(value)){assert(names.length===value.length+1);return Array.from({length:value.length},(_,i)=>{assert(d[i]?.enumerable&&Object.hasOwn(d[i],'value'),'Creator policy accessors refused.');return snapshot(d[i].value,depth+1);});}
 return Object.fromEntries(names.map(name=>{assert(typeof name==='string'&&d[name].enumerable&&Object.hasOwn(d[name],'value'),'Creator policy accessors refused.');return[name,snapshot(d[name].value,depth+1)];}));
}
export function requireCustodyLaunchCreatorPolicy(proof,pins){
 const saved=proofs.get(proof);assert(saved,'Actual private creator consent proof required.');const p=exact(pins,['custodyResident','mint','preparationId','messageHash']);saved.check();
 assert(p.custodyResident===saved.owner&&requireDevnetGenerationCustodyResident(p.custodyResident)===saved.actual&&p.mint===saved.facts.mint&&p.preparationId===saved.facts.preparationId&&p.messageHash===saved.facts.messageHash,'Creator consent proof owner/message differs.');return structuredClone(saved.facts);
}
export function createCustodyLaunchCreatorPolicy(options){
 const {custodyResident}=exact(options,['custodyResident']),actual=requireDevnetGenerationCustodyResident(custodyResident),{store,generation,rewardStore,policy}=actual,{context}=requireDevnetGenerationAdmission(generation);
 requireLaunchSetupContext(context);const repository=requireOwnedLaunchServiceQuoteRepository(store),captured=readCustodyLaunchServicePolicy(context),g=policy.generation,active=new Set();let stopped=false;
 const check=()=>{assert(!stopped,'Creator policy verifier stopped.');assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);assert.equal(requireLaunchSetupContext(context),context);assert.equal(requireOwnedLaunchServiceQuoteRepository(store),repository);generation.assertStoreBindings({store,rewardStore});assert(same(readCustodyLaunchServicePolicy(context),captured),'Creator policy private service policy changed.');};
 const after=async work=>{const result=await work;check();return result;};
 const current=async()=>{check();await after(custodyResident.assertCurrent());};
 const quote=async(id,mint,creator)=>{
  const result=await after(repository.read({quoteId:id,generationId:g.generationId,generationIdentityDigest:generation.publicDescriptor().generationIdentityDigest})),{row,databaseNow}=requireLaunchServiceQuoteSnapshot(result.receipt,repository);
  assert(row?.kind==='standard-v3-launch-setup'&&row.id===id&&row.mint===mint&&row.payer===creator&&row.servicePolicySha256===captured.servicePolicySha256&&same(row.serviceFees,captured.serviceFees)&&row.policyHash===captured.policyHash&&row.recipient===captured.recipient&&row.amountLamports===captured.serviceFees.policy.launchLamports&&same(row.binding,{generationId:g.generationId,generationIdentityDigest:generation.publicDescriptor().generationIdentityDigest,genesisHash:g.genesisHash,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority}),'Actual private creator service quote differs.');
  assert(Date.parse(row.createdAt)<=databaseNow&&Date.parse(row.expiresAt)>databaseNow+60000&&Date.parse(row.expiresAt)-Date.parse(row.createdAt)===600000,'Private creator service quote expired or near expiry.');return row;
 };
 async function verify(value,unsigned=false){
  const input=exact(value,['mint','preparationId','serviceQuoteId','transactionBase64','registration','lastValidBlockHeight']);input.registration=snapshot(input.registration);
  const agency=captured.standardAgency,developer=Object.hasOwn(input.registration,'developerLockSeconds');
  const fields=[...registrationFields,...(agency?['marketingAgency']:[]),...(developer?['developerLockSeconds']:[])];
  exact(input.registration,unsigned?fields.filter(name=>!['signature','policyStatement','policySignature'].includes(name)):fields);
  key(input.mint);assert(Number.isSafeInteger(input.lastValidBlockHeight)&&input.lastValidBlockHeight>0,'Exact creator message lifetime required.');
  const wire=decodeCustodyWire(input.transactionBase64),r=input.registration,terms=canonicalLaunchPolicy(r),creator=key(terms.creatorWallet),mint=key(input.mint),authority=key(g.deployment.authority);
  assert(r.chain==='solana'&&terms.cluster==='devnet'&&terms.mint===input.mint&&r.pumpFeeRoute.scope==='per-mint-v3'&&terms.feeRouterProgramId===g.deployment.programId&&terms.feeRouterInitialAuthority===String(authority),'Creator policy native identities differ.');
  if(agency)verifyStandardAgencyTerms(terms,agency);
  else assert(terms.protocolSplit?.agencyPercent===undefined&&!terms.marketingAgency,'Standard agency policy pin required.');
  assert(!terms.promotion&&!terms.xUserId&&terms.solClaimPercent===0,'Only Standard no-X no-promotion creator proposals are supported.');
  const escrowConfig=developer&&agency?standardDeveloperConfig(g.deployment,context.env):null;
  assert(!developer||escrowConfig&&Number.isInteger(r.developerLockSeconds)&&escrowConfig.lockPeriodsSeconds.includes(terms.developerLockSeconds),'Pinned Standard developer escrow required.');
  assert(new Set([String(creator),String(mint),String(authority)]).size===3&&String(wire.transaction.message.staticAccountKeys[0])===String(creator)&&same([...wire.requiredSigners].sort(),[String(creator),String(mint),...(agency?[]:[String(authority)])].sort()),'Exact creator mint authority signer inventory required.');
  let signature,statement;
  if(unsigned){
   assert(wire.signatures.length===0&&!Object.hasOwn(r.pumpFeeRoute,'transaction'),'The private launch preparation must be wholly unsigned.');
  }else{
   assert(wire.signatures.length===2&&wire.signatures.some(s=>s.publicKey===String(creator))&&wire.signatures.some(s=>s.publicKey===String(mint))&&!wire.signatures.some(s=>s.publicKey===String(authority)),'Exact creator and mint contributions required; authority contribution refused.');
   signature=wire.signatures.find(s=>s.publicKey===String(creator)).signature;statement=launchPolicyStatement(r);
   const policySignature=bs58.decode(r.policySignature);
   assert(terms.transaction===signature&&r.signature===signature&&r.pumpFeeRoute.transaction===signature&&r.policyStatement===statement&&policySignature.length===64&&nacl.sign.detached.verify(new TextEncoder().encode(statement),policySignature,creator.toBytes()),'Exact transaction-bound detached creator policy signature required.');
  }
  await current();for(const name of ['FUNDED_V3_LAUNCH_ENABLED','FUNDED_V3_COLLECTION_ENABLED','FUNDED_V3_SETTLEMENT_ENABLED'])assert.equal(context.env[name],'true','Current native protected configuration required.');assert(context.env.FUNDED_V3_X_CLAIMS_ENABLED!=='true','Optional creator proposal prerequisites unsupported.');
  const prepared=await after(generation.inspectLaunchPreparation({mint:input.mint,preparationId:input.preparationId}));assert.equal(requireDevnetGenerationLaunchPreparationIdentity(prepared).generation,generation);assert(prepared.kind==='protected-v3-launch'&&prepared.creator===String(creator)&&prepared.creatorAuthorization.kind==='wallet-metadata-v1','Actual wallet-metadata protected creator preparation required.');
  const metadata=await after(store.readMetadata(input.mint));assert(metadata&&await after(metadataStatementHash(metadata))===prepared.metadataStatementHash,'Actual retained signed creator metadata differs.');
  const normalized=normalizeLaunchInput({name:metadata.name,symbol:metadata.symbol,supply:1000000000,decimals:6});assert(normalized.name===metadata.name&&normalized.symbol===metadata.symbol,'Canonical signed creator metadata required.');
  const origin=normalizeDevnetMetadataOrigin(context.env.DEVNET_METADATA_ORIGIN||'https://richpad.fun'),uri=devnetLaunchMetadataUri(input.mint,origin);assert(r.metadataUri===uri,'Creator metadata URI differs from fixed native preparation.');
  const serviceQuote=await quote(input.serviceQuoteId,input.mint,String(creator));assert(same(terms.launchServiceFee,{quoteId:serviceQuote.id,policyHash:serviceQuote.policyHash,amountLamports:serviceQuote.amountLamports,recipient:serviceQuote.recipient}),'Creator-signed private service fee differs.');
  const native=await after(verifyDevnetGenerationNativeContext({policy,connection:context.connection,minContextSlot:prepared.absence.slot})),message=wire.transaction.message,lookups=message.addressTableLookups||[];assert(lookups.length<=2,'Bounded native lookup tables required.');
  if(agency)assert(message.version===0&&lookups.length===1&&String(lookups[0].accountKey)===context.env.FUNDED_LAUNCH_RESERVE_LOOKUP_TABLE,'Exact pinned Standard agency lookup table required.');
  const reserveTokens=terms.communityAllocation*10000000;assert(Number.isSafeInteger(reserveTokens)&&Number.isInteger(terms.communityAllocation),'Exact whole-percent creator reserve required.');
  const reserve=launchReserveInstructions({mint,programId:g.deployment.programId,payer:creator,authority,reserveTokens,decimals:6});
  const lock=developer?developerLockAddresses({mint,creator,programId:g.deployment.programId}):null;
  const names=[...new Set([...prepared.absence.addresses,String(reserve.source),String(reserve.destination),...(lock?[String(lock.lock),String(lock.vault)]:[])])],lookupKeys=lookups.map(l=>l.accountKey),nativeKeys=[...names.map(key),GLOBAL_PDA,...lookupKeys,...(agency?[deriveAgencyConfigV3(g.deployment.programId).address]:[])],read=await after(context.connection.getMultipleAccountsInfoAndContext(nativeKeys,{commitment:'finalized',minContextSlot:native.slot}));
  assert(Number.isSafeInteger(read?.context?.slot)&&read.context.slot>=native.slot&&read.value?.length===nativeKeys.length,'Fresh native creator account context required.');assert(read.value.slice(0,names.length).every(a=>a===null),'Creator mint/router/reserve must remain absent.');
  const nativeSnapshot=read.value.slice(names.length).map(a=>a?{owner:String(a.owner),executable:a.executable,data:Buffer.from(a.data)}:null);
  const account=read.value[names.length];assert(account?.owner?.equals(PUMP_PROGRAM_ID)&&account.executable===false,'Actual native Pump Global required.');const global=PUMP_SDK.decodeGlobal(account);assert(String(global.tokenTotalSupply)==='1000000000000000'&&global.createV2Enabled===true,'Fixed standard native supply/create policy required.');
  const tables=lookupKeys.map((k,i)=>{const a=read.value[names.length+1+i];assert(a?.owner?.equals(AddressLookupTableProgram.programId)&&a.executable===false,'Actual native lookup table owner required.');const table=new AddressLookupTableAccount({key:k,state:AddressLookupTableAccount.deserialize(a.data)});assert(table.isActive()&&table.state.lastExtendedSlot<read.context.slot,'Active mature native lookup table required.');return table;});
  if(agency)verifyStandardAgencyConfig(read.value.at(-1),g.deployment.programId,agency);
  const router=agency?buildAgencyMintV3InitializeInstruction({programId:g.deployment.programId,mint,creator,authority,shares:terms,selectedAgents:agency.selectedAgents,configRevision:agency.revision}):buildProtectedMintRouterV3InitializeInstruction({programId:g.deployment.programId,mint,creator,authority,split:terms.protocolSplit,shares:terms});assert.equal(terms.feeRouter,String(router.router.address),'Creator router beneficiary differs.');
  const actualInstructions=TransactionMessage.decompile(message,{addressLookupTableAccounts:tables}).instructions;
  const purchase=standardDeveloperPurchase({mint,creator,config:escrowConfig,quoteId:serviceQuote.id,lockSeconds:terms.developerLockSeconds,
   reserveBaseUnits:reserve.amount,global,instructions:actualInstructions});
  const fees=launchServiceFeeInstructions({payer:creator,mint,quote:serviceQuote,escrowReceiptMarker:developer});
  const solAmount=getBuySolAmountFromTokenAmount({global,feeConfig:null,mintSupply:null,bondingCurve:null,amount:new BN(String(purchase.totalBaseUnits))});assert(solAmount.gtn(0),'Actual native reserve quote required.');
  const pump=await after(PUMP_SDK.createV2AndBuyInstructions({global,mint,name:metadata.name,symbol:metadata.symbol,uri,creator:router.router.address,user:creator,amount:new BN(String(purchase.totalBaseUnits)),solAmount,mayhemMode:false,cashback:false,holderReward:false}));assert.equal(pump.length,3,'Fixed standard SDK instruction inventory required.');
  assert(actualInstructions.length===1+pump.length+reserve.instructions.length+purchase.escrow.length+fees.length,'Exact canonical creator instruction inventory required.');
  const buy=actualInstructions[3],buyAccounts=pumpIdl.instructions.find(i=>i.name==='buy').accounts;assert(buy?.programId.equals(PUMP_PROGRAM_ID),'Canonical native Pump buy required.');
  // The SDK appends the curve-v2 PDA and native buyback recipient after the IDL accounts.
  assert(buy.keys.length===buyAccounts.length+2,'Canonical Pump remaining account inventory required.');
  for(const [index,allowed]of [[buyAccounts.findIndex(a=>a.name==='fee_recipient'),[global.feeRecipient,...global.feeRecipients]],[buyAccounts.length+1,global.buybackFeeRecipients]]){const selected=buy.keys[index]?.pubkey;assert(index>=0&&selected&&!selected.equals(PublicKey.default)&&allowed.some(k=>k.equals(selected)),'Native Pump fee recipient membership differs.');pump[2].keys[index].pubkey=selected;}
  const expected=new TransactionMessage({payerKey:creator,recentBlockhash:message.recentBlockhash,instructions:[router.instruction,...pump,...reserve.instructions,...purchase.escrow,...fees]}),compiled=message.version==='legacy'?expected.compileToLegacyMessage():expected.compileToV0Message(tables);
  assert(Buffer.from(compiled.serialize()).equals(wire.message),'Exact reconstructed creator message differs.');
  const valid=await after(context.connection.isBlockhashValid(message.recentBlockhash,{commitment:'finalized',minContextSlot:read.context.slot})),height=await after(context.connection.getBlockHeight({commitment:'finalized',minContextSlot:read.context.slot}));assert(valid?.value===true&&Number.isSafeInteger(valid.context?.slot)&&valid.context.slot>=read.context.slot&&Number.isSafeInteger(height)&&height<input.lastValidBlockHeight,'Creator message native blockhash lifetime differs.');
  await current();const latest=await after(generation.inspectLaunchPreparation({mint:input.mint,preparationId:input.preparationId}));assert(same(latest,prepared),'Creator preparation changed during review.');
  const latestNative=await after(verifyDevnetGenerationNativeContext({policy,connection:context.connection,minContextSlot:read.context.slot})),absence=await after(context.connection.getMultipleAccountsInfoAndContext(nativeKeys,{commitment:'finalized',minContextSlot:latestNative.slot}));assert(absence?.context?.slot>=latestNative.slot&&absence.value?.length===read.value.length&&absence.value.slice(0,names.length).every(a=>a===null),'Creator native absence changed during review.');
  for(let i=names.length;i<read.value.length;i++){const prior=nativeSnapshot[i-names.length],latest=absence.value[i];assert(prior&&latest&&String(latest.owner)===prior.owner&&latest.executable===prior.executable&&Buffer.from(latest.data).equals(prior.data),'Creator native Global or lookup table changed during review.');}
  assert(same(await quote(input.serviceQuoteId,input.mint,String(creator)),serviceQuote),'Creator private quote changed during review.');check();
  // Unsigned review must never mint a consent capability.
  if(unsigned){
   const loaded=agency?message.resolveAddressTableLookups(tables):null;
   const resolved=loaded?{writable:loaded.writable.map(String),readonly:loaded.readonly.map(String)}:null;
   return {request:input,metadataStatementHash:prepared.metadataStatementHash,...(resolved?{resolved}:{}),platformEconomicsApproved:false,financialAdmission:false};
  }
  const proof=Object.freeze({}),facts={version:1,kind:'standard-protected-launch-creator-consent',mint:input.mint,creator:String(creator),preparationId:input.preparationId,messageHash:wire.messageHash,wireHash:wire.wireHash,signature,metadataStatementHash:prepared.metadataStatementHash,launchPolicyHash:custodyHash(terms),policyStatement:statement,canonicalPolicy:terms,serviceQuoteId:serviceQuote.id,reserveTokens:String(reserveTokens),reserveBaseUnits:String(reserve.amount),...(developer?{developerBaseUnits:String(purchase.developerBaseUnits),developerLockSeconds:terms.developerLockSeconds,developerVault:String(lock.vault)}:{}),reserveVault:String(reserve.vault),reserveDestination:String(reserve.destination),nativeSlot:absence.context.slot,platformEconomicsApproved:false,financialAdmission:false};proofs.set(proof,{owner:custodyResident,actual,check,facts:structuredClone(facts)});return proof;
 }
 const run=(value,unsigned)=>{const operation=trackProcessOperation('launch-creator-policy',async()=>{check();return verify(value,unsigned);});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 return Object.freeze({verify:value=>run(value,false),reviewUnsigned:value=>run(value,true),stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});
}
