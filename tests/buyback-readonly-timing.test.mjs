import test from 'node:test';import assert from 'node:assert/strict';
import * as timing from '../scripts/devnet-e2e/buyback-readonly-timing.mjs';
const {validateTimingInput}=timing;
import {PROGRAM_ID,PROGRAM_DATA_SHA256} from '../scripts/devnet-e2e/config.mjs';
import {Keypair,Transaction} from '@solana/web3.js';import bs58 from 'bs58';
import {getPumpProgram,creatorVaultPda} from '@pump-fun/pump-sdk';import {NATIVE_MINT,TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {deriveMintRouterV3} from '../mint-router-v3.js';
const build='a'.repeat(40),funder='47W7HSNkRYeTax4FeeVeDnFK747BCzhtFzeBSz9zgyhc',source='3cmdgKnkNTXaA8AuLD7SsqzBSF2mrRCZdnKziYw1YLu2UbeJPoj6fHgbKjCFfW9p5RerswSczJmRae8rXYLmu2nu';
const env={SOLANA_CLUSTER:'devnet',FUNDED_BUILD_ID:build,FUNDED_V3_FEE_ROUTER_PROGRAM_ID:PROGRAM_ID,FUNDED_V3_PROGRAM_DATA_SHA256:PROGRAM_DATA_SHA256};
test('read-only timing refuses missing genuine provenance and any changed build or network before dependency access',()=>{
 const input={build,funder,source,keeper:'3nA4cRAKSXBupbRQ9gcktV7VkDL1E2Wn48VpjXMkp7Bm',qaArtifact:'existing-public-proof.json'};assert.equal(validateTimingInput(input,env).build,build);
 for(const bad of [{...input,qaArtifact:undefined},{...input,keeper:undefined},{...input,source:'new-source'},{...input,build:'b'.repeat(40)}])assert.throws(()=>validateTimingInput(bad,env));
 assert.throws(()=>validateTimingInput(input,{...env,SOLANA_CLUSTER:'mainnet-beta'}));
 assert.throws(()=>validateTimingInput(input,{...env,FUNDED_V3_PROGRAM_DATA_SHA256:'b'.repeat(64)}));
});
test('reviewed public keeper requires an authentic finalized source payer and rejects configured conflict or forged source before financial calls',async()=>{
 assert.equal(typeof timing.verifyReviewedKeeperWitness,'function');
 const payer=Keypair.fromSeed(new Uint8Array(32).fill(5)),mint='Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6',router=deriveMintRouterV3(PROGRAM_ID,mint).address;
 const ix=await getPumpProgram(null).methods.collectCreatorFeeV2().accountsPartial({creator:router,quoteMint:NATIVE_MINT,quoteTokenProgram:TOKEN_PROGRAM_ID,creatorVault:creatorVaultPda(router)}).instruction();
 const signed=new Transaction({feePayer:payer.publicKey,recentBlockhash:Keypair.fromSeed(new Uint8Array(32).fill(6)).publicKey.toBase58()}).add(ix);signed.sign(payer);
 const signature=bs58.encode(signed.signature),message=signed.compileMessage(),pre=message.accountKeys.map(()=>100000),post=[...pre];post[message.accountKeys.findIndex(k=>k.equals(router))]+=100;
 const transaction={slot:10,meta:{err:null,preBalances:pre,postBalances:post},transaction:{message,signatures:[signature]}};
 let reads=0,financial=0;const connection={getTransaction:async()=>{reads++;return transaction;},getSignatureStatuses:async()=>({value:[{slot:10,err:null,confirmationStatus:'finalized'}]}),simulateTransaction:async()=>{financial++;throw Error('No financial simulation during role admission.');}};
 const args={connection,keeper:payer.publicKey.toBase58(),source:signature,mint,expectedLamports:100,publicSignerKeys:''};
 const result=await timing.verifyReviewedKeeperWitness(args);assert.equal(result.basis,'operator-pinned-with-finalized-source-witness');assert.equal(result.configuredPublicRole,false);
 const corroborated=await timing.verifyReviewedKeeperWitness({...args,publicSignerKeys:'keeper='+args.keeper});assert.equal(corroborated.configuredPublicRole,true);
 await assert.rejects(timing.verifyReviewedKeeperWitness({...args,source:bs58.encode(Buffer.alloc(64,8))}),/signature/);
 await assert.rejects(timing.verifyReviewedKeeperWitness({...args,mint:Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey.toBase58()}),/program\/mint/);
 await assert.rejects(timing.verifyReviewedKeeperWitness({...args,keeper:Keypair.fromSeed(new Uint8Array(32).fill(7)).publicKey.toBase58()}),/payer/);
 const before=reads;await assert.rejects(timing.verifyReviewedKeeperWitness({...args,publicSignerKeys:'keeper='+Keypair.fromSeed(new Uint8Array(32).fill(7)).publicKey.toBase58()}),/configured public keeper/);assert.equal(reads,before);
 message.recentBlockhash=Keypair.fromSeed(new Uint8Array(32).fill(8)).publicKey.toBase58();
 await assert.rejects(timing.verifyReviewedKeeperWitness(args),/signature/);assert.equal(financial,0);
});
test('spent-source timing records the actual unsigned failure without certifying fresh-source readiness',async()=>{
 assert.equal(typeof timing.captureUnsignedTimingCheck,'function');
 const error=Error('Actual RPC simulation: insufficient buyback vault funds.');
 const simulation={error:{InstructionError:[4,'InsufficientFunds']},logs:['Program failed: insufficient funds']};
 const observed=await timing.captureUnsignedTimingCheck(async()=>{throw error;},()=>simulation);
 assert.equal(observed.status,'failed');assert.equal(observed.reason,error.message);assert.deepEqual(observed.simulation,simulation);
 assert.equal(observed.freshSourceReadiness,false);
 const success=await timing.captureUnsignedTimingCheck(async()=>({feeLamports:'10000'}),()=>({error:null}));
 assert.equal(success.status,'passed-historical-template');assert.equal(success.freshSourceReadiness,false);
});
test('cost stage timing retains its actual start and completion instead of refreshing old evidence at audit end',async()=>{
 assert.equal(typeof timing.measureAuditStage,'function');let now=1000000;const stages=[],events=[];
 const result=await timing.measureAuditStage('fresh-collection-cost-guard',async()=>{await Promise.resolve();now+=31000;return{feeLamports:'5000'};},
  {now:()=>now,monotonic:()=>now,stages,emit:row=>events.push(row)});
 assert.equal(result.feeLamports,'5000');assert.deepEqual(stages,[{stage:'fresh-collection-cost-guard',startedAt:'1970-01-01T00:16:40.000Z',checkedAt:'1970-01-01T00:17:11.000Z',elapsedMs:31000}]);
 assert.equal(events[0].startedAt,'1970-01-01T00:16:40.000Z');assert.equal(events[1].checkedAt,'1970-01-01T00:17:11.000Z');
});
