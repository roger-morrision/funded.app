import test from 'node:test';
import assert from 'node:assert/strict';
import {SystemProgram,VersionedTransaction,Keypair} from '@solana/web3.js';
import {GLOBAL_PDA} from '@pump-fun/pump-sdk';
import {custodyLaunchBootstrapFixture} from '../helpers/custody-launch-bootstrap-fixture.mjs';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';
import {buildProtectedMintRouterV3InitializeInstruction} from '../../mint-router-v3.js';
import {buildFeeDistributionPolicy} from '../../distribution-policy.js';
import {PROTOCOL_FEE_SPLIT} from '../../config/protocol-fee-split.js';
import {requireOwnedLaunchServiceQuoteRepository} from '../../server/postgres-store.mjs';
import {requireLaunchServiceQuoteSnapshot,requireLaunchServiceQuoteCommit} from '../../server/postgres/launch-service-quotes.mjs';
const api=await import('../../server/custody-launch-creator-policy.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
async function fixture(t){assert.equal(typeof api.createCustodyLaunchCreatorPolicy,'function');const f=await custodyLaunchBootstrapFixture(t),producer=api.createCustodyLaunchCreatorPolicy({custodyResident:f.custodyOwner});t.after(async()=>{producer.stop();await producer.drain();});return{...f,producer};}
test('actual primary precreation policy proves exact signed protected creation reserve and private fee without writes or permission',async t=>{
 const f=await fixture(t),before=await f.store.read(),proof=await f.producer.verify(f.request),pins={custodyResident:f.custodyOwner,mint:f.request.mint,preparationId:f.request.preparationId,messageHash:decodeCustodyWire(f.request.transactionBase64).messageHash},facts=api.requireCustodyLaunchCreatorPolicy(proof,pins);
 assert.equal(facts.financialAdmission,false);assert.equal(facts.platformEconomicsApproved,false);assert.equal(facts.signature,f.request.registration.signature);assert.equal(facts.reserveTokens,'30000000');assert.equal(facts.serviceQuoteId,f.quote.id);assert.deepEqual(await f.store.read(),before);
 assert.throws(()=>api.requireCustodyLaunchCreatorPolicy(structuredClone(proof),pins),/actual|proof/i);assert.throws(()=>api.requireCustodyLaunchCreatorPolicy(proof,{...pins,custodyResident:f.resident}),/actual|custody|owner/i);assert.throws(()=>api.requireCustodyLaunchCreatorPolicy(proof,{...pins,messageHash:'0'.repeat(64)}),/differs/i);
 assert.throws(()=>api.createCustodyLaunchCreatorPolicy({custodyResident:f.appGeneration}),/actual|custody/i);await assert.rejects(f.app.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='launchSetupServiceQuotes'"),/permission/i);
 assert.throws(()=>f.generation.requireRouterInitialization({mint:f.request.mint,messageBase64:'',preparationId:f.request.preparationId}),{code:'DEVNET_GENERATION_ADAPTER_UNSUPPORTED'});
 const repository=requireOwnedLaunchServiceQuoteRepository(f.store),receipt=await repository.read({quoteId:f.quote.id,generationId:f.policy.generation.generationId,generationIdentityDigest:f.generation.publicDescriptor().generationIdentityDigest}),clock=requireLaunchServiceQuoteSnapshot(receipt.receipt,repository);assert.deepEqual(requireLaunchServiceQuoteCommit(receipt.receipt,repository),f.quote);assert.deepEqual(clock.row,f.quote);assert(clock.databaseNow>=Date.parse(f.quote.createdAt));assert.throws(()=>requireLaunchServiceQuoteSnapshot({},repository),/actual/i);
});
test('schema-valid creator proposed splits remain unapproved and copied input cannot alter an in-flight consent review',async t=>{
 const f=await fixture(t),shares={creatorWalletPercent:60,holderAirdropPercent:20,solClaimPercent:0},split={...PROTOCOL_FEE_SPLIT,operationsPercent:41,buybackPercent:24},record=structuredClone(f.registration);record.feeDistribution=buildFeeDistributionPolicy(shares,{fundedSplit:split});record.pumpFeeRoute.protocolSplit=split;
 const init=buildProtectedMintRouterV3InitializeInstruction({programId:f.policy.generation.deployment.programId,mint:f.request.mint,creator:f.input.creator.publicKey,authority:f.policy.generation.deployment.authority,split,shares}).instruction,request=f.makeRequest([init,...f.instructions.slice(1)],record),pending=f.producer.verify(request);request.registration.communityAllocation=50;
 const proof=await pending,facts=api.requireCustodyLaunchCreatorPolicy(proof,{custodyResident:f.custodyOwner,mint:f.request.mint,preparationId:f.request.preparationId,messageHash:decodeCustodyWire(request.transactionBase64).messageHash});assert.equal(facts.canonicalPolicy.protocolSplit.operationsPercent,41);assert.equal(facts.canonicalPolicy.creatorWalletPercent,60);assert.equal(facts.platformEconomicsApproved,false);
});
test('bootstrap policy refuses changed signatures terms targets extra instructions and standalone initialization',async t=>{
 const f=await fixture(t);
 for(const change of [r=>{r.registration.communityAllocation=4;},r=>{r.registration.policySignature=r.registration.signature;},r=>{r.registration.signature='x';},r=>{r.registration.launchServiceFee.amountLamports='0';},r=>{r.registration.developerLockSeconds=43200;},r=>{r.registration.xUserId='12';}]){const r=structuredClone(f.request);change(r);await assert.rejects(f.producer.verify(r));}
 const tx=VersionedTransaction.deserialize(Buffer.from(f.request.transactionBase64,'base64'));tx.signatures[tx.message.staticAccountKeys.findIndex(k=>String(k)===f.request.mint)]=new Uint8Array(64);await assert.rejects(f.producer.verify({...f.request,transactionBase64:Buffer.from(tx.serialize()).toString('base64')}),/mint|contribution|signature/i);
 const authoritySigned=VersionedTransaction.deserialize(Buffer.from(f.request.transactionBase64,'base64'));authoritySigned.sign([Keypair.fromSeed(new Uint8Array(32).fill(12))]);await assert.rejects(f.producer.verify({...f.request,transactionBase64:Buffer.from(authoritySigned.serialize()).toString('base64')}),/authority|contribution/i);
 const changed=f.instructions.map(ix=>({...ix,keys:ix.keys.map(k=>({...k})),data:Buffer.from(ix.data)}));changed[0].keys[5].pubkey=Keypair.fromSeed(new Uint8Array(32).fill(84)).publicKey;await assert.rejects(f.producer.verify(f.makeRequest(changed)),/message|canonical|instruction/i);
 await assert.rejects(f.producer.verify(f.makeRequest([f.instructions[0]])),/message|canonical|instruction/i);
 await assert.rejects(f.producer.verify(f.makeRequest([...f.instructions,SystemProgram.transfer({fromPubkey:f.input.creator.publicKey,toPubkey:Keypair.fromSeed(new Uint8Array(32).fill(85)).publicKey,lamports:1})])),/message|canonical|instruction/i);
});
test('bootstrap policy requires fresh native absence program lifetime and exact private quote',async t=>{
 const f=await fixture(t);await assert.rejects(f.producer.verify({...f.request,preparationId:'foreign'}),/preparation/i);await assert.rejects(f.producer.verify({...f.request,serviceQuoteId:'launch_service_1_0123456789abcdef'}),/quote/i);
 f.accounts.set(f.request.mint,{owner:SystemProgram.programId,executable:false,data:Buffer.alloc(0),lamports:1});await assert.rejects(f.producer.verify(f.request),/absen|existing/i);f.accounts.delete(f.request.mint);
 const original=f.connection.isBlockhashValid;f.connection.isBlockhashValid=async()=>({context:{slot:f.clock.slot+1},value:false});await assert.rejects(f.producer.verify(f.request),/lifetime|blockhash/i);f.connection.isBlockhashValid=original;
 const data=[...f.accounts.values()].find(a=>a.data?.length>45&&a.data.readUInt32LE(0)===3);data.data[data.data.length-1]^=1;await assert.rejects(f.producer.verify(f.request),/ProgramData|program|hash/i);
});
test('creator consent rejects native account drift after awaits and stopped roots remain permission-free',async t=>{
 const f=await fixture(t),height=f.connection.getBlockHeight;f.connection.getBlockHeight=async(...args)=>{f.accounts.set(f.request.mint,{owner:SystemProgram.programId,executable:false,data:Buffer.alloc(0),lamports:1});return height(...args);};await assert.rejects(f.producer.verify(f.request),/absence/i);f.accounts.delete(f.request.mint);f.connection.getBlockHeight=height;
 const globalData=f.accounts.get(String(GLOBAL_PDA)).data;f.connection.getBlockHeight=async(...args)=>{globalData[globalData.length-1]^=1;return height(...args);};await assert.rejects(f.producer.verify(f.request),/Global.*changed/i);globalData[globalData.length-1]^=1;f.connection.getBlockHeight=height;
 let reads=0;const r=structuredClone(f.request);Object.defineProperty(r.registration,'policySignature',{enumerable:true,get(){reads++;throw Error('getter');}});await assert.rejects(f.producer.verify(r),/accessor/i);assert.equal(reads,0);
 const proof=await f.producer.verify(f.request);f.producer.stop();await assert.rejects(f.producer.verify(f.request),/stopped/i);assert.throws(()=>api.requireCustodyLaunchCreatorPolicy(proof,{custodyResident:f.custodyOwner,mint:f.request.mint,preparationId:f.request.preparationId,messageHash:decodeCustodyWire(f.request.transactionBase64).messageHash}),/stopped/i);
});
