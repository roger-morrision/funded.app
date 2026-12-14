import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import bs58 from 'bs58';
import * as manifestApi from '../scripts/devnet-e2e/community-fresh-manifest.mjs';
import {assertFreshGo,openFreshRunner} from '../scripts/devnet-e2e/community-fresh-runner.mjs';
import {deriveAgencyPolicyV3} from '../agency-mint-router-v3.js';
const proposal=()=>manifestApi.createFreshManifest({version:1,scope:'fresh-archived-community-devnet',cluster:'devnet',phase:'proposal',runDirectoryHash:'e'.repeat(64),localRevision:'a'.repeat(40),deployedRevision:'b'.repeat(40),mint:String(Keypair.generate().publicKey),wallet:String(Keypair.generate().publicKey),identity:{source:'private-qa-keygen-v1',mintAbsent:true,walletBalanceLamports:'0'},deposit:{signature:bs58.encode(Buffer.alloc(64,1)),slot:10,afterSlot:9,amountLamports:'5000000000'},claimWindowSeconds:300});
const bootstrap=()=>{const m=proposal();m.completionReadiness={mode:'devnet-single-lifecycle-bootstrap-v1',supersedesProposalHash:'c'.repeat(64),priorDeliveryMeasured:false,priorMigrationCaptureMeasured:false,maximumCompletionBuys:1,maximumMigrations:1,riskTextSha256:manifestApi.digest(manifestApi.FRESH_BOOTSTRAP_RISK_TEXT)};return m;};
test('bootstrap is default-off and exact-stage GO alone cannot authorize even fresh funding',()=>{
 const normal=proposal();assertFreshGo({manifest:normal,stage:'fund',env:{QA_COMMUNITY_FRESH_GO:`${normal.localRevision}:${manifestApi.digest(normal)}:fund`}});
 const m=bootstrap(),env={QA_COMMUNITY_FRESH_GO:`${m.localRevision}:${manifestApi.digest(m)}:fund`};
 assert.throws(()=>assertFreshGo({manifest:m,stage:'fund',env}),/risk/i);
 assert.equal(typeof manifestApi.freshBootstrapRiskToken,'function');
 env.QA_COMMUNITY_BOOTSTRAP_RISK_ACCEPTED=manifestApi.freshBootstrapRiskToken(m);assertFreshGo({manifest:m,stage:'fund',env});
 env.QA_COMMUNITY_BOOTSTRAP_RISK_ACCEPTED+='changed';assert.throws(()=>assertFreshGo({manifest:m,stage:'fund',env}),/risk/i);
});
test('bootstrap declares absence of prior measurements and cannot change caps, repeat count or risk text',()=>{
 assert.equal(typeof manifestApi.assertFreshCompletionReadiness,'function');const m=bootstrap();
 const env={QA_COMMUNITY_BOOTSTRAP_RISK_ACCEPTED:manifestApi.freshBootstrapRiskToken(m)};
 assert.equal(manifestApi.assertFreshCompletionReadiness({manifest:m,env}).status,'unmeasured-bootstrap');
 for(const change of [m=>m.completionReadiness.priorDeliveryMeasured=true,m=>m.completionReadiness.maximumCompletionBuys=2,m=>m.completionReadiness.riskTextSha256='f'.repeat(64),m=>m.claimWindowSeconds=301,m=>m.limits.allInLamports='1200000001',m=>m.completionReadiness.mode='unknown']){const n=structuredClone(m);change(n);assert.throws(()=>manifestApi.assertFreshManifest(n));}
 assert.throws(()=>manifestApi.assertFreshCompletionReadiness({manifest:proposal(),env}),/Measured|readiness/i);
});
test('bootstrap sealing preserves proposal risk authorization and explicitly hashes unmeasured readiness',()=>{
 const m=bootstrap(),signature=bs58.encode(Buffer.alloc(64,2)),launchProof={launch:{mint:m.mint,creator:m.wallet,signature,slot:11,fundingSignature:signature},frozenPolicy:{mint:m.mint,creator:m.wallet,authority:m.authority,address:String(deriveAgencyPolicyV3(m.programId,m.mint).address),claimWindowSeconds:300,rules:{marketCapUsd:[1,2],communityWindowSeconds:300,promotionIntervalSeconds:300,source:'on-chain-snapshot'},sha256:'d'.repeat(64)}};
 assert.equal(typeof manifestApi.freshBootstrapBarrierConfiguration,'function');
 assert.equal(manifestApi.freshBootstrapBarrierConfiguration(m).proposalHash,manifestApi.digest(m));
 assert.equal(manifestApi.freshBootstrapRiskToken(m).split(':')[1],manifestApi.digest(m));
 const sealed=manifestApi.sealFreshManifest({proposal:m,launchProof,archiveReadinessHash:'e'.repeat(64)});assert.equal(sealed.latencyReadinessHash,manifestApi.digest(m.completionReadiness));assert.equal(manifestApi.freshBootstrapRiskToken(sealed),manifestApi.freshBootstrapRiskToken(m));assert.equal(manifestApi.freshBootstrapBarrierConfiguration(sealed).proposalHash,manifestApi.digest(m));
 // The actual frozen PDA is still mandatory; a risk decision cannot seal invented policy.
 launchProof.frozenPolicy.address=m.mint;
 assert.throws(()=>manifestApi.sealFreshManifest({proposal:m,launchProof,archiveReadinessHash:'e'.repeat(64)}));
});
test('bootstrap runner requires the real community execution store before any RPC identity or financial signer access',async()=>{
 const m=bootstrap(),env={QA_COMMUNITY_FRESH_GO:`${m.localRevision}:${manifestApi.digest(m)}:fund`,QA_COMMUNITY_BOOTSTRAP_RISK_ACCEPTED:manifestApi.freshBootstrapRiskToken(m)};let reads=0;
 await assert.rejects(openFreshRunner({manifest:m,stage:'fund',env,connection:{getGenesisHash:async()=>{reads++;return m.genesisHash;}},assertRevision:async()=>{},readDeploymentStatus:async()=>({build:m.deployedRevision})}),/community execution store/i);assert.equal(reads,0);
});
