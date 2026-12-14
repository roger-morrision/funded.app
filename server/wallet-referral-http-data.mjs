// Plain identity transport data only; validation never creates a source grant.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {normalizeReferralCode,REFERRAL_CODE_PATTERN} from '../referral-program.js';
import {cleanShareSource} from './share-visits.mjs';
export const WALLET_IDENTITY_ORIGIN='https://funded.vip';
export const WALLET_IDENTITY_PREFIX='/identity/wallet-referrals/';
export const WALLET_IDENTITY_BODY_LIMIT=16384;
export function identityData(value,allowed,required=allowed){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Plain exact wallet identity data required.');
 const fields=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(fields).every(k=>typeof k==='string'&&allowed.includes(k)&&fields[k].enumerable&&'value' in fields[k])&&required.every(k=>Object.hasOwn(fields,k)),'Exact wallet identity data fields required.');
 return Object.fromEntries(Object.entries(fields).map(([k,d])=>[k,d.value]));
}
const key=value=>{assert(typeof value==='string'&&new PublicKey(value).toBase58()===value,'Canonical wallet identity required.');return value;};
export function walletIdentityPrepare(value){
 const input=identityData(value,['kind','origin','referralCode','referralSource']);
 assert(['siws','phantom-connect'].includes(input.kind)&&input.origin===WALLET_IDENTITY_ORIGIN,'Devnet wallet identity origin or kind differs.');
 assert(input.referralCode===null||typeof input.referralCode==='string','Plain referral code required.');
 assert(input.referralSource===null||typeof input.referralSource==='string','Plain referral source required.');
 const referralCode=input.referralCode===null?null:normalizeReferralCode(input.referralCode);
 assert(referralCode!==''&&(referralCode!==null||input.referralSource===null),'Valid referral choice required.');
 return {...input,referralCode,referralSource:referralCode===null?null:cleanShareSource(input.referralSource)};
}
export function walletIdentityProof(value){
 const input=identityData(value,['challengeId','kind','wallet','signatureType','signedMessage','signature','session'],['challengeId','kind','wallet']);
 assert(Object.values(input).every(v=>typeof v==='string'||v===undefined),'Plain wallet proof strings required.');
 assert(/^[A-Za-z0-9_-]{43}$/.test(input.challengeId)&&['siws','phantom-connect'].includes(input.kind));key(input.wallet);
 if(input.kind==='siws')assert(!Object.hasOwn(input,'session')&&typeof input.signedMessage==='string'&&input.signedMessage.length>0&&input.signedMessage.length<=8192&&typeof input.signature==='string'&&input.signature.length>0&&input.signature.length<128&&(input.signatureType===undefined||input.signatureType==='ed25519'),'Bounded SIWS proof required.');
 else assert(!['signatureType','signedMessage','signature'].some(k=>Object.hasOwn(input,k))&&typeof input.session==='string'&&input.session.length>0&&input.session.length<=8192,'Bounded Phantom proof required.');
 return input;
}
export function walletIdentityChallenge(value,request){
 const c=identityData(value,['challengeId','kind','origin','cluster','expiresAt',request.kind==='siws'?'input':'appUrl']);
 assert(c.kind===request.kind&&c.origin===request.origin&&c.cluster==='devnet'&&typeof c.challengeId==='string'&&/^[A-Za-z0-9_-]{43}$/.test(c.challengeId)&&Number.isSafeInteger(c.expiresAt)&&c.expiresAt>Date.now()&&c.expiresAt<=Date.now()+305000,'Exact live Devnet identity challenge required.');
 if(c.kind==='siws'){
  const i=identityData(c.input,['domain','uri','version','chainId','statement','nonce','issuedAt','expirationTime']);
  assert(Object.values(i).every(value=>typeof value==='string'),'Plain SIWS challenge strings required.');
  assert(i.domain==='funded.vip'&&i.uri===WALLET_IDENTITY_ORIGIN+'/'&&i.version==='1'&&i.chainId==='solana:devnet'&&typeof i.statement==='string'&&i.statement.length<=2048&&/\nReferral commitment: [a-f0-9]{64}$/.test(i.statement)&&/^[a-f0-9]{48}$/.test(i.nonce)&&Date.parse(i.issuedAt)===c.expiresAt-300000&&Date.parse(i.expirationTime)===c.expiresAt,'Relation-bound SIWS input required.');
  assert(request.referralCode===null?i.statement.includes('\nNo referral.\n'):i.statement.includes(`\nReferral: ${request.referralCode}. Inviter: `),'Signed referral selection differs.');
 }else assert(typeof c.appUrl==='string'&&new RegExp('^https://funded\\.vip/\\?walletAuthNonce=[a-f0-9]{48}&walletReferralBinding=[a-f0-9]{64}$').test(c.appUrl),'Exact relation-bound Phantom URL required.');
 return value;
}
export function walletIdentityResult(value,{wallet,binding}){
 if(value===null)return null;
 const result=identityData(value,['wallet','walletReferral','financialAdmission']),records=identityData(result.walletReferral,['registration','attribution']);
 assert(result.wallet===key(wallet)&&result.financialAdmission===false,'Wallet identity result differs.');
 const registration=identityData(records.registration,['wallet','code','createdAt','generationBinding','walletCommitmentHash']);
 const attribution=identityData(records.attribution,['wallet','inviterWallet','inviterCode','source','capturedAt','lock','status','lockedNone','generationBinding','walletCommitmentHash']);
 for(const record of[registration,attribution]){
  record.generationBinding=identityData(record.generationBinding,['generationId','generationIdentityDigest']);
  assert(record.wallet===wallet&&same(record.generationBinding,binding)&&typeof record.walletCommitmentHash==='string'&&/^[a-f0-9]{64}$/.test(record.walletCommitmentHash),'Sealed identity wallet or epoch differs.');
 }
 assert(typeof registration.code==='string'&&REFERRAL_CODE_PATTERN.test(registration.code)&&typeof registration.createdAt==='string'&&Number.isFinite(Date.parse(registration.createdAt)));
 assert(attribution.lock==='first-touch'&&attribution.status==='active'&&typeof attribution.capturedAt==='string'&&Number.isFinite(Date.parse(attribution.capturedAt)));
 assert(attribution.lockedNone===true?attribution.inviterWallet===null&&attribution.inviterCode===null&&attribution.source===null:attribution.lockedNone===false&&key(attribution.inviterWallet)!==wallet&&typeof attribution.inviterCode==='string'&&REFERRAL_CODE_PATTERN.test(attribution.inviterCode)&&typeof attribution.source==='string'&&cleanShareSource(attribution.source)===attribution.source,'Sealed first-touch choice differs.');
 return {wallet,financialAdmission:false,walletReferral:{registration,attribution}};
}
// Sanitized app SQL projections are display data, never proof/source facts.
export function walletIdentityDisplay(value,wallet){
 key(wallet);const records=identityData(value,['registration','attribution']);
 const registration=identityData(records.registration,['wallet','code','createdAt']);
 const attribution=identityData(records.attribution,['wallet','inviterWallet','inviterCode','capturedAt','lock','status','lockedNone']);
 assert(registration.wallet===wallet&&typeof registration.code==='string'&&REFERRAL_CODE_PATTERN.test(registration.code)&&typeof registration.createdAt==='string');
 assert(attribution.wallet===wallet&&attribution.lock==='first-touch'&&attribution.status==='active'&&typeof attribution.capturedAt==='string');
 assert(attribution.lockedNone===true?attribution.inviterWallet===null&&attribution.inviterCode===null:attribution.lockedNone===false&&key(attribution.inviterWallet)!==wallet&&typeof attribution.inviterCode==='string'&&REFERRAL_CODE_PATTERN.test(attribution.inviterCode)&&attribution.inviterCode!==registration.code,'App first-touch projection differs.');
 return {registration,attribution};
}
