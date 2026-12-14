import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {v3ReferralUpline} from '../server/v3-referral-entitlement.mjs';
const key=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey),at=1800000000000;
const row=(wallet,inviterWallet,extra={})=>({wallet,inviterWallet,lock:'first-touch',capturedAt:new Date(at-1000).toISOString(),...extra});
test('explicit sealed locked-none first touch terminates an otherwise valid referral upline',()=>{
 const attributions={[key(1)]:row(key(1),key(2)),[key(2)]:row(key(2),null,{inviterCode:null,lockedNone:true})};
 assert.deepEqual(v3ReferralUpline({creatorWallet:key(1),attributions,qualifiedAtMs:at}),[key(2)]);
 assert.deepEqual(v3ReferralUpline({creatorWallet:key(2),attributions,qualifiedAtMs:at}),[]);
});
test('malformed locked-none declarations and non-null parent or cycle retain refusal',()=>{
 for(const extra of [{lockedNone:false},{lockedNone:true,inviterCode:'unexpected'},{lockedNone:true,inviterWallet:'malformed'}])assert.throws(()=>v3ReferralUpline({creatorWallet:key(1),attributions:{[key(1)]:row(key(1),null,extra)},qualifiedAtMs:at}));
 assert.throws(()=>v3ReferralUpline({creatorWallet:key(1),attributions:{[key(1)]:row(key(1),key(2)),[key(2)]:row(key(2),key(1))},qualifiedAtMs:at}),/cycle/);
});
