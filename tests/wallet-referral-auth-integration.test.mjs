import test from 'node:test';
import assert from 'node:assert/strict';
import {createReferralAuth} from '../server/referral-auth.mjs';
import {createReferralIdentityRoutes} from '../server/routes/referral-identity.mjs';
import {createCombinedWalletAuth} from '../server/combined-wallet-auth.mjs';

test('selected identity auth without its actual client fails closed before legacy challenge or session storage',async()=>{
 let writes=0;const store={authPut(){writes++;throw Error('Legacy storage called');},authRead(){writes++;},authTake(){writes++;}};
 const auth=createReferralAuth(store,{requireWalletReferralIdentity:true});
 assert.equal(auth.requiresWalletReferralIdentity(),true);
 await assert.rejects(auth.prepareCombined('siws','https://funded.vip','devnet',{referralCode:null,referralSource:null}),/identity client/i);
 await assert.rejects(auth.verifyCombined({challengeId:'a'.repeat(43),kind:'siws'},'https://funded.vip','devnet'),/identity client/i);
 assert.equal(writes,0);
});

test('a supplied fake identity client cannot replace the existing private session issuer',()=>{
 let reads=0;const client={prepare(){reads++;},redeem(){reads++;}};
 assert.throws(()=>createCombinedWalletAuth({},()=>assert.fail('Session issuer'),{walletReferralClient:client}),/actual.*identity client/i);
 assert.equal(reads,0);
});

test('selected identity routes refuse legacy sign-in and session-only graph writes without invoking storage',async()=>{
 let calls=0;const routes=createReferralIdentityRoutes({referralAuth:{requiresWalletReferralIdentity:()=>true},respond:(res,status,data)=>Object.assign(res,{status,data}),body(){calls++;},store:{read(){calls++;},update(){calls++;}}});
 for(const kind of['session','registration','attribution'])for(const phase of['prepare','verify']){
  const res={};assert.equal(await routes({method:'POST'},res,new URL(`https://funded.vip/api/referrals/${kind}/${phase}`),'test'),true);assert.equal(res.status,503);
 }
 assert.equal(calls,0);
});

test('selected identity mode never reuses an unbound legacy session while its actual client is unavailable',async()=>{
 const session={wallet:'legacy-wallet',expiresAt:Date.now()+60000};
 const auth=createReferralAuth({authRead:async()=>session},{requireWalletReferralIdentity:true});
 assert.equal(await auth.session('a'.repeat(43)),null);
 const legacy=createReferralAuth({authRead:async()=>session});assert.equal(await legacy.session('a'.repeat(43)),session);
});
