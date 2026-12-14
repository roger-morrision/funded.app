import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {createWalletReferralChallenge,walletReferralSignIn} from '../server/wallet-referral-proof.mjs';
import {walletIdentityPrepare, walletIdentityProof, walletIdentityChallenge, walletIdentityResult,walletIdentityDisplay} from '../server/wallet-referral-http-data.mjs';

const wallet=bs58.encode(nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(71)).publicKey);
const inviter=bs58.encode(nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(72)).publicKey);
const binding={generationId:'identity-test',generationIdentityDigest:'a'.repeat(64)},origin='https://funded.vip';
const selection={kind:'siws',origin,referralCode:'FND-ABCDEFGH',referralSource:'telegram'};

test('identity transport prepare normalizes only plain bounded referral selection',()=>{
 assert.deepEqual(walletIdentityPrepare({...selection,referralCode:' fnd-abcdefgh ',referralSource:' X '}),{...selection,referralCode:'FND-ABCDEFGH',referralSource:'x'});
 assert.deepEqual(walletIdentityPrepare({...selection,referralCode:null,referralSource:null}),{...selection,referralCode:null,referralSource:null});
 for(const edits of [{referralCode:'bad'},{origin:'https://evil.test'},{referralSource:{}},{extra:true}])assert.throws(()=>walletIdentityPrepare({...selection,...edits}));
 let calls=0;const input={...selection};Object.defineProperty(input,'referralCode',{enumerable:true,get(){calls++;return selection.referralCode;}});assert.throws(()=>walletIdentityPrepare(input));assert.equal(calls,0);
});

test('identity transport accepts exact Root provider views without changing wallet input or URL',()=>{
 for(const kind of['siws','phantom-connect'])for(const code of[null,'FND-ABCDEFGH']){
  const c=createWalletReferralChallenge({...binding,kind,origin,code,inviterWallet:code?inviter:null,source:code?'telegram':null});
  const view=walletReferralSignIn(c),request={...selection,kind,referralCode:code,referralSource:code?'telegram':null};
  const checked=walletIdentityChallenge(view,request);assert.equal(checked,view);
  if(kind==='siws')assert.equal(checked.input,view.input);else assert.equal(checked.appUrl,view.appUrl);
 }
});

test('identity transport rejects legacy downgrade and substituted provider challenge context',()=>{
 for(const kind of['siws','phantom-connect']){
  const request={...selection,kind},c=createWalletReferralChallenge({...binding,kind,origin,code:selection.referralCode,inviterWallet:inviter,source:'telegram'}),view=walletReferralSignIn(c);
  for(const edits of[{origin:'https://evil.test'},{cluster:'mainnet-beta'},{expiresAt:0},{extra:true}])assert.throws(()=>walletIdentityChallenge({...view,...edits},request));
  if(kind==='siws')assert.throws(()=>walletIdentityChallenge({...view,input:{...view.input,statement:'Sign in'}},request));
  else for(const suffix of['','&walletReferralBinding=bad','&walletReferralBinding='+('a'.repeat(64))+'&extra=x'])assert.throws(()=>walletIdentityChallenge({...view,appUrl:origin+'/?walletAuthNonce='+c.nonce+suffix},request));
 }
});

test('identity proof is snapshotted before awaits and rejects accessors or irrelevant signature fields',()=>{
 const proof={challengeId:'a'.repeat(43),kind:'siws',wallet,signedMessage:'YQ==',signature:'a'};
 const copy=walletIdentityProof(proof);proof.wallet=inviter;assert.equal(copy.wallet,wallet);
 let calls=0;const hidden={...copy};Object.defineProperty(hidden,'signature',{enumerable:true,get(){calls++;return 'a';}});assert.throws(()=>walletIdentityProof(hidden));assert.equal(calls,0);
 for(const edits of[{session:'extra'},{signedMessage:'a'.repeat(8193)},{wallet:{}},{kind:'unknown'}])assert.throws(()=>walletIdentityProof({...copy,...edits}));
});

test('identity result projection requires the exact wallet epoch and actual locked choice without raw proof',()=>{
 const value={wallet,financialAdmission:false,walletReferral:{registration:{wallet,code:'FND-ABCDEFGH',createdAt:new Date().toISOString(),generationBinding:binding,walletCommitmentHash:'b'.repeat(64)},attribution:{wallet,inviterWallet:null,inviterCode:null,source:null,capturedAt:new Date().toISOString(),lock:'first-touch',status:'active',lockedNone:true,generationBinding:binding,walletCommitmentHash:'b'.repeat(64)}}};
 assert.deepEqual(walletIdentityResult(value,{wallet,binding}),value);
 for(const changed of[{...value,wallet:inviter},{...value,financialAdmission:true},{...value,proof:{signature:'raw'}}, {...value,walletReferral:{...value.walletReferral,attribution:{...value.walletReferral.attribution,generationBinding:{...binding,generationId:'other'}}}}])assert.throws(()=>walletIdentityResult(changed,{wallet,binding}));
 assert.throws(()=>walletIdentityResult({...value,walletReferral:{...value.walletReferral,attribution:{...value.walletReferral.attribution,lockedNone:false}}},{wallet,binding}));
});

test('session display data uses only the fixed app projection and never invents private proof fields',()=>{
 const value={registration:{wallet,code:'FND-ABCDEFGH',createdAt:new Date().toISOString()},attribution:{wallet,inviterWallet:null,inviterCode:null,capturedAt:new Date().toISOString(),lock:'first-touch',status:'active',lockedNone:true}};
 assert.deepEqual(walletIdentityDisplay(value,wallet),value);
 assert.throws(()=>walletIdentityDisplay({...value,registration:{...value.registration,wallet:inviter}},wallet));
 assert.throws(()=>walletIdentityDisplay({...value,attribution:{...value.attribution,proof:{signature:'private'}}},wallet));
 assert.throws(()=>walletIdentityDisplay({...value,attribution:{...value.attribution,inviterCode:'FND-ABCDEFGH'}},wallet));
});
