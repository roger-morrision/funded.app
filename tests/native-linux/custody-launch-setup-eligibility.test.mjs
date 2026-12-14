import test from 'node:test';
import assert from 'node:assert/strict';
import {custodyLaunchSetupFixture} from '../helpers/custody-launch-setup-fixture.mjs';
import {verifyRewardVaultSetupEligibility,requireRewardVaultSetupEligibility} from '../../server/custody-launch-setup-eligibility.mjs';
import {requireDevnetGenerationAdmission} from '../../server/devnet-generation-admission.mjs';
const native=await import('../../server/custody-native-launch-setup-adapter.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
test('actual private approved fee and signed atomic SDK creation admit standard vault setup only',async t=>{
 const f=await custodyLaunchSetupFixture(t),pins={context:f.context,mint:f.request.sources[0].mint,setupId:f.setup.setupId},cap=await verifyRewardVaultSetupEligibility(pins),facts=requireRewardVaultSetupEligibility(cap,pins);
 assert.equal(facts.feeReceipt.amountLamports,'20000000');assert.equal(facts.feeReceipt.signature,f.event.signature);assert.equal(facts.registrationComplete,false);assert.equal(facts.financialAdmission,false);
 assert.throws(()=>requireRewardVaultSetupEligibility(structuredClone(cap),pins),/actual private/i);
 await assert.rejects(verifyRewardVaultSetupEligibility({...pins,context:requireDevnetGenerationAdmission(f.appGeneration).context}),/primary writer|actual private/i);
 await assert.rejects(verifyRewardVaultSetupEligibility({...pins,context:{...f.context,store:f.appStore}}),/owner differs/i);
 assert.equal(typeof native.verifyCustodyLaunchSetupQuote,'function');const quoted=await native.verifyCustodyLaunchSetupQuote({context:f.context,request:f.request,wire:f.wire});assert.equal(quoted.quote.maximumWalletDebitLamports,'0');assert.equal(quoted.quote.maximumAuthorityDebitLamports,'6000');assert.equal(quoted.quote.phase,'vault');
 await assert.rejects(f.generation.inspectSource({source:{kind:'protected-v3-launch',mint:pins.mint}}),/membership.*unavailable/i);
 assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='launchSetupServiceQuotes'")).rows[0].n,1);await assert.rejects(f.app.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='launchSetupServiceQuotes'"),/permission/i);assert(!Object.hasOwn(await f.appStore.read(),'launchSetupServiceQuotes'));
});
test('creator-signed lower fees never substitute for private approved economics',async t=>{
 const f=await custodyLaunchSetupFixture(t,{claimChange:record=>record.launchServiceFee.amountLamports='1'});await assert.rejects(verifyRewardVaultSetupEligibility({context:f.context,mint:f.request.sources[0].mint,setupId:f.setup.setupId}),/signed service fee differs/i);
});
test('private quote inspection preserves DB window and rejects stopped/caller quote inputs',async t=>{
 const f=await custodyLaunchSetupFixture(t),quote=await f.quoteProducer.inspect({quoteId:f.quote.id});assert.deepEqual(quote,f.quote);assert.equal(Date.parse(quote.expiresAt)-Date.parse(quote.createdAt),600000);assert.match(quote.id,/^launch_service_\d+_[a-f0-9]{16}$/);
 await assert.rejects(f.quoteProducer.issue({mint:f.request.sources[0].mint,payer:f.input.record.creatorWallet,amountLamports:'1'}),/exact/i);f.quoteProducer.stop();await assert.rejects(f.quoteProducer.issue({mint:f.request.sources[0].mint,payer:f.input.record.creatorWallet}),/stopped/i);
});
test('native atomic treasury delta, signed message and finalized status mutations revoke eligibility',async t=>{
 const f=await custodyLaunchSetupFixture(t),pins={context:f.context,mint:f.request.sources[0].mint,setupId:f.setup.setupId},keys=f.event.transaction.transaction.message.staticAccountKeys.map(String),treasury=keys.indexOf(f.quote.recipient);
 f.event.transaction.meta.postBalances[treasury]--;await assert.rejects(verifyRewardVaultSetupEligibility(pins),/transfer|treasury|delta/i);f.event.transaction.meta.postBalances[treasury]++;
 const message=f.event.transaction.transaction.message,old=message.recentBlockhash;message.recentBlockhash=f.input.record.mint;await assert.rejects(verifyRewardVaultSetupEligibility(pins),/signature/i);message.recentBlockhash=old;
 const status=f.connection.getSignatureStatuses;f.connection.getSignatureStatuses=async()=>({context:{slot:f.clock.slot},value:[{confirmationStatus:'confirmed',slot:f.event.transaction.slot,err:null}]});await assert.rejects(verifyRewardVaultSetupEligibility(pins),/finalized/i);f.connection.getSignatureStatuses=status;
 assert(await verifyRewardVaultSetupEligibility(pins));
});
test('creator-signed foreign treasury refuses before vault quoting',async t=>{
 const f=await custodyLaunchSetupFixture(t,{claimChange:record=>record.launchServiceFee.recipient=record.creatorWallet});await assert.rejects(verifyRewardVaultSetupEligibility({context:f.context,mint:f.request.sources[0].mint,setupId:f.setup.setupId}),/signed service fee differs/i);
});
test('creator-signed developer lock remains a distinct unsupported setup prerequisite',async t=>{
 const f=await custodyLaunchSetupFixture(t,{claimChange:record=>record.developerLockSeconds=43200});await assert.rejects(verifyRewardVaultSetupEligibility({context:f.context,mint:f.request.sources[0].mint,setupId:f.setup.setupId}),/developer prerequisites/i);
});
test('creator-signed promotion remains a distinct unsupported setup prerequisite',async t=>{
 const f=await custodyLaunchSetupFixture(t,{claimChange:record=>record.creatorLaunchBurn={tier:'boost',amountTokens:1,fundedMint:record.mint,quoteId:'promotion-fixture'}});await assert.rejects(verifyRewardVaultSetupEligibility({context:f.context,mint:f.request.sources[0].mint,setupId:f.setup.setupId}),/promotion/i);
});
test('setup native quote refuses changed payer, selector, message and existing vault',async t=>{
 const f=await custodyLaunchSetupFixture(t),base={context:f.context,request:f.request,wire:f.wire};
 for(const change of [r=>r.authority=f.input.record.creatorWallet,r=>r.sources[0].kind='protected-v3-launch',r=>r.sources[0].sourceHash='0'.repeat(64),r=>r.adapter.kind='reward-reserve-v1']){const request=structuredClone(f.request);change(request);await assert.rejects(native.verifyCustodyLaunchSetupQuote({...base,request}));}
 const wrongWire={...f.wire,message:Buffer.from(f.wire.message)};wrongWire.message[wrongWire.message.length-1]^=1;await assert.rejects(native.verifyCustodyLaunchSetupQuote({...base,wire:wrongWire}),/canonical.*message/i);
 const quote=await native.verifyCustodyLaunchSetupQuote(base),vault=quote.quote.rentItems[0].address;f.accounts.set(vault,{data:Buffer.alloc(73),owner:f.accounts.values().next().value.owner,executable:false,lamports:1000});await assert.rejects(native.verifyCustodyLaunchSetupQuote(base),/existing reward vault/i);
});
