import test from 'node:test';
import assert from 'node:assert/strict';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {createFeeRouterService} from '../../server/fee-router-service.mjs';

test('selected actual app composes public fee configuration without legacy signer construction',async t=>{
 const f=await devnetCustodyFixture(t,{selectedAppReferences:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:'http://127.0.0.1:9011/',FUNDED_SIGNER_TOKEN_FILE:'/run/monetary-token'}});
 const service=createFeeRouterService({store:f.appStore,generation:f.appGeneration,env:f.appEnv,solanaCluster:'devnet',solanaRpcUrl:'http://127.0.0.1:9012/',fundedTokenMint:'',devnetTestMode:false});
 for(const name of ['keeperKeypair','referralPayoutKeypair','routerAuthorityKeypair','v3AuthorityKeypair'])assert.equal(service[name](),null);
 const config=await service.launchPolicyConfig();assert.equal(config.cluster,'devnet');
 assert.throws(()=>service.collectPumpCreatorFees({get mint(){assert.fail('Unsupported legacy collection must refuse before inputs.');}}),/owned custody/i);
 assert.throws(()=>createFeeRouterService({store:f.appStore,generation:f.generation,env:f.appEnv,solanaCluster:'devnet'}),/actual app/i);
 assert.throws(()=>createFeeRouterService({store:f.writerStore,generation:f.appGeneration,env:f.appEnv,solanaCluster:'devnet'}),/actual isolated app/i);
});
