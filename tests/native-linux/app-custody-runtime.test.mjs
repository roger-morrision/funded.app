import test from 'node:test';
import assert from 'node:assert/strict';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {createDevWalletRoutes} from '../../server/routes/dev-wallet.mjs';
import {createV3LaunchConfig} from '../../server/v3-launch-config.mjs';

test('actual selected app composition without identity exposes no public custody actions or legacy wallet access',async t=>{
 const {createAppCustodyRuntime}=await import('../../server/app-custody-runtime.mjs');
 const f=await devnetCustodyFixture(t,{selectedAppReferences:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:'http://127.0.0.1:9011/',FUNDED_SIGNER_TOKEN_FILE:'/run/not-opened/token'}});let calls=0;
 const readConfig=createV3LaunchConfig({solanaCluster:'devnet',env:f.appEnv,store:f.appStore,generationAdmission:f.appGeneration,
  v3AuthorityKeypair(){calls++;assert.fail('Selected app may not access legacy authority.');}});
 const config=await readConfig();
 assert.equal(config.ready,false);assert.deepEqual(config.generationAdmission,f.appGeneration.publicDescriptor());assert.equal(calls,0);
 const runtime=createAppCustodyRuntime({store:f.appStore,generation:f.appGeneration,walletReferralClient:null,referralAuth:null,body(){calls++;assert.fail('No public identity route.');},respond(){calls++;assert.fail('No public identity route.');}});
 for(const action of ['prepare','execute','recover'])assert.equal(runtime.publicPost('/api/custody/reward-vault/'+action),false);
 assert.equal(await runtime.handle({method:'POST'},{},new URL('/api/custody/reward-vault/prepare','https://richpad.fun')),false);assert.equal(calls,0);
 const options={respond:(_res,status)=>assert.equal(status,503)};for(const key of ['devMode','devWalletKeypair','body'])Object.defineProperty(options,key,{enumerable:true,get(){calls++;assert.fail('Selected wallet dependency accessed.');}});
 const response={writeHead(status){assert.equal(status,503);},end(value){assert.equal(JSON.parse(value).code,'DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE');}};
 const legacy=createDevWalletRoutes(options);assert.equal(await legacy({method:'POST'},response,new URL('/api/dev-wallet/sign-message','https://richpad.fun')),true);assert.equal(calls,0);
 runtime.stop();await runtime.drain();
});
