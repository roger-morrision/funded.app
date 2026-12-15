// Promotion setup is a distinct private fact. The public native receipt reader
// below returns data only; only the owned repositories/context mint eligibility.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,getAssociatedTokenAddressSync} from '@solana/spl-token';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {devnetGenerationDigest,devnetGenerationDigests} from './devnet-generation-policy.mjs';
import {validateCustodyLaunchPromotionTerms,promotionLaunchPolicyReferences} from './custody-launch-promotion-policy.mjs';
import {launchServiceExact as exact} from './custody-launch-service-quote.mjs';
import {verifyPromotionPolicyConsent} from './custody-launch-promotion-consent-public.mjs';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';

const eligibilities=new WeakMap(),u64=value=>{assert(typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value)&&BigInt(value)<=0xffffffffffffffffn,'Exact promotion native u64 units required.');return BigInt(value);};
function data(value,depth=0,budget={nodes:0}){
 assert(++budget.nodes<=4096&&depth<=12,'Bounded promotion receipt data required.');
 if(value===null||typeof value==='boolean'||typeof value==='string'&&value.length<=16384||typeof value==='number'&&Number.isFinite(value))return value;
 const array=Array.isArray(value);assert(value&&typeof value==='object'&&Object.getPrototypeOf(value)===(array?Array.prototype:Object.prototype),'Plain promotion receipt data required.');
 const d=Object.getOwnPropertyDescriptors(value),names=Reflect.ownKeys(d);assert(names.length<=200,'Bounded promotion receipt fields required.');
 if(array){assert(names.length===value.length+1);return Array.from({length:value.length},(_,n)=>{assert(d[n]?.enumerable&&'value'in d[n],'Promotion receipt accessors refused.');return data(d[n].value,depth+1,budget);});}
 return Object.fromEntries(names.map(k=>{assert(typeof k==='string'&&d[k].enumerable&&'value'in d[k],'Promotion receipt accessors/symbols refused.');return[k,data(d[k].value,depth+1,budget)];}));
}
const extra=['binding','quote','nativeQuote','promotionPolicy','serviceFees','baseLaunchServicePolicySha256'];
function promotionTerms(terms){return Object.fromEntries(['mint','creatorWallet','cluster','feeRouterProgramId','feeRouterInitialAuthority','protocolSplit','marketingAgency','promotion'].map(k=>[k,terms[k]]));}
function capturedPins(receipt){const p=receipt.promotionPolicy,a=p.promotionAgency;return {generationId:receipt.binding.generationId,generationIdentityDigest:receipt.binding.generationIdentityDigest,
 genesisHash:receipt.binding.genesisHash,programId:receipt.binding.programId,programDataSha256:receipt.binding.programDataSha256,authority:receipt.binding.authority,
 baseLaunchServicePolicySha256:receipt.baseLaunchServicePolicySha256,fundedMint:receipt.quote.fundedMint,configuredPool:receipt.quote.configuredPool,
 richAssetsRevision:receipt.quote.richAssetsRevision,promotionPolicySha256:receipt.quote.promotionPolicySha256,serviceFees:receipt.serviceFees,
 agency:{revision:a.revision,promotionRecipient:a.promotionRecipient,protocolUnits:a.protocolUnits,rules:a.rules}};}

// This deliberately does not fetch current mint supply: transaction metadata
// contains token-account deltas, not a historical mint-account supply snapshot.
// Successful immutable legacy SPL BurnChecked has defined supply semantics.
export function verifyPromotionBurnReceipt(options={}){
 const hasReceipt=Object.hasOwn(options,'receipt'),{transaction:tx,terms:input,receipt,record}=exact(options,['transaction','terms',...(hasReceipt?['receipt','record']:[])]);
 const terms=promotionTerms(data(input)),p=terms.promotion;
 assert(terms.cluster==='devnet'&&p&&['pro','premier'].includes(p.tier)&&!p.burnSignature&&Number.isSafeInteger(p.amountTokens)&&p.amountTokens>0,'Atomic paid promotion terms required.');
 const message=tx?.transaction?.message,meta=tx?.meta,signatures=tx?.transaction?.signatures;
 assert(message?.version===0&&typeof message.serialize==='function'&&meta?.err===null&&Number.isSafeInteger(tx.slot)&&tx.slot>0&&Number.isSafeInteger(tx.blockTime)&&tx.blockTime>0,'Successful exact v0 promotion transaction required.');
 assert(Array.isArray(message.staticAccountKeys)&&Array.isArray(message.addressTableLookups)&&Array.isArray(message.compiledInstructions),'Decoded native promotion v0 arrays required.');
 let writableCount=0,readonlyCount=0;const tables=new Set();
 for(const lookup of message.addressTableLookups){
  const writable=Array.from(lookup.writableIndexes),readonly=Array.from(lookup.readonlyIndexes),indexes=[...writable,...readonly],table=String(new PublicKey(lookup.accountKey));
  assert(!tables.has(table)&&indexes.length>0&&indexes.length===new Set(indexes).size&&indexes.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=255),'Canonical native promotion lookup indices required.');
  tables.add(table);writableCount+=writable.length;readonlyCount+=readonly.length;
 }
 assert((writableCount+readonlyCount===0||meta.loadedAddresses)&&Array.isArray(meta.loadedAddresses?.writable||[])&&Array.isArray(meta.loadedAddresses?.readonly||[])
  &&(meta.loadedAddresses?.writable||[]).length===writableCount&&(meta.loadedAddresses?.readonly||[]).length===readonlyCount,'Exact native promotion lookup resolution counts required.');
 const keys=[...message.staticAccountKeys,...(meta.loadedAddresses?.writable||[]),...(meta.loadedAddresses?.readonly||[])].map(k=>String(new PublicKey(k.pubkey||k)));
 assert(keys.length<=256&&keys.length===new Set(keys).size&&message.header.numRequiredSignatures===2&&keys[0]===terms.creatorWallet&&keys[1]===terms.mint&&signatures?.length===2,'Exact promotion creator and mint signers required.');
 const validIndex=n=>Number.isSafeInteger(n)&&n>=0&&n<keys.length;
 for(const ix of message.compiledInstructions)assert(validIndex(ix.programIdIndex)&&Array.from(ix.accountKeyIndexes||ix.accounts||[]).every(validIndex),'Bounded native promotion compiled instruction indices required.');
 const bytes=Buffer.from(message.serialize());for(let n=0;n<2;n++){const sig=bs58.decode(signatures[n]);assert(sig.length===64&&nacl.sign.detached.verify(bytes,sig,new PublicKey(keys[n]).toBytes()),'Promotion original signature differs.');}
 const tokenAccount=String(getAssociatedTokenAddressSync(new PublicKey(p.fundedMint),new PublicKey(terms.creatorWallet))),ataIndex=keys.indexOf(tokenAccount),mintIndex=keys.indexOf(p.fundedMint);
 assert(ataIndex>1&&mintIndex>1,'Promotion canonical RICH ATA/mint absent.');
 const touches=ix=>Array.from(ix.accountKeyIndexes||ix.accounts||[]).some(n=>n===ataIndex||n===mintIndex),outer=message.compiledInstructions;
 const relevant=outer.filter(touches);assert(relevant.length===1,'Exactly one original instruction may touch promotion RICH custody.');
 const burn=relevant[0],accounts=Array.from(burn.accountKeyIndexes||burn.accounts||[]),raw=Buffer.from(typeof burn.data==='string'?bs58.decode(burn.data):burn.data);
 assert(keys[burn.programIdIndex]===String(TOKEN_PROGRAM_ID)&&raw.length===10&&raw[0]===15&&same(accounts.map(n=>keys[n]),[tokenAccount,p.fundedMint,terms.creatorWallet]),'Exact immutable legacy SPL BurnChecked required.');
 for(const group of meta.innerInstructions||[]){
  assert(Array.isArray(group.instructions),'Compiled native inner instruction evidence required.');
  for(const inner of group.instructions){assert(validIndex(inner.programIdIndex)&&Array.from(inner.accountKeyIndexes||inner.accounts||[]).every(validIndex),'Compiled native inner instruction keys required.');assert(!touches(inner),'Additional inner RICH custody mutation refused.');}
 }
 const amount=raw.readBigUInt64LE(1),decimals=raw[9];assert(decimals<=18&&amount===BigInt(p.amountTokens)*10n**BigInt(decimals)&&amount>0n,'Promotion checked raw units differ.');
 const balance=rows=>{assert(Array.isArray(rows),'Native promotion token balances required.');const matches=rows.filter(row=>row.accountIndex===ataIndex);assert(matches.length===1,'Unique original RICH ATA balance required.');const b=matches[0];
  assert(b.mint===p.fundedMint&&b.owner===terms.creatorWallet&&b.programId===String(TOKEN_PROGRAM_ID)&&b.uiTokenAmount?.decimals===decimals,'Native promotion ATA mint/owner/program/decimals differ.');return u64(b.uiTokenAmount.amount);};
 const before=balance(meta.preTokenBalances),after=balance(meta.postTokenBalances);assert(before>=amount&&before-after===amount,'Exact native promotion ATA debit required.');
 const native={version:1,kind:'atomic-private-promotion-burn',signature:signatures[0],slot:tx.slot,blockTime:tx.blockTime,messageHash:devnetGenerationDigest(bytes),mint:terms.mint,payer:terms.creatorWallet,
  fundedMint:p.fundedMint,tokenProgram:String(TOKEN_PROGRAM_ID),tokenAccount,amountBaseUnits:String(amount),decimals,beforeBaseUnits:String(before),afterBaseUnits:String(after),
  supplyReduction:'legacy-spl-burn-checked-program-semantics',instruction:'BurnChecked',verified:true,atomicWithPumpLaunch:true,finalized:true,financialAdmission:false};
 if(!hasReceipt)return native;
 const captured=data(receipt);exact(captured,[...Object.keys(native),...extra,'policyConsent']);
 assert(same(Object.fromEntries(Object.keys(native).map(k=>[k,captured[k]])),native),'Published promotion receipt differs from the native original.');
 const binding=exact(captured.binding,['generationId','generationIdentityDigest','genesisHash','programId','programDataSha256','authority','runtimeReleaseDigest']);
 for(const name of ['generationIdentityDigest','programDataSha256','runtimeReleaseDigest'])assert(/^[a-f0-9]{64}$/.test(binding[name]),'Exact promotion receipt release digest required.');
 const q=captured.quote,n=exact(captured.nativeQuote,['slot','tokenProgram','tokenDecimals','burnBaseUnits','lookupAddress']);
 assert(n.slot>0&&Number.isSafeInteger(n.slot)&&n.slot<=tx.slot&&n.tokenProgram===native.tokenProgram&&n.tokenDecimals===decimals&&n.burnBaseUnits===native.amountBaseUnits
  &&message.addressTableLookups.length===1&&String(message.addressTableLookups[0].accountKey)===n.lookupAddress,'Captured native promotion quote/lookup differs.');
 validateCustodyLaunchPromotionTerms({terms,policy:captured.promotionPolicy,pins:capturedPins(captured),quote:q,now:Date.parse(q.createdAt)});
 const time=tx.blockTime*1000;assert(time>=Date.parse(q.createdAt)-30000&&time<=Date.parse(q.expiresAt)+30000,'Original native promotion transaction falls outside its captured quote window.');
 const original=data(record);assert(same(promotionTerms(canonicalLaunchPolicy(original)),terms),'Public promotion registration differs from original burn terms.');
 verifyPromotionPolicyConsent({policyConsent:captured.policyConsent,record:original,transaction:tx,binding:Object.fromEntries(Object.entries(binding).filter(([name])=>name!=='runtimeReleaseDigest'))});
 return captured;
}

export const hasPromotionSetupEligibility=value=>eligibilities.has(value);
export function requirePromotionSetupEligibility(value,pins){
 const saved=eligibilities.get(value);assert(saved,'Actual private promotion setup eligibility required.');const p=exact(pins,['context','mint','setupId']);saved.check();
 assert(saved.context===p.context&&saved.facts.mint===p.mint&&saved.facts.setupId===p.setupId,'Promotion eligibility owner differs.');return structuredClone(saved.facts);
}

export async function verifyPromotionSetupEligibility(options){
 // Fixed imports only: public receipt verification never imports private owner
 // producers and a caller cannot choose a loader or substitute a repository.
 const [{requireLaunchSetupContext},{createGenerationLaunchAdmission},factory,{requireLaunchSetupCommit},{requireLaunchServiceQuoteCommit},{requireLaunchPromotionQuoteCommit},
  {readCustodyLaunchServicePolicy,readCustodyPolicyFile},{assertDevnetGenerationReleaseCurrent},{canonicalLaunchPolicy},{readPromotionLaunchPolicyConsent},
  {richAssetsAddress,decodeRichAssets},{deriveAgencyConfigV3,deriveAgencyPolicyV3,decodeAgencyConfigV3,decodeAgencyPolicyV3},{verifyLaunchServiceFee}]=await Promise.all([
  import('./custody-launch-setup-eligibility.mjs'),import('./devnet-generation-launch.mjs'),import('./postgres-store.mjs'),import('./postgres/launch-setup.mjs'),import('./postgres/launch-service-quotes.mjs'),import('./postgres/launch-promotion-quotes.mjs'),
  import('./custody-launch-service-quote.mjs'),import('./devnet-generation-registry.mjs'),import('../launch-policy-auth.js'),import('./custody-launch-wallet.mjs'),import('../rich-assets.js'),import('../agency-mint-router-v3.js'),import('./launch-service-fee-proof.mjs')]);
 const input=exact(options,['context','mint','setupId']),context=requireLaunchSetupContext(input.context),{store,policy,connection,env}=context,g=policy.generation,d=devnetGenerationDigests(policy);
 const selected=promotionLaunchPolicyReferences(Object.fromEntries(['SOLANA_CLUSTER','VITE_SOLANA_CLUSTER','FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED','FUNDED_LAUNCH_PROMOTION_POLICY_FILE','FUNDED_LAUNCH_PROMOTION_POLICY_SHA256'].filter(k=>Object.hasOwn(env,k)).map(k=>[k,env[k]])));
 assert(selected.enabled,'Optional promotion setup disabled.');
 const setupRepository=factory.requireOwnedLaunchSetupRepository(store),serviceRepository=factory.requireOwnedLaunchServiceQuoteRepository(store),promotionRepository=factory.requireOwnedLaunchPromotionQuoteRepository(store),
  base=readCustodyLaunchServicePolicy(context),captured=readCustodyPolicyFile(selected.policyFile,selected.policySha256),launch=createGenerationLaunchAdmission({context});
 const check=()=>{assert.equal(requireLaunchSetupContext(context),context);assert.equal(factory.requireOwnedLaunchSetupRepository(store),setupRepository);assert.equal(factory.requireOwnedLaunchServiceQuoteRepository(store),serviceRepository);assert.equal(factory.requireOwnedLaunchPromotionQuoteRepository(store),promotionRepository);
  assert(env.FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED==='true'&&env.FUNDED_LAUNCH_PROMOTION_POLICY_FILE===selected.policyFile&&env.FUNDED_LAUNCH_PROMOTION_POLICY_SHA256===selected.policySha256&&same(readCustodyLaunchServicePolicy(context),base)&&same(readCustodyPolicyFile(selected.policyFile,selected.policySha256),captured),'Current promotion setup policy differs.');};
 const after=async promise=>{const value=await promise;check();return value;};await after(assertDevnetGenerationReleaseCurrent(context));
 for(const name of ['FUNDED_V3_LAUNCH_ENABLED','FUNDED_V3_COLLECTION_ENABLED','FUNDED_V3_SETTLEMENT_ENABLED','FUNDED_V3_AGENCY_ENABLED'])assert.equal(env[name],'true','Current promotion protected native readiness required.');
 assert(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID===g.deployment.programId&&env.FUNDED_V3_PROGRAM_DATA_SHA256===g.deployment.programDataSha256&&env.FUNDED_V3_X_CLAIMS_ENABLED!=='true','Current promotion native deployment differs.');
 const row=requireLaunchSetupCommit((await after(setupRepository.read({mint:input.mint,generationId:g.generationId,generationIdentityDigest:d.generationIdentityDigest}))).receipt,setupRepository);
 assert(row?.setupId===input.setupId&&row.version===1&&row.mint===input.mint&&row.kind==='reward-vault'&&row.stage==='native-created-setup-pending'&&row.financialAdmission===false,'Actual private promotion setup required.');
 const {setupId,createdAt,...material}=row;assert.equal(devnetGenerationDigest({domain:'funded.launch.reward-vault.setup.v1',...material}),setupId,'Original promotion setup digest differs.');
 const binding={generationId:g.generationId,generationIdentityDigest:d.generationIdentityDigest,genesisHash:g.genesisHash,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority};
 assert(same(row.binding,binding)&&row.createdUnderRuntimeReleaseDigest===d.runtimeReleaseDigest,'Promotion original release/deployment differs; migration required.');
 const terms=canonicalLaunchPolicy(row.registration);assert(same(terms,row.canonicalPolicy)&&devnetGenerationDigest(terms)===row.launchPolicyHash&&terms.promotion&&!terms.xUserId&&terms.solClaimPercent===0&&terms.developerLockSeconds===undefined,'Exact dedicated promotion terms required.');
 const quoteBinding={...binding,runtimeReleaseDigest:d.runtimeReleaseDigest},retained=requireLaunchPromotionQuoteCommit((await after(promotionRepository.read({binding:quoteBinding,mint:row.mint,payer:row.creator,tier:terms.promotion.tier,quoteId:terms.promotion.quoteId}))).receipt,promotionRepository);
 assert(retained&&same(retained.binding,quoteBinding)&&same(retained.promotionPolicy,captured)&&same(retained.serviceFees,base.serviceFees)&&retained.baseLaunchServicePolicySha256===base.servicePolicySha256&&retained.quote.promotionPolicySha256===selected.policySha256
  &&retained.nativeQuote.lookupAddress===env.FUNDED_LAUNCH_RESERVE_LOOKUP_TABLE,'Retained owned promotion quote policy/release differs.');
 const prepared=await after(launch.inspectLaunchPreparation({mint:row.mint,preparationId:row.preparationId}));assert(prepared.creator===row.creator&&prepared.metadataStatementHash===row.metadataStatementHash&&prepared.kind==='protected-v3-launch'&&prepared.absence.slot===row.absenceSlot,'Original promotion preparation differs.');
 const created=await after(launch.verifyNativeCreation({mint:row.mint,signature:row.native.signature,expectedKind:'protected-v3-launch'})),proof=created.proof;
 assert(proof.feePayer===row.creator&&proof.signature===row.native.signature&&proof.slot===row.native.slot&&proof.blockTime===row.native.blockTime&&proof.tokenProgram===row.native.tokenProgram&&proof.slot>g.baseline.slot&&proof.slot>row.absenceSlot,'Original promotion native creation differs.');
 const verified=await after(launch.verifyRegistrationPolicy({creation:created.creation,record:row.registration}));assert.equal(verified.launchPolicyHash,row.launchPolicyHash);
 const tx=await after(connection.getTransaction(proof.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}));assert(tx?.slot===proof.slot&&tx.blockTime===proof.blockTime,'Finalized promotion original differs.');
 const policyConsent=await after(readPromotionLaunchPolicyConsent({store,binding,setup:row,transaction:tx}));
 const burn=verifyPromotionBurnReceipt({transaction:tx,terms}),burnReceipt=verifyPromotionBurnReceipt({transaction:tx,terms,record:row.registration,receipt:{...burn,...Object.fromEntries(extra.map(k=>[k,retained[k]])),policyConsent}});
 const current=await after(connection.getMultipleAccountsInfoAndContext([richAssetsAddress(binding.programId),richAssetsAddress(binding.programId,captured.richAssetsRevision),deriveAgencyConfigV3(binding.programId).address,deriveAgencyPolicyV3(binding.programId,row.mint).address],{commitment:'finalized',minContextSlot:proof.slot}));
 assert(Number.isSafeInteger(current?.context?.slot)&&current.context.slot>=proof.slot&&current.value?.length===4,'Coherent current finalized promotion assets/agency required.');
 const assets=decodeRichAssets(current.value[0],{programId:binding.programId}),revision=decodeRichAssets(current.value[1],{programId:binding.programId,revision:captured.richAssetsRevision});
 assert(same(assets,revision)&&String(assets.mint)===captured.fundedMint&&String(assets.pool)===captured.configuredPool&&assets.revision===captured.richAssetsRevision&&String(assets.tokenProgram)===String(TOKEN_PROGRAM_ID),'Current native promotion RICH pins differ.');
 const agency=decodeAgencyConfigV3(current.value[2],binding.programId),pin=captured.promotionAgency;
 const mintAgencyAccount=current.value[3];assert(mintAgencyAccount?.data?.length===663,'Current native promotion agency layout required.');
 const mintAgency=decodeAgencyPolicyV3(mintAgencyAccount,{programId:binding.programId,mint:row.mint,creator:row.creator,initialAuthority:binding.authority,shares:terms,protocolUnits:pin.protocolUnits,selectedAgents:pin.selectedAgents});
 for(const value of [agency,mintAgency])assert(String(value.revision??value.configRevision)===pin.revision&&same(value.protocolUnits,pin.protocolUnits)&&value.promotionRecipient===pin.promotionRecipient&&same(value.rules,{...pin.rules,source:'on-chain-snapshot'}),'Current native promotion agency seven policy differs.');
 const claim=terms.launchServiceFee;assert(claim,'Original SOL service claim required.');
 const quote=requireLaunchServiceQuoteCommit((await after(serviceRepository.read({quoteId:claim.quoteId,generationId:g.generationId,generationIdentityDigest:d.generationIdentityDigest}))).receipt,serviceRepository);
 assert(quote?.version===1&&quote.kind==='standard-v3-launch-setup'&&quote.id===claim.quoteId&&quote.mint===row.mint&&quote.payer===row.creator&&same(quote.binding,binding)&&quote.cluster==='devnet'&&quote.genesisHash===g.genesisHash
  &&quote.servicePolicySha256===base.servicePolicySha256&&same(quote.serviceFees,base.serviceFees)&&quote.policyHash===base.policyHash&&quote.amountLamports===base.serviceFees.policy.launchLamports&&quote.recipient===base.recipient&&Date.parse(quote.expiresAt)-Date.parse(quote.createdAt)===600000
  &&['policyHash','amountLamports','recipient'].every(k=>claim[k]===quote[k]),'Retained original SOL service quote differs.');
 const status=(await after(connection.getSignatureStatuses([proof.signature],{searchTransactionHistory:true})))?.value?.[0];assert(status?.confirmationStatus==='finalized'&&status.err===null&&status.slot===proof.slot,'Finalized promotion status required.');
 const feeReceipt=verifyLaunchServiceFee({transaction:tx,signature:proof.signature,mint:row.mint,payer:row.creator,quote,cluster:'devnet'});
 await after(assertDevnetGenerationReleaseCurrent(context));const facts={version:1,setupId:row.setupId,mint:row.mint,sourceHash:row.setupId,preparationId:row.preparationId,creator:row.creator,launchPolicyHash:row.launchPolicyHash,metadataStatementHash:row.metadataStatementHash,native:row.native,binding,
  serviceQuoteId:quote.id,servicePolicySha256:base.servicePolicySha256,promotionAgency:true,promotionQuoteId:retained.id,promotionReceiptHash:devnetGenerationDigest(burnReceipt),burnReceipt,feeReceipt,registrationComplete:false,financialAdmission:false};
 const cap=Object.freeze({});eligibilities.set(cap,{context,facts:structuredClone(facts),check});return cap;
}
