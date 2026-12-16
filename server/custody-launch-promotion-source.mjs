// Distinct paid-source eligibility for actual primary/PRICE owners. This proves
// prerequisites for fixed downstream producers, never a source/sign/send permit.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,unpackMint} from '@solana/spl-token';
import {requireDevnetGenerationRegistryContext} from './devnet-generation-registry.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity,verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
import {requireDevnetGenerationCustodyBootstrap,assertDevnetGenerationCustodyBootstrapCurrent} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationPriceBootstrap,assertDevnetGenerationPriceBootstrapCurrent} from './devnet-generation-price.mjs';
import * as factory from './postgres-store.mjs';
import {requireLaunchSetupCommit} from './postgres/launch-setup.mjs';
import {requireCustodyPreparationCommit} from './postgres/custody-preparations.mjs';
import {requirePromotionLaunchArchive} from './custody-launch-wallet.mjs';
import {promotionLaunchConsentScope,promotionLaunchSendMarker} from './custody-launch-promotion-consent.mjs';
import {formatPromotionPolicyConsent,verifyPromotionPolicyConsent} from './custody-launch-promotion-consent-public.mjs';
import {verifyPromotionBurnReceipt} from './custody-launch-promotion-setup.mjs';
import {promotionLaunchPolicyReferences,validateCustodyLaunchPromotionTerms} from './custody-launch-promotion-policy.mjs';
import {launchServiceExact as exact,readCustodyPolicyFile,readCustodyLaunchServicePolicy} from './custody-launch-service-quote.mjs';
import {devnetGenerationDigest as hash,devnetGenerationDigests} from './devnet-generation-policy.mjs';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {deriveMintRouterV3,verifyMintRouterV3Account} from '../mint-router-v3.js';
import {deriveAgencyPolicyV3,deriveAgencyConfigV3,decodeAgencyConfigV3,decodeAgencyPolicyV3} from '../agency-mint-router-v3.js';
import {richAssetsAddress,decodeRichAssets} from '../rich-assets.js';
import {validateServiceFees} from '../service-fees.js';
import {trackProcessOperation} from './process-lifecycle.mjs';

const eligibilities=new WeakMap(),hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function owner(context,generation){
 // The WeakSet check precedes every context property read, including bootstrap
 // labels. Public or copied context data cannot reach optional dependencies.
 requireDevnetGenerationRegistryContext(context);const actual=requireDevnetGenerationAdmission(generation);
 assert(actual.context===context&&actual.store===context.store&&actual.policy===context.policy&&actual.rewardStore===context.rewardStore,'Actual promotion source generation/context owner differs.');
 assert(!context.residentBootstrap&&Boolean(context.custodyBootstrap)!==Boolean(context.priceBootstrap),'Actual distinct primary or PRICE source owner required; app/resident/mixed unsupported.');
 const price=Boolean(context.priceBootstrap),bootstrap=price?requireDevnetGenerationPriceBootstrap(context.priceBootstrap):requireDevnetGenerationCustodyBootstrap(context.custodyBootstrap);
 assert((!price||bootstrap.component==='custody')&&bootstrap.policy===context.policy&&bootstrap.env===context.env&&bootstrap.connection===context.connection&&bootstrap.rewardStore===context.rewardStore,'Actual source bootstrap component/references differ.');
 if(price)assertDevnetGenerationPriceBootstrapCurrent(context.priceBootstrap,context);else assertDevnetGenerationCustodyBootstrapCurrent(context.custodyBootstrap,context);
 const identity=factory.requirePostgresStoreIdentity(context.store),isolation=factory.requirePostgresStoreIsolation(context.store);
 assert(isolation.component==='custody'&&isolation.policy===context.policy,'Actual source SQL isolation differs.');
 // PRICE's genuine custody bootstrap is minted only by its closed factory;
 // registry verification binds its SQL role/URL/component to this exact owner.
 // PRICE never asks for primary-only repositories, even as a purpose probe.
 generation.assertStoreBindings({store:context.store,rewardStore:context.rewardStore});return{actual,identity,price};
}
function selection(env){
 const flag=Object.getOwnPropertyDescriptor(env,'FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED');
 assert(!flag||flag.enumerable&&Object.hasOwn(flag,'value'),'Own promotion source selection data required.');
 assert(!flag||['true','false'].includes(flag.value),'Literal promotion source selection required.');
 assert(flag?.value==='true','Optional promotion source eligibility disabled.');
 const d=Object.getOwnPropertyDescriptors(env),projected={};
 for(const name of ['SOLANA_CLUSTER','VITE_SOLANA_CLUSTER','FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED','FUNDED_LAUNCH_PROMOTION_POLICY_FILE','FUNDED_LAUNCH_PROMOTION_POLICY_SHA256'])if(d[name]){
  assert(d[name].enumerable&&Object.hasOwn(d[name],'value'),'Promotion source policy reference accessors refused.');projected[name]=d[name].value;
 }
 return promotionLaunchPolicyReferences(projected);
}
function basePolicy(context,price,captured){
 if(!price)return readCustodyLaunchServicePolicy(context);
 // The ordinary helper deliberately requires a primary mutable context. PRICE
 // reads only the fixed public root-readonly base policy, never quote SQL.
 const d=Object.getOwnPropertyDescriptors(context.env),file=d.FUNDED_LAUNCH_SERVICE_POLICY_FILE,sha=d.FUNDED_LAUNCH_SERVICE_POLICY_SHA256;
 assert(file?.enumerable&&Object.hasOwn(file,'value')&&sha?.enumerable&&Object.hasOwn(sha,'value')&&hex(sha.value)&&sha.value===captured.baseLaunchServicePolicySha256,'PRICE captured base policy byte pin incompatible.');
 const raw=readCustodyPolicyFile(file.value,sha.value),value=exact(raw,['version','kind','generationId','generationIdentityDigest','programId','programDataSha256','authority','recipient','serviceFees',...(Object.hasOwn(raw,'standardAgency')?['standardAgency']:[])]),g=context.policy.generation,digests=devnetGenerationDigests(context.policy);
 assert(value.version===1&&value.kind==='standard-v3-launch-setup'&&value.generationId===g.generationId&&value.generationIdentityDigest===digests.generationIdentityDigest&&['programId','programDataSha256','authority'].every(k=>value[k]===g.deployment[k]),'PRICE base policy captured generation/deployment differs.');
 assert(typeof value.recipient==='string'&&String(new PublicKey(value.recipient))===value.recipient&&value.recipient!==String(PublicKey.default),'PRICE captured base recipient invalid.');
 const fees=exact(value.serviceFees,['policy','revision']);assert(Number.isSafeInteger(fees.revision)&&fees.revision>=0,'PRICE captured service fee revision invalid.');
 return{servicePolicySha256:sha.value,serviceFees:{policy:validateServiceFees(fees.policy),revision:fees.revision},recipient:value.recipient};
}
export function requirePromotionSourceEligibility(value,pins){
 const saved=eligibilities.get(value);assert(saved,'Actual private promotion source eligibility required.');const p=exact(pins,['context','generation','mint','sourceHash']);saved.check();
 assert(p.context===saved.context&&p.generation===saved.generation&&p.mint===saved.facts.descriptor.mint&&p.sourceHash===saved.facts.descriptor.sourceHash,'Promotion source eligibility owner/scope differs.');return structuredClone(saved.facts);
}
export function verifyPromotionSourceEligibility(options){return trackProcessOperation('promotion-source-eligibility',async()=>{
 const input=exact(options,['context','generation','mint','sourceHash']),{context,generation,mint,sourceHash}=input,owned=owner(context,generation),selected=selection(context.env),{store,policy,connection}=context,g=policy.generation,d=devnetGenerationDigests(policy);
 // Optional repository access starts only after literal enabled selection.
 owned.setupRepository=owned.price?null:factory.requireOwnedLaunchSetupRepository(store);owned.preparationRepository=owned.price?null:factory.requireOwnedCustodyPreparationRepository(store);
 assert(typeof mint==='string'&&String(new PublicKey(mint))===mint&&mint!==String(PublicKey.default)&&hex(sourceHash),'Exact paid source scope required.');
 const captured=readCustodyPolicyFile(selected.policyFile,selected.policySha256),base=basePolicy(context,owned.price,captured);
 const check=()=>{const current=owner(context,generation);assert(current.identity===owned.identity&&current.price===owned.price,'Promotion source owner changed.');assert(same(selection(context.env),selected),'Promotion source selection changed.');
  if(!owned.price)assert(factory.requireOwnedLaunchSetupRepository(store)===owned.setupRepository&&factory.requireOwnedCustodyPreparationRepository(store)===owned.preparationRepository,'Promotion source repositories changed.');
  assert(same(readCustodyPolicyFile(selected.policyFile,selected.policySha256),captured)&&same(basePolicy(context,owned.price,captured),base),'Promotion source policy compatibility changed; original obligations retained.');};
 const after=async work=>{const result=await work;check();return result;};await after(generation.assertReleaseCurrent());
 const identity=await after(generation.inspectSource({source:{kind:'protected-v3-launch',mint}})),scope=requireDevnetGenerationSourceIdentity(identity);
 assert(scope.generation===generation&&scope.sourceHash===sourceHash&&scope.source.kind==='protected-v3-launch'&&scope.source.mint===mint&&scope.generationIdentityDigest===d.generationIdentityDigest,'Actual sealed paid source identity differs.');
 const state=await after(store.read()),record=state.launches?.[mint],sealed=state.devnetGenerationSources?.['protected-v3-launch:'+mint];
 assert(record?.mint===mint&&record.cluster==='devnet'&&record.onchainVerified===true&&same(sealed,identity)&&sealed.sourceHash===sourceHash&&sealed.createdUnderRuntimeReleaseDigest===d.runtimeReleaseDigest,'Completed immutable current-release promotion publication required.');
 const {sourceHash:sealedHash,...material}=sealed;assert(hash(material)===sealedHash,'Sealed promotion source digest differs.');
 const terms=canonicalLaunchPolicy(record),receipt=record.creatorLaunchBurn?.receipt;
 assert(same(sealed.key,{kind:'protected-v3-launch',mint})&&same(sealed.binding,{version:1,generationId:g.generationId,generationIdentityDigest:d.generationIdentityDigest})&&sealed.creator===record.creatorWallet&&sealed.launchPolicyHash===hash(terms)
  &&record.slot===sealed.native.slot&&record.blockTime===sealed.native.blockTime&&record.tokenProgram===sealed.native.tokenProgram,'Completed paid source canonical/native publication differs.');
 assert(terms.promotion&&terms.solClaimPercent===0&&!terms.xUserId&&terms.developerLockSeconds===undefined&&receipt?.policyConsent&&hex(sealed.promotionReceiptHash)&&hash(receipt)===sealed.promotionReceiptHash,'Complete sealed promotion burn and policy consent required.');
 assert(receipt.binding.runtimeReleaseDigest===d.runtimeReleaseDigest&&same(receipt.promotionPolicy,captured)&&receipt.quote.promotionPolicySha256===selected.policySha256&&same(receipt.serviceFees,base.serviceFees)&&receipt.baseLaunchServicePolicySha256===base.servicePolicySha256,'Captured promotion economics/release incompatible; original obligations retained.');
 if(base.recipient!==undefined)assert(terms.launchServiceFee?.recipient===base.recipient,'Captured promotion base recipient incompatible; original obligations retained.');
 const binding={generationId:g.generationId,generationIdentityDigest:d.generationIdentityDigest,genesisHash:g.genesisHash,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority};
 assert(same(receipt.binding,{...binding,runtimeReleaseDigest:d.runtimeReleaseDigest})&&terms.feeRouterProgramId===binding.programId&&terms.feeRouterInitialAuthority===binding.authority&&scope.nativeSignature===record.signature&&scope.nativeSlot===sealed.native.slot&&sealed.native.slot>g.baseline.slot,'Promotion source native generation/deployment/baseline differs.');
 const [tx,statuses]=await after(Promise.all([connection.getTransaction(record.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),connection.getSignatureStatuses([record.signature],{searchTransactionHistory:true})])),status=statuses?.value?.[0];
 assert(status?.confirmationStatus==='finalized'&&status.err===null&&status.slot===sealed.native.slot&&tx?.slot===sealed.native.slot&&tx.blockTime===sealed.native.blockTime&&tx.transaction.signatures[0]===record.signature&&Number.isSafeInteger(statuses.context?.slot)&&statuses.context.slot>=tx.slot,'Exact finalized published promotion original required.');
 const policyConsent=receipt.policyConsent,nativeBurn=verifyPromotionBurnReceipt({transaction:tx,terms});
 exact(receipt,[...Object.keys(nativeBurn),'binding','quote','nativeQuote','promotionPolicy','serviceFees','baseLaunchServicePolicySha256','policyConsent']);
 assert(same(Object.fromEntries(Object.keys(nativeBurn).map(k=>[k,receipt[k]])),nativeBurn),'Complete sealed receipt differs from actual native burn.');
 const quote=receipt.quote,nativeQuote=exact(receipt.nativeQuote,['slot','tokenProgram','tokenDecimals','burnBaseUnits','lookupAddress']),agencyPin=captured.promotionAgency;
 assert(Number.isSafeInteger(nativeQuote.slot)&&nativeQuote.slot>0&&nativeQuote.slot<=tx.slot&&nativeQuote.tokenProgram===nativeBurn.tokenProgram&&nativeQuote.tokenDecimals===nativeBurn.decimals&&nativeQuote.burnBaseUnits===nativeBurn.amountBaseUnits
  &&tx.transaction.message.addressTableLookups.length===1&&String(tx.transaction.message.addressTableLookups[0].accountKey)===nativeQuote.lookupAddress,'Captured paid source native quote differs.');
 validateCustodyLaunchPromotionTerms({terms:Object.fromEntries(['mint','creatorWallet','cluster','feeRouterProgramId','feeRouterInitialAuthority','protocolSplit','marketingAgency','promotion'].map(k=>[k,terms[k]])),policy:captured,
  pins:{...binding,baseLaunchServicePolicySha256:base.servicePolicySha256,fundedMint:quote.fundedMint,configuredPool:quote.configuredPool,richAssetsRevision:quote.richAssetsRevision,promotionPolicySha256:selected.policySha256,serviceFees:base.serviceFees,
   agency:{revision:agencyPin.revision,promotionRecipient:agencyPin.promotionRecipient,protocolUnits:agencyPin.protocolUnits,rules:agencyPin.rules}},quote,now:Date.parse(quote.createdAt)});
 assert(tx.blockTime*1000>=Date.parse(quote.createdAt)-30000&&tx.blockTime*1000<=Date.parse(quote.expiresAt)+30000,'Original native paid source quote window differs.');
 const publicConsent=verifyPromotionPolicyConsent({policyConsent,record,transaction:tx,binding});
 if(!owned.price){
 const setup=requireLaunchSetupCommit((await after(owned.setupRepository.read({mint,generationId:g.generationId,generationIdentityDigest:d.generationIdentityDigest}))).receipt,owned.setupRepository);
 assert(setup?.preparationId===sealed.preparationId&&setup.launchPolicyHash===sealed.launchPolicyHash&&same(setup.canonicalPolicy,terms)&&same(setup.binding,binding)&&same(setup.native,sealed.native)&&setup.createdUnderRuntimeReleaseDigest===d.runtimeReleaseDigest,'Actual original paid setup lineage differs.');
 const archive=await after(requirePromotionLaunchArchive({store,binding,setup,transaction:tx})),repository=owned.preparationRepository;
 const read=async scope=>{const snapshot=requireCustodyPreparationCommit((await after(repository.read(scope))).receipt,repository);assert(!snapshot.aliases.length&&!snapshot.partials.length,'Exact paid source original record required.');return snapshot.row;};
 const consent=await read(promotionLaunchConsentScope(archive.row.preparationId)),marker=promotionLaunchSendMarker(archive.row,archive.partial),send=await read({preparationId:marker.preparationId});
 assert(consent&&send?.consentId===consent.preparationId,'Actual pre-send consent lineage required.');
 assert(same(formatPromotionPolicyConsent({consent,record,transaction:tx,binding}),policyConsent),'Sealed public consent differs from actual original private consent.');
 }
 const native=await after(verifyDevnetGenerationNativeContext({policy,connection,minContextSlot:tx.slot})),router=deriveMintRouterV3(binding.programId,mint).address,agencyAddress=deriveAgencyPolicyV3(binding.programId,mint).address,pin=captured.promotionAgency;
 const addresses=[new PublicKey(mint),router,agencyAddress,deriveAgencyConfigV3(binding.programId).address,richAssetsAddress(binding.programId),richAssetsAddress(binding.programId,captured.richAssetsRevision),new PublicKey(captured.fundedMint)];
 const bank=await after(connection.getMultipleAccountsInfoAndContext(addresses,{commitment:'finalized',minContextSlot:Math.max(tx.slot,native.slot)}));
 assert(Number.isSafeInteger(bank?.context?.slot)&&bank.context.slot>=Math.max(tx.slot,native.slot)&&bank.value?.length===addresses.length,'Current coherent finalized paid source native bank required.');
 const [mintAccount,,agencyAccount,configAccount,currentAssets,revisionAssets,richAccount]=bank.value;
 assert([String(TOKEN_PROGRAM_ID),String(TOKEN_2022_PROGRAM_ID)].includes(sealed.native.tokenProgram)&&String(mintAccount?.owner)===sealed.native.tokenProgram&&mintAccount.executable===false,'Published source mint token program differs.');
 const mintState=unpackMint(new PublicKey(mint),mintAccount,new PublicKey(sealed.native.tokenProgram)),richState=unpackMint(new PublicKey(captured.fundedMint),richAccount,TOKEN_PROGRAM_ID);
 assert(mintState.isInitialized&&mintState.decimals===6&&richAccount.executable===false&&richState.isInitialized&&richState.decimals===receipt.nativeQuote.tokenDecimals,'Current paid source mint/RICH token metadata differs.');
 const assets=decodeRichAssets(currentAssets,{programId:binding.programId}),revision=decodeRichAssets(revisionAssets,{programId:binding.programId,revision:captured.richAssetsRevision});
 assert(same(assets,revision)&&String(assets.mint)===captured.fundedMint&&String(assets.pool)===captured.configuredPool&&assets.revision===captured.richAssetsRevision&&String(assets.tokenProgram)===String(TOKEN_PROGRAM_ID),'Captured RICH revision incompatible; original obligations retained.');
 assert(agencyAccount?.data?.length===663&&agencyAccount.executable===false,'Current immutable paid agency layout required.');
 const agency=decodeAgencyPolicyV3(agencyAccount,{programId:binding.programId,mint,creator:record.creatorWallet,initialAuthority:binding.authority,shares:terms,protocolUnits:pin.protocolUnits,selectedAgents:pin.selectedAgents}),config=decodeAgencyConfigV3(configAccount,binding.programId);
 assert(agency.selectedMask===7&&agency.allocationModel==='carry','Distinct immutable paid agency seven policy required.');
 for(const value of [agency,config])assert(String(value.revision??value.configRevision)===pin.revision&&same(value.protocolUnits,pin.protocolUnits)&&value.promotionRecipient===pin.promotionRecipient&&same(value.rules,{...pin.rules,source:'on-chain-snapshot'}),'Captured paid agency configuration incompatible; original obligations retained.');
 const accounts=new Map(addresses.map((address,n)=>[String(address),bank.value[n]])),reader={getAccountInfo:async address=>{assert(accounts.has(String(address)));return accounts.get(String(address));}};
 assert((await after(verifyMintRouterV3Account({connection:reader,programId:binding.programId,mint,initialAuthority:binding.authority}))).verified,'Actual paid source router differs.');
 await after(generation.assertReleaseCurrent());const latest=await after(store.read());assert(same(latest.launches?.[mint],record)&&same(latest.devnetGenerationSources?.['protected-v3-launch:'+mint],sealed),'Completed paid source changed during native proof.');
 const facts={descriptor:{version:1,...binding,mint,sourceHash,promotion:{promotionReceiptHash:sealed.promotionReceiptHash,agencyRevision:pin.revision,consentId:publicConsent.consentId,reviewHash:publicConsent.reviewHash,launchPolicyHash:sealed.launchPolicyHash,walletPreparationId:publicConsent.walletPreparationId},financialAdmission:false},
  terms:{creator:record.creatorWallet,split:terms.protocolSplit,policy:terms,promotionAgency:structuredClone(pin)},native:sealed.native,slot:bank.context.slot,financialAdmission:false};
 const cap=Object.freeze({});eligibilities.set(cap,{context,generation,check,facts:structuredClone(facts)});return cap;
 });}
