import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {walletReferralState,cacheWalletReferralState} from '../src/features/referrals/signin-state.js';
const key=n=>bs58.encode(nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(n)).publicKey),wallet=key(81),inviter=key(82);
const valid=()=>({authenticated:true,wallet,walletReferral:{registration:{wallet,code:'FND-AAAAAAAA',createdAt:new Date().toISOString()},attribution:{wallet,inviterWallet:inviter,inviterCode:'FND-BBBBBBBB',source:'telegram',capturedAt:new Date().toISOString(),lock:'first-touch',status:'active',lockedNone:false}}});

test('only matching authenticated wallet and actual locked referral choice become UI cache data',()=>{
 const data=valid(),state=walletReferralState(data,wallet);assert.equal(state.registration.code,'FND-AAAAAAAA');assert.equal(state.attribution.code,'FND-BBBBBBBB');
 for(const changed of[{...data,authenticated:false},{...data,wallet:inviter},{...data,walletReferral:{...data.walletReferral,registration:{...data.walletReferral.registration,wallet:inviter}}}, {...data,walletReferral:{...data.walletReferral,attribution:{...data.walletReferral.attribution,wallet:inviter}}}, {...data,walletReferral:{...data.walletReferral,attribution:{...data.walletReferral.attribution,inviterCode:'FND-AAAAAAAA'}}}])assert.equal(walletReferralState(changed,wallet),null);
});

test('explicit locked-none is accepted without marking a pending local invite as verified',()=>{
 const data=valid();Object.assign(data.walletReferral.attribution,{inviterWallet:null,inviterCode:null,source:null,lockedNone:true});
 assert.equal(walletReferralState(data,wallet).attribution,null);
 data.walletReferral.attribution.inviterCode='FND-BBBBBBBB';assert.equal(walletReferralState(data,wallet),null);
});

test('cache projection rejects getters and never retains raw proof or epoch grant fields',()=>{
 let reads=0;const data=valid();Object.defineProperty(data.walletReferral.registration,'code',{enumerable:true,get(){reads++;return'FND-AAAAAAAA';}});assert.equal(walletReferralState(data,wallet),null);assert.equal(reads,0);
 const conversion=valid();conversion.walletReferral.registration.code={toString(){reads++;return'FND-AAAAAAAA';}};assert.equal(walletReferralState(conversion,wallet),null);assert.equal(reads,0);
 const clean=walletReferralState({...valid(),rawProof:'private',walletIdentityEpoch:{financialAdmission:true}},wallet);assert.equal(JSON.stringify(clean).includes('rawProof'),false);assert.equal(JSON.stringify(clean).includes('financialAdmission'),false);
});

test('verified response caches actual registration and reconciles first touch without another request',t=>{
 const globals={localStorage:globalThis.localStorage,window:globalThis.window,document:globalThis.document},saved=new Map();
 t.after(()=>{for(const[key,value]of Object.entries(globals)){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}});
 globalThis.localStorage={getItem:key=>saved.get(key)||null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key)};globalThis.window={location:{protocol:'https:'}};globalThis.document={cookie:''};
 saved.set('attribution',JSON.stringify({wallet,code:'FND-CCCCCCCC',source:'x'}));
 const state={APP_REFERRAL_KEY:'attribution',REFERRAL_SERVER_KEY_PREFIX:'server.',updateReferralLink(){}};
 assert.equal(cacheWalletReferralState(state,valid(),wallet),true);
 assert.equal(JSON.parse(saved.get('server.'+wallet)).code,'FND-AAAAAAAA');assert.equal(saved.get('funded.app.referral.code.'+wallet),'FND-AAAAAAAA');
 const actual=JSON.parse(saved.get('attribution'));assert.equal(actual.wallet,wallet);assert.equal(actual.code,'FND-BBBBBBBB');assert.equal(actual.serverVerified,true);
 const none=valid();Object.assign(none.walletReferral.attribution,{inviterWallet:null,inviterCode:null,source:null,lockedNone:true});assert.equal(cacheWalletReferralState(state,none,wallet),true);assert.equal(saved.has('attribution'),false);
});
