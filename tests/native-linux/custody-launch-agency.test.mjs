// Disposable PostgreSQL, actual pinned program bytes and synthetic finalized events.
import test from 'node:test';
import bs58 from 'bs58';
import assert from 'node:assert/strict';
import {custodyLaunchBootstrapFixture} from '../helpers/custody-launch-bootstrap-fixture.mjs';
import {buildCustodyStandardTransaction} from '../../src/features/launch/custody-standard-build.js';
import {launchPreparationRequest} from '../helpers/devnet-generation-launch-event.mjs';
import {DEVNET_METADATA_ORIGIN,devnetLaunchMetadataUri} from '../../devnet-metadata.js';
import {reserveLaunchSymbol} from '../../server/launch-protections.mjs';
import {createStandardLaunchIntake} from '../../server/custody-launch-intake.mjs';
import {createLaunchRegistrationRoutes} from '../../server/routes/launch-registration.mjs';
import {createCustodyLaunchWallet} from '../../server/custody-launch-wallet.mjs';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';
import {custodySourcePhysicalFixture,mountLaunchFixtureAuthority} from '../helpers/custody-source-physical-fixture.mjs';
import {createCustodyPreparedExecution} from '../../server/custody-prepared-execution.mjs';
import {addStandardAgencyEvent} from '../helpers/custody-launch-agency-event.mjs';
import {createLaunchSetupProducer} from '../../server/devnet-generation-launch-setup.mjs';
import {createCustodyPreparationProducer} from '../../server/custody-preparation-producer.mjs';
import {requireDevnetGenerationAdmission} from '../../server/devnet-generation-admission.mjs';
import {verifyRewardVaultSetupEligibility,requireRewardVaultSetupEligibility} from '../../server/custody-launch-setup-eligibility.mjs';
import {deriveAgencyConfigV3} from '../../agency-mint-router-v3.js';

function unsigned(f){
 const tx=decodeCustodyWire(f.request.transactionBase64).transaction;
 for(const signature of tx.signatures)signature.fill(0);
 return {...f.request,transactionBase64:Buffer.from(tx.serialize()).toString('base64'),registration:structuredClone(f.registration)};
}
async function fixture(t){
 const f=await custodyLaunchBootstrapFixture(t,{agency:true}),wallet=createCustodyLaunchWallet({custodyResident:f.custodyOwner});
 t.after(async()=>{wallet.stop();await wallet.drain();});return {...f,wallet};
}
test('Standard agency launch reviews the two-signer initializer and archives exact creator and mint consent',async t=>{
 const f=await fixture(t),input=unsigned(f),{capture,preparation}=await f.wallet.prepare(input);
 assert.deepEqual(preparation.walletSigners,[f.registration.creatorWallet,f.registration.mint]);
 assert.equal(preparation.unsignedTransactionBase64,input.transactionBase64);
 const archived=await f.wallet.submitWallet({capture,walletTransactionBase64:f.request.transactionBase64});
 assert.equal(archived.status,'wallet-archived');
 await assert.rejects(f.wallet.submitStandard({mint:f.registration.mint,preparationId:preparation.preparationId}),/private Standard intake/);
 const consent=await f.wallet.verifyConsent({preparationId:preparation.preparationId,policySignature:f.request.registration.policySignature});
 assert.equal(consent.financialAdmission,false);assert.equal(consent.platformEconomicsApproved,false);
 assert.deepEqual(consent.canonicalPolicy.marketingAgency,f.registration.marketingAgency);
});
test('Standard agency review rejects altered agent selection, revision, allocation and native config before capture',async t=>{
 const f=await fixture(t);
 for(const change of [
  r=>r.marketingAgency.selectedAgents.pop(),r=>r.marketingAgency.selectedAgents.unshift('x-promotion'),r=>r.marketingAgency.configRevision='43',
  r=>{r.pumpFeeRoute.protocolSplit.agencyPercent--;r.pumpFeeRoute.protocolSplit.operationsPercent++;},
 ]){
  const input=unsigned(f);change(input.registration);
  await assert.rejects(f.wallet.prepare(input),/agency/i);
 }
 const account=f.accounts.get(String(deriveAgencyConfigV3(f.registration.pumpFeeRoute.programId).address));
 for(const offset of [36,68,101]){
  account.data[offset]^=1;await assert.rejects(f.wallet.prepare(unsigned(f)),/agency/i);account.data[offset]^=1;
 }
 await f.wallet.prepare(unsigned(f));
});
test('Finalized Standard agency original alone permits the separate authority-only reward vault preparation',async t=>{
 const f=await fixture(t),{capture}=await f.wallet.prepare(unsigned(f));
 await f.wallet.submitWallet({capture,walletTransactionBase64:f.request.transactionBase64});
 const {policyData,registration}=await addStandardAgencyEvent(f);
 const setupProducer=createLaunchSetupProducer({custodyResident:f.custodyOwner}),producer=createCustodyPreparationProducer({custodyResident:f.custodyOwner});
 t.after(async()=>{producer.stop();setupProducer.stop();await producer.drain();await setupProducer.drain();});
 const {setupId,mint}=await setupProducer.recordNativeCreation(registration),pins={context:requireDevnetGenerationAdmission(f.generation).context,mint,setupId};
 const facts=requireRewardVaultSetupEligibility(await verifyRewardVaultSetupEligibility(pins),pins);
 assert.equal(facts.feeReceipt.signature,registration.signature);assert.equal(facts.registrationComplete,false);
 for(const offset of [342,647]){
  policyData[offset]^=1;await assert.rejects(verifyRewardVaultSetupEligibility(pins),/agency/i);policyData[offset]^=1;
 }
 const {meta}=f.transactions.get(registration.signature);
 meta.postBalances[0]--;await assert.rejects(verifyRewardVaultSetupEligibility(pins),/debit/i);meta.postBalances[0]++;
 const [original]=meta.loadedAddresses.readonly;meta.loadedAddresses.readonly[0]=f.input.mint.publicKey;
 await assert.rejects(verifyRewardVaultSetupEligibility(pins),/lookup/i);meta.loadedAddresses.readonly[0]=original;
 const first=await producer.prepare({kind:'reward-vault',inputs:{mint}});
 const resolved=await producer.resolveForReservation({preparationId:first.preparationId});
 assert.equal(resolved.request.sources[0].sourceHash,setupId);
 assert.deepEqual(decodeCustodyWire(resolved.request.transactionBase64).requiredSigners,[registration.registration.pumpFeeRoute.initialAuthority]);
 assert.equal(first.financialAdmission,false);assert.deepEqual(first.walletSigners,[]);
 await assert.rejects(f.generation.inspectSource({source:{kind:'protected-v3-launch',mint}}),/membership.*unavailable/i);
});
test('Finalized Standard agency setup cannot replace the retained two-signature wallet archive with RPC alone',async t=>{
 const f=await fixture(t);await f.wallet.prepare(unsigned(f));
 const {registration}=await addStandardAgencyEvent(f),producer=createLaunchSetupProducer({custodyResident:f.custodyOwner});
 t.after(async()=>{producer.stop();await producer.drain();});
 await assert.rejects(producer.recordNativeCreation(registration),/retained.*wallet|wallet.*archive/i);
});
test('Standard intake consumes one private wallet send across races and restart then recovers only its original',async t=>{
 const f=await custodyLaunchBootstrapFixture(t,{agency:true,residentReferences:{FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE:(await mountLaunchFixtureAuthority(t)).keyFile}});
 const open=()=>{const service=createStandardLaunchIntake({custodyResident:f.custodyOwner});t.after(async()=>{service.stop();await service.drain();});return service;};
 f.connection.getSignatureStatuses=async()=>({context:{slot:f.clock.slot+1},value:[null]});
 const first=open(),target={mint:f.registration.mint},config=await first.request('config',{});
 assert.equal(config.ready,true);assert.equal(config.reserve.lookupTable,String(f.table.key));
 const balance=f.connection.getBalanceAndContext;
 f.connection.getBalanceAndContext=async()=>({context:{slot:f.clock.slot+1},value:3000000000});
 await assert.rejects(first.request('config',{}),/floor/i);f.connection.getBalanceAndContext=balance;
 const prepared=await first.request('prepare',unsigned(f)),scope={...target,preparationId:prepared.preparationId};
 assert.equal((await first.request('recover',scope)).status,'prepared');
 await assert.rejects(first.request('submit',scope));
 const archived=await first.request('archive',{...scope,walletTransactionBase64:f.request.transactionBase64});
 assert.equal(archived.status,'wallet-archived');assert(!JSON.stringify(archived).includes(f.request.transactionBase64));
 assert.equal(prepared.economics.networkFeeLamports,'10000');
 const ticker=f.input.record.symbol,lease=(await f.store.read()).launchSymbolReservations[ticker];
 await f.store.update(state=>{state.launchSymbolReservations[ticker].reservedAt++;});
 await assert.rejects(first.request('submit',scope),/ticker/i);
 await f.store.update(state=>{state.launchSymbolReservations[ticker]=lease;});
 const simulate=f.connection.simulateTransaction;
 f.connection.simulateTransaction=async(...args)=>{const result=await simulate(...args);result.value.accounts[0].lamports--;return result;};
 await assert.rejects(first.request('submit',scope),/debit|economics/i);
 assert.equal((await first.request('recover',scope)).status,'wallet-archived');
 f.connection.simulateTransaction=simulate;
 let sends=0;
 f.connection.sendRawTransaction=async(bytes,settings)=>{assert.equal(++sends,1);assert.equal(Buffer.from(bytes).toString('base64'),f.request.transactionBase64);assert.equal(settings.maxRetries,0);throw Error('Lost response.');};
 const second=open();await Promise.all([first.request('submit',scope),second.request('submit',scope)]);
 assert.equal(sends,1);assert.equal((await second.request('recover',scope)).status,'uncertain');
 assert.equal((await second.request('submit',scope)).status,'uncertain');assert.equal(sends,1);
 await addStandardAgencyEvent(f);
 const final=await second.request('recover',scope);assert.equal(final.status,'finalized');assert.equal(final.signature,f.request.registration.signature);
 const setup=await second.request('setup',{...scope,policySignature:f.request.registration.policySignature});
 assert.equal(setup.stage,'native-created-setup-pending');assert.equal(setup.mint,target.mint);assert.equal(sends,1);
});
test('Expired unsigned Standard preparation releases only its unchanged unregistered ticker after finalized absence',async t=>{
 const f=await fixture(t),mint=f.registration.mint,symbol=f.input.record.symbol;
 const lease={mint,creatorWallet:f.registration.creatorWallet,reservedAt:Date.now(),expiresAt:Date.now()+1800000,holdUntil:Date.now()+1800000};
 const setLease=value=>f.store.update(state=>{state.launchSymbolReservations[symbol]=value;});
 const readLease=async()=> (await f.store.read()).launchSymbolReservations[symbol];
 await f.store.update(state=>{delete state.launchSymbolReservations[symbol];});
 await assert.rejects(f.wallet.prepare(unsigned(f)),/ticker/i);
 await setLease(lease);
 const {preparation}=await f.wallet.prepare(unsigned(f)),scope={mint,preparationId:preparation.preparationId};
 assert.equal((await f.wallet.prepare(unsigned(f))).preparation.preparationId,scope.preparationId);
 assert.equal((await f.wallet.recoverStandard(scope)).status,'prepared');
 f.connection.isBlockhashValid=async()=>({context:{slot:f.clock.slot+1},value:false});
 assert.equal((await f.wallet.recoverStandard(scope)).status,'prepared');
 f.connection.getBlockHeight=async()=>2001;
 f.accounts.set(mint,{lamports:1});
 assert.equal((await f.wallet.recoverStandard(scope)).status,'prepared');
 f.accounts.delete(mint);
 assert.deepEqual(await readLease(),lease);
 const expired=await f.wallet.recoverStandard(scope);
 assert.equal(expired.status,'expired-unsigned');assert.equal(expired.signature,null);assert.equal(await readLease(),undefined);
 const newer={...lease,reservedAt:lease.reservedAt+1};await setLease(newer);
 assert.equal((await f.wallet.recoverStandard(scope)).status,'expired-unsigned');assert.deepEqual(await readLease(),newer);
 const archived=await f.wallet.submitWallet({...scope,walletTransactionBase64:f.request.transactionBase64});
 assert.equal(archived.status,'recovery-only');
 assert.equal((await f.wallet.recoverStandard(scope)).status,'wallet-archived');
 await assert.rejects(f.wallet.submitStandard(scope),/expired/i);
 assert.deepEqual(await readLease(),newer);
});
test('Competing Standard launches share one durable authority capacity hold through restart and uncertain send',async t=>{
 const f=await custodyLaunchBootstrapFixture(t,{agency:true,residentReferences:{FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE:(await mountLaunchFixtureAuthority(t)).keyFile}});
 f.connection.getBalanceAndContext=async()=>({context:{slot:f.clock.slot+1},value:3000006000});
 f.connection.getSignatureStatuses=async()=>({context:{slot:f.clock.slot+1},value:[null]});
 const open=()=>{const s=createStandardLaunchIntake({custodyResident:f.custodyOwner});t.after(async()=>{s.stop();await s.drain();});return s;};
 const service=open(),config=await service.request('config',{}),targets=[];
 for(const mintSeed of [22,23]){
  const launch=await launchPreparationRequest(f,{mintSeed,...(mintSeed===22?{}:{symbol:'GEN2'})}),mint=launch.record.mint,metadata=await f.generation.prepareLaunch(launch.request);
  await f.store.writeMetadata({...launch.record,metadataOrigin:DEVNET_METADATA_ORIGIN},null,null);
  await reserveLaunchSymbol({store:f.store,record:launch.record,mintExists:async value=>f.accounts.has(value)});
  const quote=await service.request('quote',{mint});
  const built=await buildCustodyStandardTransaction({connection:f.connection,session:{address:launch.record.creatorWallet},mint:launch.mint,
   input:{supply:1000000000,decimals:6,communityAllocation:3,name:launch.record.name,symbol:launch.record.symbol,feeShares:f.registration.feeDistribution.creatorDirected.shares},
   config,metadata:{uri:devnetLaunchMetadataUri(mint)},quote,reviewedCost:{buyMaximum:'10000000000'}});
  const input={mint,preparationId:metadata.preparationId,serviceQuoteId:quote.id,lastValidBlockHeight:built.lastValidBlockHeight,registration:built.registration,transactionBase64:Buffer.from(built.transaction.serialize()).toString('base64')};
  const prepared=await service.request('prepare',input),scope={mint,preparationId:prepared.preparationId};
  built.transaction.sign([launch.creator,launch.mint]);
  await service.request('archive',{...scope,walletTransactionBase64:Buffer.from(built.transaction.serialize()).toString('base64')});targets.push(scope);
 }
 let original,sends=0,arrivals=0,unblock;const barrier=new Promise(resolve=>{unblock=resolve;}),simulate=f.connection.simulateTransaction;
 f.connection.simulateTransaction=async(...args)=>{
  if(++arrivals===2)unblock();
  if(arrivals<=2)await barrier;
  return simulate(...args);
 };
 f.connection.sendRawTransaction=async bytes=>{sends++;original=decodeCustodyWire(Buffer.from(bytes).toString('base64')).transaction;throw Error('No acknowledgement.');};
 const result=await Promise.allSettled(targets.map(target=>service.request('submit',target)));
 assert.equal(sends,1);assert.equal(result.filter(r=>r.status==='rejected'&&/floor/i.test(r.reason.message)).length,1);
 const restarted=open(),status=await Promise.all(targets.map(target=>restarted.request('recover',target)));
 assert.deepEqual(status.map(r=>r.status).sort(),['uncertain','wallet-archived']);
 await assert.rejects(restarted.request('config',{}),/floor/i);
 const claims=await f.control.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='custodyPreparations' AND payload->>'kind'='standard-v3-launch-send'");
 assert.equal(claims.rows.length,1);assert.equal(claims.rows[0].payload.maximumAuthorityDebitLamports,'6000');
 const target=targets.find(t=>t.mint===claims.rows[0].payload.mint),err={InstructionError:[1,'Custom']},slot=f.clock.slot+1;
 const preBalances=Array(original.message.staticAccountKeys.length+original.message.addressTableLookups.reduce((n,t)=>n+t.writableIndexes.length+t.readonlyIndexes.length,0)).fill(1000000);
 const meta={err,fee:10000,preBalances,postBalances:[...preBalances],preTokenBalances:[],postTokenBalances:[]};
 meta.postBalances[0]-=10000;meta.postBalances[1]--;
 const tx={slot,transaction:{message:original.message,signatures:original.signatures.map(s=>bs58.encode(s))},meta};
 f.connection.getSignatureStatuses=async()=>({context:{slot},value:[{slot,confirmationStatus:'finalized',err}]});
 f.connection.getTransaction=async()=>tx;
 await assert.rejects(restarted.request('recover',target),/fee-only/i);
 await assert.rejects(restarted.request('config',{}),/floor/i);
 meta.postBalances[1]++;
 assert.equal((await restarted.request('recover',target)).status,'failed');
 assert.equal((await restarted.request('config',{})).ready,true);
 assert.equal((await restarted.request('submit',target)).status,'failed');assert.equal(sends,1);
});
test('Standard launch publishes one source only after its exact vault terminal and finalized atomic reserve',async t=>{
 const f=await custodySourcePhysicalFixture(t,{agency:true}),service=await createCustodyPreparedExecution({custodyResident:f.custodyOwner});
 t.after(async()=>{service.stop();await service.drain();});
 const target={schemaVersion:1,preparationId:f.preparation.preparationId},mint=f.registration.mint;
 let sends=0;
 f.connection.sendRawTransaction=async bytes=>{
  assert.equal(++sends,1);return f.landVault(Buffer.from(bytes).toString('base64')).signature;
 };
 await service.execute(target);assert.equal(sends,1);
 assert.equal((await f.store.read()).launches[mint],undefined);
 const token=f.accounts.get(String(f.reserve.destination));token.data.writeBigUInt64LE(0n,64);
 await assert.rejects(service.recover(target),/reserve/i);
 assert.equal((await f.store.read()).launches[mint],undefined);
 token.data.writeBigUInt64LE(BigInt(f.reserve.amount),64);
 const terminal=await service.recover(target);assert.equal(terminal.terminalOutcome,'succeeded');
 const saved=(await f.store.read()).launches[mint];
 assert.equal(saved.signature,f.registration.signature);assert.equal(saved.communityReserve.fundingSignature,saved.signature);
 assert.equal(saved.launchServiceFee.quoteId,f.quote.id);assert.deepEqual(saved.marketingAgency,f.registration.registration.marketingAgency);
 const source=await f.appGeneration.inspectSource({source:{kind:'protected-v3-launch',mint}});
 assert.equal(source.native.signature,saved.signature);assert.equal(source.launchPolicyHash,f.saved.row.quote.nativeSource.setup.launchPolicyHash);
 let reply,body=structuredClone(f.registration.registration);
 const register=createLaunchRegistrationRoutes({store:f.appStore,automaticRewardStore:f.rewardStore,generation:f.appGeneration,solanaCluster:'devnet',env:f.appEnv,
  body:async()=>body,respond:(_,status,data)=>{reply={status,data};},v3LaunchConfig:async()=>assert.fail('Registration may not require new launch readiness.'),
  v3AuthorityKeypair:()=>assert.fail('Registration may not access the signer.')});
 await register({method:'POST'},{},new URL('https://funded.vip/api/launches'));
 assert.equal(reply.status,200);assert.deepEqual(reply.data,saved);
 body.policySignature=body.signature;await register({method:'POST'},{},new URL('https://funded.vip/api/launches'));assert.equal(reply.status,409);
 await service.recover(target);assert.deepEqual((await f.store.read()).launches[mint],saved);assert.equal(sends,1);
});
