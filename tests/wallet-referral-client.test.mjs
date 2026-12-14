import test from 'node:test';
import assert from 'node:assert/strict';
import {createWalletReferralClient,requireWalletReferralClient} from '../server/wallet-referral-client.mjs';
import {createWalletReferralResidentHttp} from '../server/wallet-referral-http.mjs';
import {readWalletIdentityToken} from '../server/wallet-referral-token.mjs';

test('identity client and HTTP service refuse caller stores and cloned owners before callbacks or references',()=>{
 let calls=0;const forged={read(){calls++;},assertCurrent(){calls++;},publicDescriptor(){calls++;},prepare(){calls++;},redeem(){calls++;}};
 assert.throws(()=>createWalletReferralClient({store:forged,generation:forged}),/actual owned|PostgreSQL/i);
 assert.throws(()=>requireWalletReferralClient(forged),/actual.*identity client/i);
 assert.throws(()=>createWalletReferralResidentHttp({custodyResident:forged}),/actual private isolated/i);
 for(const factory of[createWalletReferralClient,createWalletReferralResidentHttp]){const input={};Object.defineProperty(input,'store',{enumerable:true,get(){calls++;return forged;}});assert.throws(()=>factory(input));}
 assert.equal(calls,0);
});

test('identity authentication never falls back to monetary signer token references',()=>{
 let reads=0;const env={};Object.defineProperty(env,'FUNDED_SIGNER_TOKEN_FILE',{enumerable:true,get(){reads++;return '/unopened/monetary-token';}});
 assert.throws(()=>readWalletIdentityToken(env),/identity token reference/i);assert.equal(reads,0);
});
