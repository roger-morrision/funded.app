// Fixed projected-data/crypto checks only. These helpers mint no authority.
// Only the wallet's private producer may insert this record; consumers must
// independently obtain actual owned repository commit/readback receipts.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,getAssociatedTokenAddressSync} from '@solana/spl-token';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {launchServiceExact as exact} from './custody-launch-service-quote.mjs';
import {custodyHash} from './custody-native-costs.mjs';
import {verifyPromotionLaunchWalletContributions} from './custody-launch-wallet-contributions.mjs';
import {canonicalLaunchPolicy,launchPolicyStatement} from '../launch-policy-auth.js';
import {launchReserveInstructions} from '../launch-community-reserve.js';
import {verifyPromotionZeroServiceMessage} from './custody-launch-promotion-economics.mjs';
const kind='promotion-v3-launch-consent',hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const factsFields=['version','kind','mint','creator','preparationId','messageHash','wireHash','signature','metadataStatementHash','launchPolicyHash','policyStatement','canonicalPolicy','serviceQuoteId','promotionQuoteId',
 'reserveTokens','reserveBaseUnits','reserveVault','reserveDestination','nativeSlot','promotionBurnBaseUnits','tokenProgram','tokenDecimals','fundedMint','payerTokenAccount','reviewExpiresAt','platformEconomicsApproved','financialAdmission','signingAllowed','transportAllowed'];
function copy(value){
 let nodes=0;const seen=new Set(),visit=(v,depth=0)=>{
  assert(++nodes<=4096&&depth<14,'Bounded consent review data required.');if(v===null||typeof v==='boolean')return v;
  if(typeof v==='string'){assert(v.length<=16384);return v;}if(typeof v==='number'){assert(Number.isFinite(v));return v;}
  const array=Array.isArray(v);assert(v&&typeof v==='object'&&Object.getPrototypeOf(v)===(array?Array.prototype:Object.prototype)&&!seen.has(v),'Plain acyclic consent review data required.');
  seen.add(v);const d=Object.getOwnPropertyDescriptors(v),keys=Reflect.ownKeys(d);assert(keys.length<=200);
  const item=k=>{assert(d[k]?.enumerable&&Object.hasOwn(d[k],'value'),'Consent review accessors refused.');return visit(d[k].value,depth+1);};
  const out=array?(assert(keys.length===d.length.value+1),Array.from({length:d.length.value},(_,n)=>item(n))):Object.fromEntries(keys.map(k=>{assert(typeof k==='string');return[k,item(k)];}));seen.delete(v);return Object.freeze(out);
 };return visit(value);
}
export function promotionLaunchConsentScope(walletPreparationId){assert(hex(walletPreparationId),'Exact consent wallet original required.');return{preparationId:custodyHash({kind,walletPreparationId})};}
export function promotionLaunchSendMarker(row,partial){
 const marker={version:1,kind:'promotion-v3-launch-send',walletPreparationId:row.preparationId,binding:row.binding,mint:row.request.mint,messageHash:row.messageHash,wireHash:partial.wireHash,signature:partial.creatorSignature};
 return{...marker,preparationId:custodyHash(marker)};
}
export function promotionLaunchConsentMaterial(options){
 const {row,partial,facts,policySignature}=copy(exact(options,['row','partial','facts','policySignature']));
 assert(Number.isSafeInteger(facts.reviewExpiresAt)&&facts.reviewExpiresAt>0,'Exact private consent review expiry bound required.');exact(facts,factsFields);
 const {createdAt,preparationId,...original}=row;assert(row.kind==='protected-v3-launch-wallet'&&row.launchMode==='paid-promotion'&&custodyHash(original)===preparationId,'Exact retained promotion consent original required.');
 const [creator,mint]=row.walletSigners,crypto=verifyPromotionLaunchWalletContributions({creator,mint,authority:row.binding.authority,transactionBase64:row.request.transactionBase64},partial.walletTransactionBase64);
 assert(same(partial,{version:1,preparationId,publicKey:creator,mint,walletTransactionBase64:partial.walletTransactionBase64,...crypto})&&crypto.messageHash===row.messageHash,'Consent wallet contributions differ.');
 const registration=structuredClone(row.request.registration);registration.signature=registration.pumpFeeRoute.transaction=crypto.creatorSignature;
 const statement=launchPolicyStatement(registration),terms=canonicalLaunchPolicy(registration),signature=bs58.decode(policySignature);
 assert(signature.length===64&&nacl.sign.detached.verify(new TextEncoder().encode(statement),signature,new PublicKey(creator).toBytes()),'Exact original creator consent signature required.');
 assert(facts.version===1&&facts.kind==='paid-promotion-protected-launch-creator-consent'&&facts.mint===mint&&facts.creator===creator&&facts.preparationId===row.request.preparationId
  &&facts.messageHash===row.messageHash&&facts.wireHash===crypto.wireHash&&facts.signature===crypto.creatorSignature&&facts.metadataStatementHash===row.metadataStatementHash
  &&facts.launchPolicyHash===custodyHash(terms)&&facts.policyStatement===statement&&same(facts.canonicalPolicy,terms)
  &&facts.serviceQuoteId===row.request.serviceQuoteId&&facts.promotionQuoteId===row.request.promotionQuoteId&&facts.promotionQuoteId===terms.promotion?.quoteId
  &&facts.platformEconomicsApproved===false&&facts.financialAdmission===false&&facts.signingAllowed===false&&facts.transportAllowed===false,'Private consent review differs from retained original policy.');
 assert(Number.isSafeInteger(facts.reviewExpiresAt)&&facts.reviewExpiresAt>0,'Exact private consent review expiry bound required.');
 assert(Number.isSafeInteger(facts.nativeSlot)&&facts.nativeSlot>0&&Number.isInteger(facts.tokenDecimals)&&facts.tokenDecimals>=0&&facts.tokenDecimals<=18&&facts.tokenProgram===String(TOKEN_PROGRAM_ID)
  &&facts.fundedMint===terms.promotion.fundedMint&&facts.promotionBurnBaseUnits===String(BigInt(terms.promotion.amountTokens)*10n**BigInt(facts.tokenDecimals))
  &&facts.payerTokenAccount===String(getAssociatedTokenAddressSync(new PublicKey(facts.fundedMint),new PublicKey(creator))),'Retained consent RICH review differs.');
 const reserve=launchReserveInstructions({mint,payer:creator,programId:row.binding.programId,authority:row.binding.authority,reserveTokens:terms.communityAllocation*10000000,decimals:6});
 assert(facts.reserveTokens===String(terms.communityAllocation*10000000)&&facts.reserveBaseUnits===String(reserve.amount)&&facts.reserveVault===String(reserve.vault)&&facts.reserveDestination===String(reserve.destination),'Retained consent reserve review differs.');
 const reviewHash=custodyHash({domain:'paid-promotion-launch-consent-review-v1',walletPreparationId:preparationId,request:row.request,metadataStatementHash:row.metadataStatementHash,economics:row.economics,resolved:row.resolved,walletSigners:row.walletSigners,reviewFacts:facts});
 return Object.freeze({version:1,kind,binding:row.binding,walletPreparationId:preparationId,mint,creator,messageHash:row.messageHash,wireHash:crypto.wireHash,reviewHash,launchPolicyHash:facts.launchPolicyHash,
  policyStatement:statement,policySignature,signature:crypto.creatorSignature,reviewExpiresAt:facts.reviewExpiresAt,reviewFacts:facts,...promotionLaunchConsentScope(preparationId)});
}
export function verifyPromotionLaunchConsentRecord(options){
 const {row,partial,consent}=exact(options,['row','partial','consent']);assert(consent,'Retained durable promotion consent required.');
 const {createdAt,...material}=copy(consent),expected=promotionLaunchConsentMaterial({row,partial,facts:material.reviewFacts,policySignature:material.policySignature}),at=Date.parse(createdAt);
 assert(same(material,expected)&&Number.isSafeInteger(at)&&new Date(at).toISOString()===createdAt&&at<expected.reviewExpiresAt,'Immutable promotion consent commit/review differs.');
 return{...structuredClone(expected.reviewFacts),consentId:expected.preparationId};
}
export function verifyPromotionNativeEconomics(row,transaction,keys,binding){
 const {meta}=transaction,claim=row.request.registration.launchServiceFee,treasury=keys.indexOf(claim.recipient),authority=keys.indexOf(binding.authority),positive=claim.amountLamports!=='0';
 if(!positive){verifyPromotionZeroServiceMessage(row.request);assert(row.economics.treasuryCreditLamports==='0','Zero service fee has no treasury credit.');}
 assert(meta.err===null&&row.economics.treasuryCreditLamports===claim.amountLamports&&keys.length===new Set(keys).size&&authority>0&&(!positive||treasury>0&&treasury!==authority)
  &&meta.preBalances?.length===keys.length&&meta.postBalances?.length===keys.length
  &&meta.preBalances.every((value,n)=>Number.isSafeInteger(value)&&value>=0&&Number.isSafeInteger(meta.postBalances[n])&&meta.postBalances[n]>=0)
  &&Number.isSafeInteger(meta.fee)&&meta.fee>0&&String(meta.fee)===row.economics.networkFeeLamports
  &&meta.preBalances[authority]===meta.postBalances[authority]
  &&(!positive||BigInt(meta.postBalances[treasury])-BigInt(meta.preBalances[treasury])===BigInt(row.economics.treasuryCreditLamports))
  &&BigInt(meta.preBalances[0])-BigInt(meta.postBalances[0])>=BigInt(meta.fee)+BigInt(row.economics.treasuryCreditLamports)
  &&BigInt(meta.preBalances[0])-BigInt(meta.postBalances[0])<=BigInt(row.economics.creatorDebitLamports)
  &&meta.preBalances.reduce((sum,value,n)=>sum+BigInt(value)-BigInt(meta.postBalances[n]),0n)===BigInt(meta.fee),
  'Finalized promotion creator, service treasury, authority or account conservation differs.');
}
