import test from 'node:test';import assert from 'node:assert/strict';
import {generationBoundaryFixture} from './helpers/devnet-generation-boundary-fixture.mjs';
import {executeDeveloperRelease} from '../server/developer-release-journal.mjs';
import {createDeveloperAutoRelease} from '../server/developer-auto-release.mjs';
import {deferredBoundarySigningFixture,selectUnavailableGeneration} from './helpers/devnet-generation-boundary-fixture.mjs';
test('direct developer release refuses copied source admission before acquiring or preparing its old mint',async()=>{
 const f=generationBoundaryFixture(),intent={cluster:'devnet',mint:f.mint,programId:f.programId,approvedHash:f.approvedHash,payer:String(f.authority.publicKey),amount:'1'};
 await assert.rejects(executeDeveloperRelease({...f,intent}),/generation|admission/i);assert.deepEqual(f.effects,{writes:0,prepare:0,sign:0,send:0,post:0});assert.deepEqual(f.state,{});
});
test('developer worker source selection refuses old candidates before loading custody or preparing a release',async()=>{
 const f=generationBoundaryFixture();f.state.launches={[f.mint]:{mint:f.mint,onchainVerified:true,cluster:'devnet',creatorWallet:String(f.keys.wallet.publicKey),developerTokenLock:{verified:true,amount:'1',programId:f.programId}}};let custody=0;
 const worker=createDeveloperAutoRelease({...f,solanaCluster:'devnet',env:{FUNDED_DEVELOPER_AUTO_RELEASE_ENABLED:'true'},v3AuthorityKeypair:()=>{custody++;return f.authority;},configReader:f.prepare,execute:f.prepare,logger:{error(){}}});
 const result=await worker.tick();assert.equal(custody,0);assert.equal(f.effects.prepare,0);assert.match(result.failures[0].reason,/generation|admission/i);worker.stop();await worker.drain();
});
test('late developer full original archives before newly required generation admission refuses transport',async t=>{
 const f=deferredBoundarySigningFixture(),intent={cluster:'devnet',mint:f.mint,programId:f.programId,approvedHash:f.approvedHash,payer:String(f.authority.publicKey),amount:'1'},key=`${f.programId}:${f.mint}`;
 const pending=executeDeveloperRelease({...f,intent});await f.started;selectUnavailableGeneration(t);f.advance();f.release();
 await assert.rejects(pending,/generation|policy|admission/i);assert(f.state.developerTokenReleases[key].signedTransaction);assert.equal(f.effects.sign,1);assert.equal(f.effects.send,0);
});
