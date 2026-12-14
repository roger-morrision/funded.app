import test from 'node:test';
import assert from 'node:assert/strict';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {getDevnetGenerationAdmission} from '../../server/devnet-generation-admission.mjs';
import {signTransaction,sendAndConfirmSigned} from '../../server/transaction-signing.mjs';
import {cosignLaunchRouter} from '../../server/launch-router-cosign.mjs';
test('actual selected app admission closes generic sign send and launch cosign without selector env or dependency access',async t=>{
 const f=await devnetCustodyFixture(t);assert.equal(getDevnetGenerationAdmission(),f.appGeneration);assert.equal(process.env.FUNDED_DEVNET_GENERATION_POLICY_FILE,undefined);assert.equal(process.env.FUNDED_DEVNET_GENERATION_PRICE_RESIDENT,undefined);let reads=0;const options={};Object.defineProperty(options,'mode',{get(){reads++;throw Error('OPTIONS READ');}});const signer={};Object.defineProperty(signer,'remoteSign',{get(){reads++;throw Error('SIGNER READ');}});await assert.rejects(signTransaction({},[signer],options),{code:'DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE'});const transaction={};Object.defineProperty(transaction,'recentBlockhash',{get(){reads++;throw Error('LIFETIME READ');}});await assert.rejects(sendAndConfirmSigned({},transaction,[signer]),{code:'DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE'});const launch={};Object.defineProperty(launch,'messageBase64',{get(){reads++;throw Error('MESSAGE READ');}});await assert.rejects(cosignLaunchRouter(launch),{code:'DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE'});assert.equal(reads,0);assert.equal(f.custodyOwner.publicDescriptor().financialAdmission,false);
});
