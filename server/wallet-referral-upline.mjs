// Pure proof validation only. Actual repository ownership is checked by its
// private caller; this function cannot issue a financial/source capability.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {REFERRAL_CODE_PATTERN} from '../referral-program.js';
import {verifyWalletReferralProof} from './wallet-referral-proof.mjs';

const origin='https://funded.vip',hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const key=value=>{assert(typeof value==='string'&&new PublicKey(value).toBase58()===value,'Canonical referral wallet required.');return value;};
function timestamp(value){
 const time=typeof value==='string'?Date.parse(value):NaN;
 assert(Number.isSafeInteger(time)&&time>0&&new Date(time).toISOString()===value,'Canonical referral timestamp required.');return time;
}
function identity(bundle,wallet,binding){
 assert(bundle&&Object.getPrototypeOf(bundle)===Object.prototype,'Complete private referral records required.');
 const {registration:r,codeRecord,attribution:a,redemption:d,challenge:c}=bundle;
 assert(r&&a&&d&&c&&r.wallet===wallet&&a.wallet===wallet&&same(r.generationBinding,binding)&&same(a.generationBinding,binding),'Private referral identity or generation differs.');
 assert(typeof r.code==='string'&&REFERRAL_CODE_PATTERN.test(r.code)&&same(r,codeRecord),'Sealed referral directory differs.');
 const capturedAt=timestamp(a.capturedAt);
 assert(timestamp(r.createdAt)===capturedAt&&timestamp(d.redeemedAt)===capturedAt,'First touch must match its original redemption.');
 assert(a.lock==='first-touch'&&a.status==='active'&&hex(r.walletCommitmentHash)&&r.walletCommitmentHash===a.walletCommitmentHash,'Sealed first-touch commitment differs.');
 const facts=verifyWalletReferralProof({challenge:c,input:d.proof,binding,origin,now:capturedAt});
 assert(facts&&facts.wallet===wallet&&facts.walletCommitmentHash===r.walletCommitmentHash,'Original referral signature is unavailable.');
 for(const [name,value]of Object.entries(facts))assert(same(d[name],value),'Original redemption facts differ.');
 assert(a.inviterWallet===facts.inviterWallet&&a.inviterCode===facts.code&&a.source===facts.source&&a.lockedNone===facts.lockedNone,'First touch differs from its signed relation.');
 if(!a.lockedNone){key(a.inviterWallet);assert(a.inviterWallet!==wallet&&a.inviterCode!==r.code,'Self referral is unavailable.');}
 return {wallet,code:r.code,inviterWallet:a.inviterWallet,inviterCode:a.inviterCode,capturedAt:a.capturedAt,lockedNone:a.lockedNone,walletCommitmentHash:r.walletCommitmentHash};
}
export async function resolveWalletReferralUpline({binding:input,wallet,qualifiedAtMs,lookup}){
 assert(input&&typeof input.generationId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(input.generationId)&&hex(input.generationIdentityDigest),'Exact referral generation required.');
 assert(Number.isSafeInteger(qualifiedAtMs)&&qualifiedAtMs>0&&typeof lookup==='function','Exact referral cutoff and private lookup required.');
 wallet=key(wallet);const binding={generationId:input.generationId,generationIdentityDigest:input.generationIdentityDigest};
 const upline=[],relations=[],seen=new Set();let child=wallet,expectedCode,latest=qualifiedAtMs;
 const result=status=>{
  const facts={version:3,kind:'wallet-referral-upline',binding,wallet,qualifiedAtMs,status,upline:[...upline],relations:structuredClone(relations),financialAdmission:false};
  return {...facts,snapshotHash:createHash('sha256').update(JSON.stringify(facts)).digest('hex')};
 };
 for(let depth=0;depth<=3;depth++){
  assert(!seen.has(child),'Referral cycle is unavailable.');seen.add(child);
  const bundle=await lookup(child);
  if(bundle===null){assert(depth===0,'Sealed referral parent is missing.');return result('unregistered');}
  const row=identity(bundle,child,binding),capturedAt=timestamp(row.capturedAt);
  if(depth===0&&capturedAt>qualifiedAtMs)return result('unregistered');
  assert(capturedAt<=latest&&(expectedCode===undefined||row.code===expectedCode),'Referral parent identity postdates or differs from its signed child.');
  relations.push(row);
  if(depth===3||row.lockedNone)return result('frozen');
  child=row.inviterWallet;expectedCode=row.inviterCode;latest=capturedAt;
  assert(!seen.has(child),'Referral cycle is unavailable.');upline.push(child);
 }
 assert.fail('Bounded referral traversal exceeded.');
}
