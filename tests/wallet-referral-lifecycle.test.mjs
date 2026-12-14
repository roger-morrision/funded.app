import test from 'node:test';
import assert from 'node:assert/strict';
import {processLifecycle} from '../server/process-lifecycle.mjs';
import {createWalletReferralIdentityRepository} from '../server/postgres/wallet-referral-identities.mjs';

test('sealed process roots reject a direct identity repository call before owner or storage dependencies',async()=>{
 let dependencies=0;
 const repository=createWalletReferralIdentityRepository({pool:{connect:async()=>assert.fail('Connection after seal')},ensureReady:async()=>{dependencies++;throw Error('Storage dependency after seal');},assertOwned(){dependencies++;},assertIsolation:async()=>{dependencies++;}});
 processLifecycle.sealRoots(['operation']);
 await assert.rejects(repository.prepare({binding:{generationId:'test',generationIdentityDigest:'a'.repeat(64)},kind:'siws',origin:'https://funded.vip',referralCode:null,referralSource:null}),{code:'PROCESS_ADMISSION_CLOSED'});
 assert.equal(dependencies,0);repository.stop();await repository.drain();
});
