import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {generationSourceFixture} from '../helpers/devnet-generation-source-fixture.mjs';
import {tradeEventFixture,plainTradeEventFixture} from '../helpers/devnet-generation-trade-event.mjs';
import {launchPreparationRequest,addManagedLaunchEvent} from '../helpers/devnet-generation-launch-event.mjs';
import {requireDevnetGenerationSourceIdentity,requireDevnetGenerationSourcePermit,requireDevnetGenerationLaunchPreparationIdentity} from '../../server/devnet-generation-admission.mjs';
import {createPairLaunchRoutes} from '../../server/routes/pair-launch.mjs';
import {createLaunchRouterCosignRoute} from '../../server/routes/launch-router-cosign.mjs';
import {createTokenMetadataRoutes} from '../../server/routes/devnet-metadata.mjs';
import {devnetMetadataUri,DEVNET_METADATA_ORIGIN} from '../../devnet-metadata.js';
import {createLaunchQuoteRoutes} from '../../server/routes/launch-quotes.mjs';
import {readServiceFees} from '../../server/service-fees.mjs';
import {bondingCurvePda} from '@pump-fun/pump-sdk';
import {PublicKey} from '@solana/web3.js';
import {verifyAppTradeReferralReceipt} from '../../server/app-trade-referral-receipt.mjs';
import {devnetGenerationDigest} from '../../server/devnet-generation-policy.mjs';
import {readFile,writeFile} from 'node:fs/promises';
import {initializeDevnetGeneration} from '../../server/devnet-generation-admission.mjs';
import {createPostgresStore,requirePostgresStoreIdentity,requirePostgresStoreIsolation} from '../../server/postgres-store.mjs';
import {requireGenerationFinancialBoundary} from '../../server/devnet-generation-financial-boundary.mjs';
import {createAppTradeReferralService} from '../../server/app-trade-referral-service.mjs';

test('shared native source fixture uses isolated v3 writer and actual relation-bound first-touch provenance',async t=>{
 const f=await generationSourceFixture(t);assert.equal(f.policy.version,3);assert.equal(requirePostgresStoreIsolation(f.store).component,'custody');const state=await f.store.read();assert.equal(state.referrals.attributions[f.traderWallet].inviterWallet,f.inviterWallet);assert(Object.keys(state.walletAttributionRedemptions).length===2);assert.equal(Object.keys((await f.appStore.read()).walletAttributionRedemptions).length,0);const event=await tradeEventFixture(f);assert.deepEqual(event.quote.upline,[f.inviterWallet]);
});

test('native new trade fee on existing quarantined asset binds one persisted event without launch authority',async t=>{
 const f=await generationSourceFixture(t),event=await tradeEventFixture(f);
 assert.doesNotThrow(()=>f.generation.assertStoreBindings({store:f.rewardStore}));
 assert.equal(typeof f.generation.verifyTradeFeeSource,'function');
 const receipt=await f.generation.verifyTradeFeeSource({quoteId:event.quote.id,signature:event.signature});assert.equal(receipt.finalized,true);
 await f.store.update(state=>{state.appTradeReferralReceipts[event.quote.id]=receipt;f.generation.bindTradeFeeSource(state,{quoteId:event.quote.id,verifiedReceipt:receipt});});
 const source={kind:'app-trade-fee',quoteId:event.quote.id,signature:event.signature},identity=await f.generation.inspectSource({source});
 const scope=requireDevnetGenerationSourceIdentity(identity);assert(Object.isFrozen(scope));assert.deepEqual(Object.keys(scope).sort(),['generation','generationIdentityDigest','nativeSignature','nativeSlot','source','sourceHash'].sort());assert.equal(scope.generation,f.generation);assert.equal(scope.nativeSlot,event.transaction.slot);assert.equal(scope.nativeSignature,event.signature);assert.equal(identity.native.slot,event.transaction.slot);assert.equal(identity.key.kind,'app-trade-fee');assert.equal(Object.keys((await f.store.read()).launches).length,0);
 assert.throws(()=>requireDevnetGenerationSourcePermit(identity),error=>error.status===503);
 assert.throws(()=>f.generation.requireSource({source,operation:'referral-claim',level:1,recipient:event.quote.upline[0]}),/unsupported|Exact custody source fields/);
});
test('persisted native source membership cannot be removed or rewritten by ordinary repository updates',async t=>{
 const f=await generationSourceFixture(t),event=await tradeEventFixture(f);const receipt=await f.generation.verifyTradeFeeSource({quoteId:event.quote.id,signature:event.signature});
 await f.store.update(state=>{state.appTradeReferralReceipts[event.quote.id]=receipt;f.generation.bindTradeFeeSource(state,{quoteId:event.quote.id,verifiedReceipt:receipt});});const key='app-trade-fee:'+event.quote.id,before=(await f.store.read()).devnetGenerationSources[key];
 await assert.rejects(f.store.update(state=>{delete state.devnetGenerationSources[key];}),/immutable|Sealed SQL evidence/i);
 await assert.rejects(f.store.update(state=>{state.devnetGenerationSources[key].native.slot++;}),/immutable|Sealed SQL evidence/i);
 assert.deepEqual((await f.store.read()).devnetGenerationSources[key],before);
});
test('lost acknowledgement after real source COMMIT retains receipt membership but seals the old native owner',async t=>{
 const f=await generationSourceFixture(t),original=pg.Pool.prototype.connect,seen=new WeakSet();let armed=false;
 const wrap=client=>{if(!seen.has(client)){seen.add(client);const query=client.query.bind(client);let write=false;client.query=(...args)=>{if(/^BEGIN/.test(args[0]))write=args[0]==='BEGIN';const result=query(...args);return args[0]==='COMMIT'&&write&&armed?Promise.resolve(result).then(()=>{armed=false;throw Error('SOURCE LOST ACK AFTER REAL COMMIT');}):result;};}return client;};
 pg.Pool.prototype.connect=function(...args){const callback=args.at(-1);return typeof callback==='function'?original.call(this,(error,client,release)=>callback(error,error?client:wrap(client),release)):original.call(this).then(wrap);};
 const reopened=await f.openWriter(),{store,generation}=reopened;
 try{
  await store.health();const event=await tradeEventFixture({...f,generation});const receipt=await generation.verifyTradeFeeSource({quoteId:event.quote.id,signature:event.signature});armed=true;
  await assert.rejects(store.update(state=>{state.appTradeReferralReceipts[event.quote.id]=receipt;generation.bindTradeFeeSource(state,{quoteId:event.quote.id,verifiedReceipt:receipt});}),/SOURCE LOST ACK/);
  assert.throws(()=>requirePostgresStoreIdentity(store),/uncertain/);
  const state=await f.store.read();assert.equal(state.appTradeReferralReceipts[event.quote.id].signature,event.signature);assert.equal(state.devnetGenerationSources['app-trade-fee:'+event.quote.id].native.signature,event.signature);
 }finally{pg.Pool.prototype.connect=original;}
});
test('source transaction rechecks actual durability before COMMIT after native INSERT changed session settings',async t=>{
 const f=await generationSourceFixture(t),original=pg.Pool.prototype.connect,seen=new WeakSet();let armed=false;
 const wrap=client=>{if(!seen.has(client)){seen.add(client);const query=client.query.bind(client);client.query=(...args)=>{const result=query(...args);return typeof args[0]==='string'&&args[0].startsWith('INSERT INTO funded_private.sealed_entities')&&armed?Promise.resolve(result).then(async value=>{armed=false;await query('SET LOCAL synchronous_commit=off');return value;}):result;};}return client;};
 pg.Pool.prototype.connect=function(...args){const callback=args.at(-1);return typeof callback==='function'?original.call(this,(error,client,release)=>callback(error,error?client:wrap(client),release)):original.call(this).then(wrap);};
 const reopened=await f.openWriter(),{store,generation}=reopened;
 try{
  await store.health();const event=await tradeEventFixture({...f,generation});const receipt=await generation.verifyTradeFeeSource({quoteId:event.quote.id,signature:event.signature});armed=true;
  await assert.rejects(store.update(state=>{state.appTradeReferralReceipts[event.quote.id]=receipt;generation.bindTradeFeeSource(state,{quoteId:event.quote.id,verifiedReceipt:receipt});}),/synchronous_commit|durability/);assert.throws(()=>requirePostgresStoreIdentity(store),/uncertain/);
  const state=await f.store.read();assert.equal(state.appTradeReferralReceipts[event.quote.id],undefined);assert.equal(state.devnetGenerationSources['app-trade-fee:'+event.quote.id],undefined);
 }finally{pg.Pool.prototype.connect=original;}
});
test('unpublished mint preparation verifies actual local possession metadata caller and per-source absence before durable identity',async t=>{
 const f=await generationSourceFixture(t),input=await launchPreparationRequest(f),prepared=await f.generation.prepareLaunch(input.request);
 assert.equal(prepared.mint,input.record.mint);assert.equal(prepared.kind,'protected-v3-launch');assert.equal(prepared.metadataStatementHash,input.request.metadataStatementHash);assert.equal(prepared.financialAdmission,false);
 const saved=(await f.store.read()).devnetGenerationLaunchPreparations[input.record.mint];assert.equal(saved.id,prepared.preparationId);assert(saved.absence.slot>=f.policy.generation.baseline.slot);assert.deepEqual(await f.generation.prepareLaunch(input.request),prepared);
 const identity=await f.generation.inspectLaunchPreparation({mint:input.record.mint,preparationId:prepared.preparationId});assert.equal(requireDevnetGenerationLaunchPreparationIdentity(identity).generation,f.generation);assert.deepEqual(requireDevnetGenerationLaunchPreparationIdentity(identity).preparation,saved);assert.throws(()=>requireDevnetGenerationLaunchPreparationIdentity({...identity}),error=>error.status===503);
 assert.throws(()=>requireDevnetGenerationSourcePermit(prepared),error=>error.status===503);
});
test('immutable unpublished preparation cannot be deleted rewritten or replaced with copied JSON',async t=>{
 const f=await generationSourceFixture(t),input=await launchPreparationRequest(f);await f.generation.prepareLaunch(input.request);const mint=input.record.mint,before=(await f.store.read()).devnetGenerationLaunchPreparations[mint];
 await assert.rejects(f.store.update(state=>{delete state.devnetGenerationLaunchPreparations[mint];}),/immutable|Sealed SQL evidence/i);
 await assert.rejects(f.store.update(state=>{state.devnetGenerationLaunchPreparations[mint].absence.slot++;}),/immutable|Sealed SQL evidence/i);
 const other=await launchPreparationRequest(f,{mintSeed:23});await assert.rejects(f.store.update(state=>{state.devnetGenerationLaunchPreparations[other.record.mint]={...before,mint:other.record.mint};}),/native.*insertion/i);
 assert.deepEqual((await f.store.read()).devnetGenerationLaunchPreparations[mint],before);
});
test('managed launch membership binds real signed native creation protected policy and immutable epoch before read-only identity',async t=>{
 const f=await generationSourceFixture(t),input=await launchPreparationRequest(f);await f.generation.prepareLaunch(input.request);const event=await addManagedLaunchEvent(f,input),creation=await f.generation.verifyNativeCreation({mint:input.record.mint,signature:event.signature,expectedKind:'protected-v3-launch'});
 const {policyStatement,...actualClientShape}=event.record;await f.generation.verifyRegistrationPolicy({creation:creation.creation,record:actualClientShape});await f.store.update(async state=>{state.launches[event.record.mint]=event.record;await f.generation.bindRegisteredSource(state,{creation:creation.creation,record:event.record,kind:'protected-v3-launch'});});
 const identity=await f.generation.inspectSource({source:{kind:'protected-v3-launch',mint:input.record.mint}}),scope=requireDevnetGenerationSourceIdentity(identity);assert.equal(scope.generation,f.generation);assert.equal(scope.nativeSignature,event.signature);assert.equal(scope.nativeSlot,event.transaction.slot);assert.match(identity.launchPolicyHash,/^[a-f0-9]{64}$/);assert.throws(()=>requireDevnetGenerationSourcePermit(identity),error=>error.status===503);
 await assert.rejects(requireGenerationFinancialBoundary({generation:f.generation,store:f.store,mint:input.record.mint,operation:'community',intentId:'actual-native-source-still-not-financial',intentHash:'a'.repeat(64),phase:'acquire'}),/unsupported/);
 await assert.rejects(requireGenerationFinancialBoundary({generation:f.generation,store:f.rewardStore,mint:input.record.mint,operation:'community',intentId:'actual-file-still-not-financial',intentHash:'a'.repeat(64),phase:'acquire'}),/unsupported/);
 const old=f.policy.generation.quarantine.managedSourceMints[0],rows=[{mint:old,generationIdentityDigest:identity.binding.generationIdentityDigest},{mint:input.record.mint,label:'only-membership-is-checked'}];assert.deepEqual(await f.generation.filterLaunchRows(rows),[rows[1]]);
 const getTransaction=f.connection.getTransaction;f.connection.getTransaction=async()=>{throw Error('ACTUAL NATIVE RPC GAP');};try{await assert.rejects(f.generation.filterLaunchRows(rows),/ACTUAL NATIVE RPC GAP/);}finally{f.connection.getTransaction=getTransaction;}
});
test('managed native creation refuses absent preparation old event and invalid creator transaction signatures',async t=>{
 const f=await generationSourceFixture(t),input=await launchPreparationRequest(f),event=await addManagedLaunchEvent(f,input);
 await assert.rejects(f.generation.verifyNativeCreation({mint:input.record.mint,signature:event.signature,expectedKind:'protected-v3-launch'}),/preparation/);
 const fresh=await launchPreparationRequest(f,{mintSeed:24});await f.generation.prepareLaunch(fresh.request);const native=await addManagedLaunchEvent(f,fresh,{slot:f.policy.generation.baseline.slot+1});
 await assert.rejects(f.generation.verifyNativeCreation({mint:fresh.record.mint,signature:native.signature,expectedKind:'protected-v3-launch'}),/new finalized/);
 native.transaction.slot=(await f.store.read()).devnetGenerationLaunchPreparations[fresh.record.mint].absence.slot+10;f.clock.slot=native.transaction.slot+100;native.transaction.transaction.message.recentBlockhash=String(input.creator.publicKey);
 await assert.rejects(f.generation.verifyNativeCreation({mint:fresh.record.mint,signature:native.signature,expectedKind:'protected-v3-launch'}),/signature is invalid/);
});
test('managed source rejects copied creation proof forged policy and changed registered immutable terms',async t=>{
 const f=await generationSourceFixture(t),input=await launchPreparationRequest(f);await f.generation.prepareLaunch(input.request);const event=await addManagedLaunchEvent(f,input),checked=await f.generation.verifyNativeCreation({mint:input.record.mint,signature:event.signature,expectedKind:'protected-v3-launch'});
 await assert.rejects(f.generation.verifyRegistrationPolicy({creation:{...checked.creation},record:event.record}),/private native/);
 const forged={...event.record,communityAllocation:4};await assert.rejects(f.generation.verifyRegistrationPolicy({creation:checked.creation,record:forged}),/signed registration/);
 await f.generation.verifyRegistrationPolicy({creation:checked.creation,record:event.record});await f.store.update(state=>{state.launches[event.record.mint]=event.record;f.generation.bindRegisteredSource(state,{creation:checked.creation,record:event.record,kind:'protected-v3-launch'});});
 await f.store.update(state=>{state.launches[event.record.mint].communityAllocation=4;});await assert.rejects(f.generation.inspectSource({source:{kind:'protected-v3-launch',mint:input.record.mint}}),/signed registration/);
});
test('actual generation trade service records only verifier-owned new event membership and readiness never accesses signer',async t=>{
 const f=await generationSourceFixture(t),event=await tradeEventFixture(f);
 const service=createAppTradeReferralService({store:f.store,connection:f.connection,cluster:'devnet',generation:f.generation,referralSigner:()=>{throw Error('SIGNER MUST NOT BE ACCESSED');}});
 assert.equal((await service.readiness()).ready,false);const receipt=await service.record({quoteId:event.quote.id,signature:event.signature});assert.equal(receipt.signature,event.signature);assert((await f.store.read()).devnetGenerationSources['app-trade-fee:'+event.quote.id]);
 assert.equal((await f.generation.inspectSource({source:{kind:'app-trade-fee',quoteId:event.quote.id,signature:event.signature}})).key.kind,'app-trade-fee');
 await assert.rejects(service.claim({wallet:event.quote.levels[0].recipient,quoteId:event.quote.id,level:1}),/unsupported/);
});
test('plain new pair source binds finalized creator mint and quote event without managed vault authority',async t=>{
 const f=await generationSourceFixture(t),input=await launchPreparationRequest(f,{kind:'plain-pair-launch'});await f.generation.prepareLaunch(input.request);const event=await addManagedLaunchEvent(f,input),checked=await f.generation.verifyNativeCreation({mint:input.record.mint,signature:event.signature,expectedKind:'plain-pair-launch'}),record={...checked.proof,quoteSymbol:'SOL'};
 await f.generation.verifyRegistrationPolicy({creation:checked.creation,record});await f.store.update(state=>{state.pairLaunches[record.mint]=record;f.generation.bindRegisteredSource(state,{creation:checked.creation,record,kind:'plain-pair-launch'});});
 const identity=await f.generation.inspectSource({source:{kind:'plain-pair-launch',mint:record.mint}});assert.equal(requireDevnetGenerationSourceIdentity(identity).nativeSignature,event.signature);assert.equal(identity.key.kind,'plain-pair-launch');assert.equal(identity.native.quoteMint,'So11111111111111111111111111111111111111112');assert.equal(identity.launchPolicyHash,undefined);
 assert.throws(()=>f.generation.requireSource({source:{kind:'protected-v3-launch',mint:record.mint},operation:'community'}),/unsupported/);
});
test('actual generation pair route records private native membership while launch status and cosign stay unavailable without custody access',async t=>{
 const f=await generationSourceFixture(t),input=await launchPreparationRequest(f,{kind:'plain-pair-launch'});await f.generation.prepareLaunch(input.request);const event=await addManagedLaunchEvent(f,input);let result,touches=0;
 const respond=(res,status,data)=>{result={status,data};},pair=createPairLaunchRoutes({generation:f.generation,store:f.store,solanaCluster:'devnet',solanaRpcUrl:'unused',pairQuotes:{read:async()=>({quotes:[]})},body:async()=>({mint:input.record.mint,signature:event.signature}),respond,connectionFactory:()=>f.connection});
 await pair({method:'GET'}, {},new URL('http://local/api/pair-launch/status'));assert.equal(result.data.enabled,false);await pair({method:'POST'}, {},new URL('http://local/api/pair-launch/record'));assert.equal(result.status,201);assert((await f.store.read()).devnetGenerationSources['plain-pair-launch:'+input.record.mint]);
 const cosign=createLaunchRouterCosignRoute({generation:f.generation,store:f.store,solanaCluster:'devnet',body:async()=>({mint:input.record.mint,message:'not-authority'}),v3LaunchConfig:()=>{touches++;throw Error('CONFIG TOUCHED');},v3AuthorityKeypair:()=>{touches++;throw Error('SIGNER TOUCHED');},respond});await cosign({method:'POST'}, {},new URL('http://local/api/launch-router-cosign'));assert.equal(result.status,503);assert.equal(touches,0);
});
test('actual generation metadata publishes only after durable native absence and local mint possession preparation',async t=>{
 const f=await generationSourceFixture(t),input=await launchPreparationRequest(f);let body=input.raw,result,published=0;
 const route=createTokenMetadataRoutes({generation:f.generation,store:f.store,solanaCluster:'devnet',solanaRpcUrl:'unused',devnetMetadataOrigin:DEVNET_METADATA_ORIGIN,body:async()=>body,respond:(res,status,data)=>{result={status,data};},connectionFactory:()=>f.connection,
  publish:async({record})=>{published++;assert((await f.store.read()).devnetGenerationLaunchPreparations[input.record.mint]);return record;},verifyPublication:async()=>({uri:devnetMetadataUri(input.record.mint,DEVNET_METADATA_ORIGIN)})});
 await assert.rejects(route({method:'POST'}, {},new URL('http://local/api/token-metadata')),/mint\/caller\/kind|invalid/);assert.equal(published,0);assert.equal(await f.store.readMetadata(input.record.mint),null);
 body={...input.raw,generationMintIntent:input.intent};await route({method:'POST'}, {},new URL('http://local/api/token-metadata'));assert.equal(result.status,201);assert.equal(published,1);assert.equal((await f.store.read()).devnetGenerationLaunchPreparations[input.record.mint].intentHash.length,64);
});
test('new launch quotes retain stable generation provenance through actual PostgreSQL JSON readback without granting a source',async t=>{
 const f=await generationSourceFixture(t),input=await launchPreparationRequest(f),fees=await readServiceFees(f.store);let result;
 const route=createLaunchQuoteRoutes({generation:f.generation,store:f.store,solanaCluster:'devnet',env:{CORS_ORIGIN:'https://app.test',FUNDED_SERVICE_FEE_RECIPIENT:f.policy.generation.deployment.authority},clientKey:()=> 'native-fixture',id:()=> 'generation-launch-fee-quote',body:async()=>({payer:input.record.creatorWallet,expectedHash:fees.hash}),respond:(res,status,data)=>{result={status,data};}});
 await route({method:'POST',headers:{origin:'https://app.test'}}, {},new URL('http://local/api/launch-service-quote'));assert.equal(result.status,201);await f.generation.assertQuoteBinding(result.data);assert.equal(result.data.generationBinding.generationId,f.policy.generation.generationId);assert.equal(Object.keys((await f.store.read()).devnetGenerationSources).length,0);assert.throws(()=>requireDevnetGenerationSourcePermit(result.data),error=>error.status===503);
 await assert.rejects(f.generation.assertQuoteBinding({...result.data,generationBinding:{...result.data.generationBinding,generationIdentityDigest:'0'.repeat(64)}}),/differs/);
});
test('preparation refuses a prior per-source account and forged local mint possession before any persisted preparation',async t=>{
 const f=await generationSourceFixture(t),input=await launchPreparationRequest(f),curve=String(bondingCurvePda(new PublicKey(input.record.mint)));f.accounts.set(curve,{data:Buffer.alloc(1)});
 await assert.rejects(f.generation.prepareLaunch(input.request),/not absent/);assert.equal((await f.store.read()).devnetGenerationLaunchPreparations[input.record.mint],undefined);f.accounts.delete(curve);
 await assert.rejects(f.generation.prepareLaunch({...input.request,mintIntentSignature:Buffer.alloc(64).toString('base64')}),/possession signature/);assert.equal((await f.store.read()).devnetGenerationLaunchPreparations[input.record.mint],undefined);
});
test('trade event at or before baseline and unbound original quote cannot become source membership',async t=>{
 const f=await generationSourceFixture(t),event=await tradeEventFixture(f);
 for(const slot of [f.policy.generation.baseline.slot,f.policy.generation.baseline.slot-1]){event.transaction.slot=slot;await assert.rejects(f.generation.verifyTradeFeeSource({quoteId:event.quote.id,signature:event.signature}),/old, missing/);}
 await assert.rejects(f.store.update(state=>{delete state.appTradeReferralQuotes[event.quote.id].generationBinding;}),/Immutable original trade quote|Sealed SQL evidence/);
 const raw=plainTradeEventFixture(f,{id:'unbound-observation'}),legacy={...raw.quote};delete legacy.generationBinding;delete legacy.createdUnderRuntimeReleaseDigest;await f.store.update(state=>{state.appTradeReferralQuotes[legacy.id]=legacy;});await assert.rejects(f.generation.verifyTradeFeeSource({quoteId:legacy.id,signature:raw.signature}),/unbound generation/);assert.deepEqual((await f.store.read()).devnetGenerationSources,{});
});
test('actual generation current-release check refuses effective runtime configuration changes after initialization',async t=>{
 const f=await generationSourceFixture(t);f.env.FUNDED_BUILD_ID='9'.repeat(40);await assert.rejects(f.generation.assertReleaseCurrent(),/effective build\/configuration/);
});
test('ordinary JSON insertion of a native-verified receipt and source cannot replace the exact owned native producer transaction',async t=>{
 const f=await generationSourceFixture(t),event=await tradeEventFixture(f),receipt=await verifyAppTradeReferralReceipt({connection:f.connection,quote:event.quote,signature:event.signature});
 const source={version:1,key:{kind:'app-trade-fee',quoteId:event.quote.id,signature:event.signature},binding:event.quote.generationBinding,native:{signature:event.signature,slot:receipt.slot,blockTime:receipt.blockTime},quoteHash:devnetGenerationDigest(event.quote),receiptHash:devnetGenerationDigest(receipt),createdUnderRuntimeReleaseDigest:event.quote.createdUnderRuntimeReleaseDigest};source.sourceHash=devnetGenerationDigest(source);
 await assert.rejects(f.store.update(state=>{state.appTradeReferralQuotes[event.quote.id]=event.quote;state.appTradeReferralReceipts[event.quote.id]=structuredClone(receipt);state.devnetGenerationSources['app-trade-fee:'+event.quote.id]=structuredClone(source);}),/native.*producer|private.*provenance/i);
 assert.equal((await f.store.read()).devnetGenerationSources['app-trade-fee:'+event.quote.id],undefined);
});
test('copied generation labels cannot create or retroactively adopt an original trade fee quote',async t=>{
 const f=await generationSourceFixture(t),event=plainTradeEventFixture(f);
 await assert.rejects(f.store.update(state=>{state.appTradeReferralQuotes[event.quote.id]=structuredClone(event.quote);}),/private.*quote.*producer|original.*quote.*provenance/i);
 const legacy={...event.quote};delete legacy.generationBinding;delete legacy.createdUnderRuntimeReleaseDigest;
 // Old unbound observations can remain historical; they cannot gain this epoch.
 await f.store.update(state=>{state.appTradeReferralQuotes[event.quote.id]=legacy;});
 await assert.rejects(f.store.update(state=>{Object.assign(state.appTradeReferralQuotes[event.quote.id],event.quote);}),/immutable|adopt|provenance|Sealed SQL evidence/i);
});
test('native source producer cannot replay copied output outside its exact owned PostgreSQL transaction',async t=>{
 const f=await generationSourceFixture(t),event=await tradeEventFixture(f),receipt=await f.generation.verifyTradeFeeSource({quoteId:event.quote.id,signature:event.signature});let captured;
 await assert.rejects(f.store.update(state=>{state.appTradeReferralReceipts[event.quote.id]=receipt;f.generation.bindTradeFeeSource(state,{quoteId:event.quote.id,verifiedReceipt:receipt});captured=state.devnetGenerationSources['app-trade-fee:'+event.quote.id];throw Error('ROLL BACK ORIGINAL PRODUCER');}),/ROLL BACK ORIGINAL/);
 await assert.rejects(f.store.update(state=>{state.appTradeReferralReceipts[event.quote.id]=receipt;state.devnetGenerationSources['app-trade-fee:'+event.quote.id]=captured;}),/private native producer provenance/);
 await assert.rejects(f.store.update(state=>{state.appTradeReferralReceipts[event.quote.id]=receipt;f.generation.bindTradeFeeSource(state,{quoteId:event.quote.id,verifiedReceipt:receipt});state.devnetGenerationSources['app-trade-fee:'+event.quote.id]=structuredClone(state.devnetGenerationSources['app-trade-fee:'+event.quote.id]);}),/private native producer provenance/);
 const {store:other}=await f.openWriter();await assert.rejects(other.update(state=>{state.appTradeReferralReceipts[event.quote.id]=receipt;f.generation.bindTradeFeeSource(state,{quoteId:event.quote.id,verifiedReceipt:receipt});}),/owned PostgreSQL generation producer transaction/);
 await f.store.update(state=>{state.appTradeReferralReceipts[event.quote.id]=receipt;f.generation.bindTradeFeeSource(state,{quoteId:event.quote.id,verifiedReceipt:receipt});});assert((await f.generation.inspectSource({source:{kind:'app-trade-fee',quoteId:event.quote.id,signature:event.signature}})).sourceHash);
});
test('original readonly fee quote and producer membership survive compatible release and actual store reopen',async t=>{
 const f=await generationSourceFixture(t),event=await tradeEventFixture(f),original=structuredClone(event.quote),next=await f.nextRelease();await assert.rejects(f.generation.assertReleaseCurrent(),/superseded/);
 const receipt=await next.generation.verifyTradeFeeSource({quoteId:event.quote.id,signature:event.signature});await next.store.update(state=>{state.appTradeReferralReceipts[event.quote.id]=receipt;next.generation.bindTradeFeeSource(state,{quoteId:event.quote.id,verifiedReceipt:receipt});});
 await f.store.close();const reopened=await next.openWriter(),{store,generation}=reopened;assert.deepEqual((await store.read()).appTradeReferralQuotes[event.quote.id],original);const identity=await generation.inspectSource({source:{kind:'app-trade-fee',quoteId:event.quote.id,signature:event.signature}});assert.equal(identity.createdUnderRuntimeReleaseDigest,original.createdUnderRuntimeReleaseDigest);assert.equal(requireDevnetGenerationSourceIdentity(identity).generation,generation);assert.throws(()=>requireDevnetGenerationSourcePermit(identity),error=>error.status===503);
});
test('fixed readonly quote producer rejects caller destinations copied labels and changed actual fee policy without custody access',async t=>{
 const f=await generationSourceFixture(t),input={trader:String(new PublicKey((await tradeEventFixture(f)).quote.trader)),mint:f.policy.generation.quarantine.managedSourceMints[0],side:'buy',quoteDecimals:9,quoteAmountRaw:'1000000000'},service=createAppTradeReferralService({store:f.store,connection:f.connection,cluster:'devnet',generation:f.generation,referralSigner:()=>assert.fail('No custody getter during readonly quote production')});
 const quote=await service.quote(input);assert.equal(quote.treasury,f.policy.generation.appTradeFees.treasury);assert.equal(quote.referralVault,f.policy.generation.appTradeFees.referralVault);assert.equal(quote.feeRaw,'10000000');assert.equal((await service.readiness()).ready,false);
 for(const patch of [{treasury:quote.trader},{referralVault:quote.trader},{generationBinding:quote.generationBinding},{nativePreparationSlot:quote.nativePreparationSlot}])await assert.rejects(service.quote({...input,...patch}),/schema/);
 for(const quoteAmountRaw of [1000000000,1000000000n,'01','18446744073709551616'])await assert.rejects(service.quote({...input,quoteAmountRaw}),/exact amount/);
 await f.store.update(state=>{state.adminSettings.protocolFeePolicy.revision++;});await assert.rejects(service.quote(input),/published fee policy differs/);
});
test('source quote original and native membership persist across actual PostgreSQL server restart',async t=>{
 const path='/tmp/pgsocket/generation-source-restart-digest.json';
 if(process.env.DEVNET_GENERATION_RESTART_PROBE==='after'){
  const reader=new pg.Pool({connectionString:'postgresql://isolation_provisioner@localhost/funded_generation_isolation_test?host=%2Ftmp%2Fpgsocket'});t.after(()=>reader.end());const {id,digest,databaseName,serverIdentitySha256}=JSON.parse(await readFile(path,'utf8')),identity=(await reader.query('SELECT current_database() AS database,(SELECT system_identifier::text FROM pg_catalog.pg_control_system()) AS server')).rows[0];assert.equal(identity.database,databaseName);assert.equal(devnetGenerationDigest(Buffer.from(identity.server)),serverIdentitySha256);const rows=(await reader.query('SELECT bucket,entity_key,payload FROM funded_private.sealed_entities WHERE entity_key=ANY($1::text[])',[[id,'app-trade-fee:'+id]])).rows,record=bucket=>rows.find(row=>row.bucket===bucket)?.payload;assert.equal(devnetGenerationDigest({quote:record('appTradeReferralQuotes'),receipt:record('appTradeReferralReceipts'),source:record('devnetGenerationSources')}),digest);return;
 }
 assert.equal(process.env.DEVNET_GENERATION_RESTART_PROBE,'before');const f=await generationSourceFixture(t),event=await tradeEventFixture(f),receipt=await f.generation.verifyTradeFeeSource({quoteId:event.quote.id,signature:event.signature});await f.store.update(state=>{state.appTradeReferralReceipts[event.quote.id]=receipt;f.generation.bindTradeFeeSource(state,{quoteId:event.quote.id,verifiedReceipt:receipt});});const state=await f.store.read();await writeFile(path,JSON.stringify({id:event.quote.id,databaseName:f.policy.generation.storage.databaseName,serverIdentitySha256:f.policy.generation.storage.databaseServerIdentitySha256,digest:devnetGenerationDigest({quote:state.appTradeReferralQuotes[event.quote.id],receipt:state.appTradeReferralReceipts[event.quote.id],source:state.devnetGenerationSources['app-trade-fee:'+event.quote.id]})}));
});
