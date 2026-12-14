import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {createWalletReferralChallenge, walletReferralSignIn, verifyWalletReferralProof} from '../server/wallet-referral-proof.mjs';

const signer=nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(71));
const wallet=bs58.encode(signer.publicKey), inviter=bs58.encode(nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(72)).publicKey);
const now=1760000000000;
const binding={generationId:'testing-generation',generationIdentityDigest:'a'.repeat(64)};
const options={...binding,origin:'https://funded.vip',kind:'siws',code:'FND-ABCDEFGH',inviterWallet:inviter,source:'telegram',createdAt:now};
function proof(challenge){
 const c=walletReferralSignIn(challenge),i=c.input;
 if(challenge.kind==='siws'){
  const bytes=Buffer.from(`${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}`);
  return {challengeId:challenge.challengeId,kind:'siws',wallet,signedMessage:bytes.toString('base64'),signature:bs58.encode(nacl.sign.detached(bytes,signer.secretKey)),signatureType:'ed25519'};
 }
 return {challengeId:challenge.challengeId,kind:'phantom-connect',wallet,session:bs58.encode(nacl.sign(Buffer.from(JSON.stringify({app_url:c.appUrl,chain:'solana',cluster:'devnet',timestamp:now/1000})),signer.secretKey))};
}
test('single SIWS approval binds referral relation and exact generation without granting financial authority',()=>{
 const challenge=createWalletReferralChallenge(options),request=proof(challenge),shown=walletReferralSignIn(challenge);
 assert.match(shown.input.statement,/FND-ABCDEFGH/);assert.match(shown.input.statement,new RegExp(inviter));
 const facts=verifyWalletReferralProof({challenge,input:request,binding,origin:options.origin,now:now+1});
 assert.equal(facts.wallet,wallet);assert.equal(facts.inviterWallet,inviter);assert.equal(facts.code,options.code);assert.equal(facts.financialAdmission,false);
 assert.equal(facts.challengeId,challenge.challengeId);assert.match(facts.walletCommitmentHash,/^[a-f0-9]{64}$/);
 for(const edits of [{code:'FND-ZZZZZZZZ'},{inviterWallet:wallet},{source:'x'},{generationId:'other'},{generationIdentityDigest:'b'.repeat(64)},{expiresAt:challenge.expiresAt+1},{nonce:'c'.repeat(48)}])
  assert.equal(verifyWalletReferralProof({challenge:{...challenge,...edits},input:request,binding,origin:options.origin,now:now+1}),null);
 assert.equal(verifyWalletReferralProof({challenge,input:request,binding:{...binding,generationId:'other'},origin:options.origin,now:now+1}),null);
});
test('Phantom approval commits the same referral relation through its exact signed app URL',()=>{
 const challenge=createWalletReferralChallenge({...options,kind:'phantom-connect'}),request=proof(challenge),view=walletReferralSignIn(challenge);
 assert.equal(new URL(view.appUrl).searchParams.get('walletAuthNonce'),challenge.nonce);
 assert.match(new URL(view.appUrl).searchParams.get('walletReferralBinding'),/^[a-f0-9]{64}$/);
 assert.equal(verifyWalletReferralProof({challenge,input:request,binding,origin:options.origin,now:now+1}).wallet,wallet);
 assert.equal(verifyWalletReferralProof({challenge:{...challenge,source:'x'},input:request,binding,origin:options.origin,now:now+1}),null);
});
test('locked no-referral approval is explicit and refuses self referral, expired or different-origin proof',()=>{
 const c=createWalletReferralChallenge({...options,code:null,inviterWallet:null,source:null}),request=proof(c);
 assert.match(walletReferralSignIn(c).input.statement,/No referral/);
 const args={challenge:c,input:request,binding,origin:options.origin,now:now+1};assert.equal(verifyWalletReferralProof(args).lockedNone,true);
 assert.equal(verifyWalletReferralProof({...args,now:c.expiresAt}),null);assert.equal(verifyWalletReferralProof({...args,origin:'https://other.example'}),null);
 const self=createWalletReferralChallenge({...options,inviterWallet:wallet});assert.equal(verifyWalletReferralProof({...args,challenge:self,input:proof(self)}),null);
 assert.throws(()=>createWalletReferralChallenge({...options,code:null}),/referral/i);
});
test('challenge rejects accessors and malformed identity without reading caller getters',()=>{
 let reads=0;const input={...options};Object.defineProperty(input,'code',{enumerable:true,get(){reads++;return options.code;}});
 assert.throws(()=>createWalletReferralChallenge(input));assert.equal(reads,0);
 for(const edits of [{origin:'https://funded.vip/path'},{generationIdentityDigest:'bad'},{createdAt:NaN},{code:'invalid'},{source:'unrecognized'},{extra:true}])assert.throws(()=>createWalletReferralChallenge({...options,...edits}));
});
