// Deterministic QA wallets only. Real private producer/SQL proof; no source grant.
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {REFERRAL_CODE_PATTERN} from '../../referral-program.js';
import {createWalletReferralResident,requireWalletReferralResident} from '../../server/wallet-referral-resident.mjs';

const origin='https://funded.vip';
const siws=(i,wallet)=>`${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}`;

export async function redeemGenerationReferralWallet(producer,keypair,inviterCode=null){
 requireWalletReferralResident(producer);
 assert(keypair&&Object.getPrototypeOf(keypair)===Keypair.prototype&&Object.values(Object.getOwnPropertyDescriptors(keypair)).every(d=>'value' in d),'Actual QA Keypair required.');
 assert(!['publicKey','secretKey'].some(name=>Object.hasOwn(keypair,name)),'QA keypair accessors cannot be replaced.');
 assert(inviterCode===null||typeof inviterCode==='string'&&REFERRAL_CODE_PATTERN.test(inviterCode),'Actual canonical inviter code required.');
 const secret=Uint8Array.from(keypair.secretKey);
 try{
  const signer=Keypair.fromSecretKey(secret),wallet=String(signer.publicKey);assert.equal(wallet,String(keypair.publicKey));
  const challenge=await producer.prepare({kind:'siws',origin,referralCode:inviterCode,referralSource:inviterCode===null?null:'direct'});
  const bytes=Buffer.from(siws(challenge.input,wallet));
  const result=await producer.redeem({origin,input:{challengeId:challenge.challengeId,kind:'siws',wallet,signedMessage:bytes.toString('base64'),signature:bs58.encode(nacl.sign.detached(bytes,secret)),signatureType:'ed25519'}});
  assert(result&&result.wallet===wallet&&result.financialAdmission===false,'Actual sealed QA identity required.');
  const {registration,attribution}=result.walletReferral;
  assert(registration.wallet===wallet&&REFERRAL_CODE_PATTERN.test(registration.code)&&attribution.wallet===wallet&&attribution.lock==='first-touch');
  assert(inviterCode===null?attribution.lockedNone===true&&attribution.inviterWallet===null&&attribution.inviterCode===null:attribution.lockedNone===false&&attribution.inviterCode===inviterCode,'Existing first touch differs from the requested QA fixture.');
  return result;
 }finally{secret.fill(0);}
}

export async function establishGenerationSourceUpline(t,f){
 const descriptor=Object.getOwnPropertyDescriptor(f,'custodyOwner');assert(descriptor&&'value' in descriptor,'Actual custody owner data required.');
 const producer=createWalletReferralResident({custodyResident:descriptor.value});
 assert(typeof t.after==='function','Actual test cleanup context required.');t.after(async()=>{producer.stop();await producer.drain();});
 const inviterKey=Keypair.fromSeed(new Uint8Array(32).fill(2)),traderKey=Keypair.fromSeed(new Uint8Array(32).fill(1));
 const inviter=await redeemGenerationReferralWallet(producer,inviterKey);
 const trader=await redeemGenerationReferralWallet(producer,traderKey,inviter.walletReferral.registration.code);
 assert.equal(trader.walletReferral.attribution.inviterWallet,String(inviterKey.publicKey));
 return Object.freeze({inviter,trader});
}
