// Fresh creator consent only. This independently reconstructs the complete
// paid launch; it grants no source, budget, signer, transport or provider right.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,TransactionMessage,AddressLookupTableAccount,AddressLookupTableProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,unpackMint,unpackAccount,getAssociatedTokenAddressSync,createBurnCheckedInstruction} from '@solana/spl-token';
import {GLOBAL_PDA,PUMP_SDK,PUMP_PROGRAM_ID,pumpIdl,getBuySolAmountFromTokenAmount} from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationLaunchPreparationIdentity,verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
import {requireLaunchSetupContext} from './custody-launch-setup-eligibility.mjs';
import {launchServiceExact as exact,readCustodyPolicyFile,readCustodyLaunchServicePolicy} from './custody-launch-service-quote.mjs';
import * as factory from './postgres-store.mjs';
import {requireLaunchServiceQuoteSnapshot} from './postgres/launch-service-quotes.mjs';
import {requireLaunchPromotionQuoteSnapshot} from './postgres/launch-promotion-quotes.mjs';
import {createCustodyLaunchPromotionQuoteProducer} from './custody-launch-promotion-quote.mjs';
import {promotionLaunchPolicyReferences,validateCustodyLaunchPromotionTerms} from './custody-launch-promotion-policy.mjs';
import {decodeCustodyWire,custodyHash} from './custody-native-costs.mjs';
import {canonicalLaunchPolicy,launchPolicyStatement} from '../launch-policy-auth.js';
import {metadataStatementHash} from '../atomic-launch-authorization.js';
import {buildAgencyMintV3InitializeInstruction,deriveAgencyConfigV3,decodeAgencyConfigV3} from '../agency-mint-router-v3.js';
import {richAssetsAddress,decodeRichAssets} from '../rich-assets.js';
import {launchReserveInstructions} from '../launch-community-reserve.js';
import {launchServiceFeeInstructions} from '../launch-service-fee.js';
import {devnetLaunchMetadataUri,normalizeDevnetMetadataOrigin} from '../devnet-metadata.js';
import {normalizeLaunchInput} from '../launch-core.js';
import {trackProcessOperation} from './process-lifecycle.mjs';

const proofs=new WeakMap(),registrationFields=['chain','cluster','mint','creatorWallet','signature','communityAllocation','metadataUri','feeDistribution','pumpFeeRoute','launchServiceFee','policyStatement','policySignature','marketingAgency','creatorLaunchBurn'];
const key=value=>{assert(typeof value==='string'&&String(new PublicKey(value))===value&&value!==String(PublicKey.default),'Canonical nondefault promotion creator key required.');return new PublicKey(value);};
function snapshot(value){
 let nodes=0;const ancestors=new Set();
 const copy=(v,depth=0)=>{
  assert(++nodes<=4096&&depth<12,'Bounded promotion creator data required.');
  if(v===null||typeof v==='boolean')return v;
  if(typeof v==='number'){assert(Number.isFinite(v));return v;}
  if(typeof v==='string'){assert(v.length<16384);return v;}
  const array=Array.isArray(v);assert(v&&typeof v==='object'&&Object.getPrototypeOf(v)===(array?Array.prototype:Object.prototype)&&!ancestors.has(v),'Plain acyclic promotion creator data required.');
  ancestors.add(v);const d=Object.getOwnPropertyDescriptors(v),names=Reflect.ownKeys(d);assert(names.length<=200);
  const field=name=>{assert(d[name]?.enumerable&&Object.hasOwn(d[name],'value'),'Promotion creator data accessors refused.');return copy(d[name].value,depth+1);};
  let result;if(array){const length=d.length.value;assert(names.length===length+1);result=Array.from({length},(_,i)=>field(i));}
  else result=Object.fromEntries(names.map(name=>{assert(typeof name==='string');return[name,field(name)];}));
  ancestors.delete(v);return result;
 };return copy(value);
}
function selection(env){
 const d=Object.getOwnPropertyDescriptors(env),data={};
 for(const name of ['SOLANA_CLUSTER','VITE_SOLANA_CLUSTER','FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED','FUNDED_LAUNCH_PROMOTION_POLICY_FILE','FUNDED_LAUNCH_PROMOTION_POLICY_SHA256'])if(d[name]){
  assert(d[name].enumerable&&Object.hasOwn(d[name],'value'),'Promotion creator reference data required.');data[name]=d[name].value;
 }
 return promotionLaunchPolicyReferences(data);
}
export function requireCustodyPromotionLaunchCreatorPolicy(proof,pins){
 const saved=proofs.get(proof);assert(saved,'Actual private promotion creator consent proof required.');
 const p=exact(pins,['custodyResident','mint','preparationId','messageHash']);saved.check();
 assert(p.custodyResident===saved.owner&&requireDevnetGenerationCustodyResident(p.custodyResident)===saved.actual
  &&p.mint===saved.facts.mint&&p.preparationId===saved.facts.preparationId&&p.messageHash===saved.facts.messageHash,'Promotion creator proof owner/message differs.');return structuredClone(saved.facts);
}
export function createCustodyPromotionLaunchCreatorPolicy(options){
 const {custodyResident}=exact(options,['custodyResident']),actual=requireDevnetGenerationCustodyResident(custodyResident),{store,generation,rewardStore,policy}=actual;
 const {context}=requireDevnetGenerationAdmission(generation),selected=selection(context.env);
 // Actual bootstrap precedes this constructor. Selection precedes this module's
 // policy file, private repository, quote producer and native access.
 if(!selected.enabled)throw Object.assign(Error('Optional private promotion creator is disabled.'),{code:'CUSTODY_PROMOTION_CREATOR_DISABLED',status:503});
 requireLaunchSetupContext(context);
 assert(typeof factory.requireOwnedLaunchPromotionQuoteRepository==='function','Actual owned promotion quote repository wiring required.');
 const serviceRepository=factory.requireOwnedLaunchServiceQuoteRepository(store),promotionRepository=factory.requireOwnedLaunchPromotionQuoteRepository(store),
  captured=readCustodyLaunchServicePolicy(context),promotionPolicy=readCustodyPolicyFile(selected.policyFile,selected.policySha256),
  producer=createCustodyLaunchPromotionQuoteProducer({custodyResident}),g=policy.generation,d=generation.publicDescriptor(),active=new Set();let stopped=false;
 const binding={generationId:g.generationId,generationIdentityDigest:d.generationIdentityDigest,genesisHash:g.genesisHash,
  programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority};
 const promotionBinding={...binding,runtimeReleaseDigest:d.runtimeReleaseDigest};
 const check=()=>{
  assert(!stopped,'Promotion creator verifier stopped.');assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);
  assert.equal(requireDevnetGenerationAdmission(generation).context,context);assert.equal(requireLaunchSetupContext(context),context);
  assert.equal(factory.requireOwnedLaunchServiceQuoteRepository(store),serviceRepository);assert.equal(factory.requireOwnedLaunchPromotionQuoteRepository(store),promotionRepository);
  generation.assertStoreBindings({store,rewardStore});assert(same(selection(context.env),selected)&&selected.enabled,'Promotion creator selection changed.');
  assert(same(readCustodyLaunchServicePolicy(context),captured)&&same(readCustodyPolicyFile(selected.policyFile,selected.policySha256),promotionPolicy),'Captured private promotion/service policy changed.');
 };
 const after=async work=>{const result=await work;check();return result;};
 const current=async()=>{check();await after(custodyResident.assertCurrent());};
 async function serviceQuote(id,mint,payer){
  const result=await after(serviceRepository.read({quoteId:id,generationId:g.generationId,generationIdentityDigest:d.generationIdentityDigest})),{row,databaseNow}=requireLaunchServiceQuoteSnapshot(result.receipt,serviceRepository);
  assert(row?.kind==='standard-v3-launch-setup'&&row.id===id&&row.mint===mint&&row.payer===payer&&same(row.binding,binding)
   &&row.cluster==='devnet'&&row.genesisHash===g.genesisHash&&row.servicePolicySha256===captured.servicePolicySha256
   &&same(row.serviceFees,captured.serviceFees)&&row.policyHash===captured.policyHash&&row.recipient===captured.recipient
   &&row.amountLamports===captured.serviceFees.policy.launchLamports,'Actual private promotion base SOL quote differs.');
  assert(Date.parse(row.createdAt)<=databaseNow&&Date.parse(row.expiresAt)>databaseNow+60000
   &&Date.parse(row.expiresAt)-Date.parse(row.createdAt)===600000,'Private base SOL quote expired or near expiry.');return row;
 }
 async function promotionQuote(id,mint,payer,tier){
  const inspected=await after(producer.inspect({quoteId:id,mint,payer,tier}));
  const result=await after(promotionRepository.read({binding:promotionBinding,mint,payer,tier,quoteId:id})),saved=requireLaunchPromotionQuoteSnapshot(result.receipt,promotionRepository),row=saved.row;
  assert(row&&same(row,inspected)&&same(row.binding,promotionBinding)&&same(row.promotionPolicy,promotionPolicy)
   &&same(row.serviceFees,captured.serviceFees)&&row.baseLaunchServicePolicySha256===captured.servicePolicySha256,'Actual owned private promotion original differs.');
  assert(row.quote.id===id&&row.quote.mint===mint&&row.quote.payer===payer&&row.quote.tier===tier
   &&Date.parse(row.quote.expiresAt)>saved.databaseNow+30000,'Private promotion original expired or near expiry; fresh consent refused.');return saved;
 }
 function pins(assets,agency){return {...binding,baseLaunchServicePolicySha256:captured.servicePolicySha256,
  fundedMint:String(assets.mint),configuredPool:String(assets.pool),richAssetsRevision:assets.revision,promotionPolicySha256:selected.policySha256,
  serviceFees:captured.serviceFees,agency:{revision:agency.revision,promotionRecipient:agency.promotionRecipient,protocolUnits:agency.protocolUnits,
   rules:{marketCapUsd:agency.rules.marketCapUsd,communityWindowSeconds:agency.rules.communityWindowSeconds,promotionIntervalSeconds:agency.rules.promotionIntervalSeconds}}};}
 async function verify(value,unsigned){
  // Capture the whole caller data graph before the first await. Neither a
  // builder return nor mutable public quote JSON can become approval evidence.
  const input=snapshot(exact(value,['mint','preparationId','serviceQuoteId','promotionQuoteId','transactionBase64','registration','lastValidBlockHeight'])),r=input.registration;
  exact(r,unsigned?registrationFields.filter(name=>!['signature','policyStatement','policySignature'].includes(name)):registrationFields);
  exact(r.creatorLaunchBurn,['tier','amountTokens','fundedMint','quoteId']);
  key(input.mint);assert(typeof input.preparationId==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input.preparationId),'Exact protected promotion preparation UUID required.');
  assert(typeof input.serviceQuoteId==='string'&&/^launch_service_\d+_[a-f0-9]{16}$/.test(input.serviceQuoteId)
   &&typeof input.promotionQuoteId==='string'&&/^launch_tier_\d+_[a-f0-9]{16}$/.test(input.promotionQuoteId),'Exact private promotion and service quote IDs required.');
  assert(Number.isSafeInteger(input.lastValidBlockHeight)&&input.lastValidBlockHeight>0,'Exact promotion creator lifetime required.');
  const wire=decodeCustodyWire(input.transactionBase64),message=wire.transaction.message,terms=canonicalLaunchPolicy(r),creator=key(terms.creatorWallet),mint=key(input.mint),authority=key(g.deployment.authority);
  assert(r.chain==='solana'&&terms.cluster==='devnet'&&terms.mint===input.mint&&r.pumpFeeRoute.scope==='per-mint-v3'
   &&terms.feeRouterProgramId===g.deployment.programId&&terms.feeRouterInitialAuthority===String(authority),'Promotion creator native identities differ.');
  assert(terms.promotion&&terms.promotion.quoteId===input.promotionQuoteId&&['pro','premier'].includes(terms.promotion.tier)
   &&!terms.xUserId&&terms.solClaimPercent===0&&terms.developerLockSeconds===undefined,'Only dedicated paid promotion without developer buy/lock or X allocation is supported.');
  assert(new Set([String(creator),String(mint),String(authority),terms.promotion.fundedMint]).size===4&&message.version===0
   &&String(message.staticAccountKeys[0])===String(creator)&&same([...wire.requiredSigners].sort(),[String(creator),String(mint)].sort()),'Exact v0 creator/mint-only promotion signer inventory required.');
  let signature,statement;
  if(unsigned)assert(wire.signatures.length===0&&!Object.hasOwn(r.pumpFeeRoute,'transaction'),'Private promotion preparation must be wholly unsigned.');
  else{
   assert(wire.signatures.length===2&&wire.signatures.some(s=>s.publicKey===String(creator))&&wire.signatures.some(s=>s.publicKey===String(mint)),'Exact creator and mint wallet contributions required.');
   signature=wire.signatures.find(s=>s.publicKey===String(creator)).signature;statement=launchPolicyStatement(r);const policySignature=bs58.decode(r.policySignature);
   assert(terms.transaction===signature&&r.signature===signature&&r.pumpFeeRoute.transaction===signature&&r.policyStatement===statement
    &&policySignature.length===64&&nacl.sign.detached.verify(new TextEncoder().encode(statement),policySignature,creator.toBytes()),'Exact transaction-bound detached promotion creator consent required.');
  }
  await current();for(const name of ['FUNDED_V3_LAUNCH_ENABLED','FUNDED_V3_COLLECTION_ENABLED','FUNDED_V3_SETTLEMENT_ENABLED','FUNDED_V3_AGENCY_ENABLED'])assert.equal(context.env[name],'true','Current protected promotion prerequisites required.');
  assert(context.env.FUNDED_V3_X_CLAIMS_ENABLED!=='true','Promotion creator X prerequisites unsupported.');
  const prepared=await after(generation.inspectLaunchPreparation({mint:input.mint,preparationId:input.preparationId}));
  assert.equal(requireDevnetGenerationLaunchPreparationIdentity(prepared).generation,generation);
  assert(prepared.kind==='protected-v3-launch'&&prepared.creator===String(creator)&&prepared.creatorAuthorization.kind==='wallet-metadata-v1','Actual protected wallet-metadata promotion preparation required.');
  const metadata=await after(store.readMetadata(input.mint));assert(metadata&&await after(metadataStatementHash(metadata))===prepared.metadataStatementHash,'Retained creator-signed promotion metadata differs.');
  const normalized=normalizeLaunchInput({name:metadata.name,symbol:metadata.symbol,supply:1000000000,decimals:6});assert(normalized.name===metadata.name&&normalized.symbol===metadata.symbol,'Canonical signed promotion metadata required.');
  const origin=normalizeDevnetMetadataOrigin(context.env.DEVNET_METADATA_ORIGIN||'https://richpad.fun'),uri=devnetLaunchMetadataUri(input.mint,origin);
  assert(origin==='https://funded.vip'&&r.metadataUri===uri,'Pinned funded.vip private promotion metadata URI required.');
  const fee=await serviceQuote(input.serviceQuoteId,input.mint,String(creator)),promotion=await promotionQuote(input.promotionQuoteId,input.mint,String(creator),terms.promotion.tier),record=promotion.row,nq=record.nativeQuote;
  assert(same(terms.launchServiceFee,{quoteId:fee.id,policyHash:fee.policyHash,amountLamports:fee.amountLamports,recipient:fee.recipient}),'Creator-signed base SOL service fee differs.');
  assert(nq.tokenProgram===String(TOKEN_PROGRAM_ID)&&nq.lookupAddress===context.env.FUNDED_LAUNCH_RESERVE_LOOKUP_TABLE,'Exact legacy SPL RICH/pinned lookup facts required.');
  const native=await after(verifyDevnetGenerationNativeContext({policy,connection:context.connection,minContextSlot:Math.max(prepared.absence.slot,nq.slot)})),lookups=message.addressTableLookups;
  assert(lookups.length===1&&String(lookups[0].accountKey)===nq.lookupAddress,'Exactly one pinned promotion lookup table required.');
  const reserveTokens=terms.communityAllocation*10000000;assert(Number.isSafeInteger(reserveTokens)&&Number.isInteger(terms.communityAllocation),'Exact unchanged community reserve required.');
  const reserve=launchReserveInstructions({mint,programId:g.deployment.programId,payer:creator,authority,reserveTokens,decimals:6}),richMint=key(promotionPolicy.fundedMint),payerAta=getAssociatedTokenAddressSync(richMint,creator,false,TOKEN_PROGRAM_ID);
  const names=[...new Set([...prepared.absence.addresses,String(reserve.source),String(reserve.destination)])],lookupKey=lookups[0].accountKey,
   nativeKeys=[...names.map(key),GLOBAL_PDA,lookupKey,deriveAgencyConfigV3(g.deployment.programId).address,richMint,payerAta,
    richAssetsAddress(g.deployment.programId),richAssetsAddress(g.deployment.programId,promotionPolicy.richAssetsRevision)];
  const read=await after(context.connection.getMultipleAccountsInfoAndContext(nativeKeys,{commitment:'finalized',minContextSlot:native.slot}));
  assert(Number.isSafeInteger(read?.context?.slot)&&read.context.slot>=native.slot&&read.value?.length===nativeKeys.length,'Coherent finalized promotion creator bank required.');
  assert(read.value.slice(0,names.length).every(account=>account===null),'Promotion mint/router/reserve must remain absent.');
  const savedNative=read.value.slice(names.length).map(account=>{assert(account&&account.executable===false);return{owner:String(account.owner),executable:account.executable,data:Buffer.from(account.data)};});
  const [globalInfo,lookupInfo,agencyInfo,mintInfo,payerInfo,currentAssets,revisionAssets]=read.value.slice(names.length);
  assert(globalInfo.owner.equals(PUMP_PROGRAM_ID),'Actual native Pump Global required.');const global=PUMP_SDK.decodeGlobal(globalInfo);
  assert(String(global.tokenTotalSupply)==='1000000000000000'&&global.createV2Enabled===true,'Fixed native Pump supply/create policy required.');
  assert(lookupInfo.owner.equals(AddressLookupTableProgram.programId),'Actual promotion lookup table owner required.');
  const table=new AddressLookupTableAccount({key:lookupKey,state:AddressLookupTableAccount.deserialize(lookupInfo.data)});
  assert(table.isActive()&&table.state.lastExtendedSlot<read.context.slot,'Active mature promotion lookup table required.');
  const agency=decodeAgencyConfigV3(agencyInfo,g.deployment.programId),assets=decodeRichAssets(currentAssets,{programId:g.deployment.programId}),revision=decodeRichAssets(revisionAssets,{programId:g.deployment.programId,revision:promotionPolicy.richAssetsRevision});
  assert(same(assets,revision)&&String(assets.tokenProgram)===String(TOKEN_PROGRAM_ID),'Current/historical legacy RICH asset revision differs.');
  const projected=Object.fromEntries(['mint','creatorWallet','cluster','feeRouterProgramId','feeRouterInitialAuthority','protocolSplit','marketingAgency','promotion'].map(name=>[name,terms[name]]));
  validateCustodyLaunchPromotionTerms({terms:projected,policy:promotionPolicy,pins:pins(assets,agency),quote:record.quote,now:promotion.databaseNow});
  const rich=unpackMint(richMint,mintInfo,TOKEN_PROGRAM_ID),payerToken=unpackAccount(payerAta,payerInfo,TOKEN_PROGRAM_ID),burnAmount=BigInt(record.quote.amountTokens)*10n**BigInt(rich.decimals);
  assert(rich.isInitialized&&rich.decimals===nq.tokenDecimals&&burnAmount>0n&&burnAmount<=0xffffffffffffffffn&&String(burnAmount)===nq.burnBaseUnits&&rich.supply>=burnAmount
   &&payerToken.isInitialized&&!payerToken.isFrozen&&!payerToken.isNative&&payerToken.mint.equals(richMint)&&payerToken.owner.equals(creator)
   &&payerToken.delegate===null&&payerToken.closeAuthority===null&&payerToken.amount>=burnAmount,'Native RICH owner/program/decimals/supply/spendable burn balance differs.');
  const burn=createBurnCheckedInstruction(payerAta,richMint,creator,burnAmount,rich.decimals,[],TOKEN_PROGRAM_ID),router=buildAgencyMintV3InitializeInstruction({programId:g.deployment.programId,mint,creator,authority,shares:terms,selectedAgents:promotionPolicy.promotionAgency.selectedAgents,configRevision:promotionPolicy.promotionAgency.revision});
  assert.equal(terms.feeRouter,String(router.router.address),'Promotion router beneficiary differs.');
  const solAmount=getBuySolAmountFromTokenAmount({global,feeConfig:null,mintSupply:null,bondingCurve:null,amount:new BN(String(reserve.amount))});assert(solAmount.gtn(0),'Native unchanged community reserve quote required.');
  const pump=await after(PUMP_SDK.createV2AndBuyInstructions({global,mint,name:metadata.name,symbol:metadata.symbol,uri,creator:router.router.address,user:creator,
   amount:new BN(String(reserve.amount)),solAmount,mayhemMode:false,cashback:false,holderReward:false}));assert.equal(pump.length,3,'Fixed Pump SDK instruction inventory required.');
  const fees=launchServiceFeeInstructions({payer:creator,mint,quote:fee}),instructions=TransactionMessage.decompile(message,{addressLookupTableAccounts:[table]}).instructions;
  assert.equal(instructions.length,2+pump.length+reserve.instructions.length+fees.length,'Exact one-burn promotion instruction inventory required.');
  const buy=instructions[4],buyAccounts=pumpIdl.instructions.find(instruction=>instruction.name==='buy').accounts;
  assert(buy?.programId.equals(PUMP_PROGRAM_ID)&&buy.keys.length===buyAccounts.length+2,'Canonical native Pump buy account inventory required.');
  for(const [index,allowed]of [[buyAccounts.findIndex(account=>account.name==='fee_recipient'),[global.feeRecipient,...global.feeRecipients]],[buyAccounts.length+1,global.buybackFeeRecipients]]){
   const recipient=buy.keys[index]?.pubkey;assert(index>=0&&recipient&&!recipient.equals(PublicKey.default)&&allowed.some(key=>key.equals(recipient)),'Native Pump fee recipient membership differs.');pump[2].keys[index].pubkey=recipient;
  }
  const compiled=new TransactionMessage({payerKey:creator,recentBlockhash:message.recentBlockhash,instructions:[burn,router.instruction,...pump,...reserve.instructions,...fees]}).compileToV0Message([table]);
  assert(Buffer.from(compiled.serialize()).equals(wire.message),'Exact independently reconstructed promotion message differs.');
  await current();const latest=await after(generation.inspectLaunchPreparation({mint:input.mint,preparationId:input.preparationId}));assert(same(latest,prepared),'Promotion creator preparation changed during review.');
  assert(same(await serviceQuote(input.serviceQuoteId,input.mint,String(creator)),fee),'Base SOL quote changed during promotion review.');
  const lastQuote=await promotionQuote(input.promotionQuoteId,input.mint,String(creator),terms.promotion.tier);assert(same(lastQuote.row,record),'Private promotion original changed during review.');
  const latestNative=await after(verifyDevnetGenerationNativeContext({policy,connection:context.connection,minContextSlot:read.context.slot})),finalBank=await after(context.connection.getMultipleAccountsInfoAndContext(nativeKeys,{commitment:'finalized',minContextSlot:latestNative.slot}));
  assert(Number.isSafeInteger(finalBank?.context?.slot)&&finalBank.context.slot>=latestNative.slot&&finalBank.value?.length===read.value.length&&finalBank.value.slice(0,names.length).every(account=>account===null),'Promotion native absence changed during review.');
  for(let i=names.length;i<read.value.length;i++){const prior=savedNative[i-names.length],account=finalBank.value[i];assert(account&&String(account.owner)===prior.owner&&account.executable===prior.executable&&Buffer.from(account.data).equals(prior.data),'Promotion native RICH custody/assets/agency/Global/lookup changed during review.');}
  const valid=await after(context.connection.isBlockhashValid(message.recentBlockhash,{commitment:'finalized',minContextSlot:finalBank.context.slot})),height=await after(context.connection.getBlockHeight({commitment:'finalized',minContextSlot:finalBank.context.slot}));
  assert(valid?.value===true&&Number.isSafeInteger(valid.context?.slot)&&valid.context.slot>=finalBank.context.slot&&Number.isSafeInteger(height)&&height<input.lastValidBlockHeight,'Promotion creator native blockhash lifetime differs.');
  // Native awaits cannot extend either private quote. Read actual receipts and
  // SQL clocks once more, then perform no further asynchronous work.
  assert(same(await serviceQuote(input.serviceQuoteId,input.mint,String(creator)),fee),'Base SOL quote changed or expired after native review.');
  const finalReceipt=await after(promotionRepository.read({binding:promotionBinding,mint:input.mint,payer:String(creator),tier:terms.promotion.tier,quoteId:record.id})),finalQuote=requireLaunchPromotionQuoteSnapshot(finalReceipt.receipt,promotionRepository);
  assert(same(finalQuote.row,record)&&Date.parse(record.quote.expiresAt)>finalQuote.databaseNow+30000,'Private promotion original changed or expired after native review.');
  assert(Date.parse(fee.expiresAt)>finalQuote.databaseNow+60000,'Private SOL quote expired during the final promotion SQL observation.');
  validateCustodyLaunchPromotionTerms({terms:projected,policy:promotionPolicy,pins:pins(assets,agency),quote:record.quote,now:finalQuote.databaseNow});check();
  const resolved=message.resolveAddressTableLookups([table]),resolvedFacts={writable:resolved.writable.map(String),readonly:resolved.readonly.map(String)};
  if(unsigned)return{request:input,metadataStatementHash:prepared.metadataStatementHash,resolved:resolvedFacts,platformEconomicsApproved:false,financialAdmission:false,signingAllowed:false,transportAllowed:false};
  const proof=Object.freeze({}),facts={version:1,kind:'paid-promotion-protected-launch-creator-consent',mint:input.mint,creator:String(creator),preparationId:input.preparationId,messageHash:wire.messageHash,wireHash:wire.wireHash,
   signature,metadataStatementHash:prepared.metadataStatementHash,launchPolicyHash:custodyHash(terms),policyStatement:statement,canonicalPolicy:terms,serviceQuoteId:fee.id,promotionQuoteId:record.id,
   reviewExpiresAt:Math.min(Date.parse(fee.expiresAt)-60000,Date.parse(record.quote.expiresAt)-30000),
   reserveTokens:String(reserveTokens),reserveBaseUnits:String(reserve.amount),reserveVault:String(reserve.vault),reserveDestination:String(reserve.destination),nativeSlot:finalBank.context.slot,
   promotionBurnBaseUnits:String(burnAmount),tokenProgram:String(TOKEN_PROGRAM_ID),tokenDecimals:rich.decimals,fundedMint:String(richMint),payerTokenAccount:String(payerAta),
   platformEconomicsApproved:false,financialAdmission:false,signingAllowed:false,transportAllowed:false};
  proofs.set(proof,{owner:custodyResident,actual,check,facts:structuredClone(facts)});return proof;
 }
 const run=(value,unsigned)=>{const operation=trackProcessOperation('launch-promotion-creator-policy',async()=>{check();return verify(value,unsigned);});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 return Object.freeze({verify:value=>run(value,false),reviewUnsigned:value=>run(value,true),stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);await producer.drain();}});
}
