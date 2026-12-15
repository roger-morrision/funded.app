// Actual private lifecycle/PG/FILE owners and generated QA signatures only.
// Native accounts/events/landings and fixed provider HTTP are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {VersionedTransaction} from '@solana/web3.js';
import {custodyPromotionLaunchNativeFixture} from '../helpers/custody-promotion-launch-native-fixture.mjs';
import {launchPolicyStatement} from '../../launch-policy-auth.js';
import {devnetGenerationDigest} from '../../server/devnet-generation-policy.mjs';

test('actual private paid promotion lifecycle preserves creator and vault originals across response loss and class restart over synthetic RPC',async t=>{
 const f=await custodyPromotionLaunchNativeFixture(t),mint=f.generated.record.mint;let intake=f.newIntake();
 const metadata=await intake.request('metadata',f.generated.request);assert.match(metadata.preparationId,/^[a-f0-9-]{36}$/);
 await f.store.writeMetadata({...f.generated.record,metadataOrigin:'https://funded.vip'},null,null);
 const lease=await intake.request('metadata-lease',{mint,preparationId:metadata.preparationId});
 assert.equal(lease.retired,false);assert(Number.isSafeInteger(lease.expiresAt)&&lease.expiresAt>Date.now());
 const quotes=await intake.request('quote',{mint,tier:'pro'}),quoteRows=await f.rows();assert.equal(quoteRows.length,1);assert.equal(f.counts.keyOpen,0);
 const built=await intake.request('construct',{mint,serviceQuoteId:quotes.serviceQuote.id,promotionQuoteId:quotes.promotionQuote.id,input:f.input,
  reviewedCost:{buyMaximum:String(BigInt(f.solAmount)+(BigInt(f.solAmount)+99n)/100n),promotionBurnBaseUnits:quotes.nativeQuote.burnBaseUnits,serviceLamports:quotes.serviceQuote.amountLamports}});
 assert.equal(f.counts.keyOpen,0);const tx=VersionedTransaction.deserialize(Buffer.from(built.unsignedTransactionBase64,'base64'));tx.sign([f.generated.creator,f.generated.mint]);
 const wire=Buffer.from(tx.serialize()).toString('base64'),signature=bs58.encode(tx.signatures[0]),registration=structuredClone(built.registration);
 registration.signature=registration.pumpFeeRoute.transaction=signature;registration.policyStatement=launchPolicyStatement(registration);
 const policySignature=bs58.encode(nacl.sign.detached(new TextEncoder().encode(registration.policyStatement),f.generated.creator.secretKey));
 await intake.request('archive',{mint,preparationId:built.preparationId,walletTransactionBase64:wire});
 await assert.rejects(intake.request('submit',{mint,preparationId:built.preparationId}));
 assert.deepEqual(f.counts,{creatorSend:0,vaultSend:0,keyOpen:0});
 const invalidPolicySignature=bs58.encode(new Uint8Array(64));assert.equal(bs58.decode(invalidPolicySignature).length,64);
 await assert.rejects(intake.request('consent',{mint,preparationId:built.preparationId,policySignature:invalidPolicySignature}));
 assert.deepEqual(f.counts,{creatorSend:0,vaultSend:0,keyOpen:0});
 await assert.rejects(intake.request('consent',{mint:String(f.richMint),preparationId:built.preparationId,policySignature}));
 assert.equal(Object.values((await f.store.read()).custodyPreparations).filter(row=>row.kind==='promotion-v3-launch-consent').length,0);
 assert.deepEqual(f.counts,{creatorSend:0,vaultSend:0,keyOpen:0});
 const approved=await intake.request('consent',{mint,preparationId:built.preparationId,policySignature});
 assert.match(approved.consentId,/^[a-f0-9]{64}$/);assert.equal(approved.preparationId,built.preparationId);assert.equal(approved.messageHash,built.messageHash);
 assert.equal(approved.originalOnly,true);assert.equal(approved.financialAdmission,false);
 assert.deepEqual(f.counts,{creatorSend:0,vaultSend:0,keyOpen:0});const httpRequests=f.http.requests.length;
 const sent=await intake.request('submit',{mint,preparationId:built.preparationId});assert.equal(sent.status,'uncertain');assert.equal(f.counts.creatorSend,1);assert.equal(f.counts.keyOpen,0);
 intake.stop();await intake.drain();intake=f.newIntake();
 const recovered=await intake.request('recover',{mint,preparationId:built.preparationId});assert.equal(recovered.status,'finalized');assert.equal(recovered.signature,signature);
 assert.equal((await intake.request('submit',{mint,preparationId:built.preparationId})).status,'finalized');assert.deepEqual(await f.rows(),quoteRows);
 const markers=Object.values((await f.store.read()).custodyPreparations).filter(row=>row.kind==='promotion-v3-launch-send');assert.equal(markers.length,1);assert.equal(markers[0].signature,signature);
 await assert.rejects(intake.request('setup',{mint,preparationId:built.preparationId,policySignature:invalidPolicySignature}));
 assert.deepEqual(f.counts,{creatorSend:1,vaultSend:0,keyOpen:0});
 const setup=await intake.request('setup',{mint,preparationId:built.preparationId,policySignature});assert.equal(setup.stage,'native-created-setup-pending');assert.equal(f.counts.keyOpen,0);
 const prepared=await f.preparations.prepare({kind:'reward-vault',inputs:{mint}}),resolved=await f.preparations.resolveForReservation({preparationId:prepared.preparationId}),reserved=await f.journal.reserve(resolved),id={schemaVersion:1,reservationId:reserved.row.reservationId};
 assert.equal(reserved.row.quote.nativeSource.setup.promotionAgency,true);assert.equal(reserved.row.quote.nativeSource.setup.standardAgency,undefined);
 let execution=await f.newExecution();await execution.execute(id);assert.deepEqual(f.counts,{creatorSend:1,vaultSend:1,keyOpen:1});
 const scope={genesisHash:f.policy.generation.genesisHash,authority:f.policy.generation.deployment.authority,reservationId:id.reservationId},original=await f.journal.readOriginal(scope);
 assert(original.original&&original.transport.status==='uncertain');
 execution.stop();await execution.drain();execution=await f.newExecution();const terminal=await execution.recover(id);assert.equal(terminal.terminalOutcome,'succeeded');
 const state=await f.store.read(),record=state.launches[mint],source=await f.generation.inspectSource({source:{kind:'protected-v3-launch',mint}}),appSource=await f.appGeneration.inspectSource({source:{kind:'protected-v3-launch',mint}});
 assert.equal(record.creatorLaunchBurn.receipt.signature,signature);assert.equal(record.creatorLaunchBurn.receipt.amountBaseUnits,quotes.nativeQuote.burnBaseUnits);
 assert.equal(source.promotionReceiptHash,devnetGenerationDigest(record.creatorLaunchBurn.receipt));assert.equal(appSource.promotionReceiptHash,source.promotionReceiptHash);
 assert.equal(Object.hasOwn(await f.appStore.read(),'launchPromotionQuotes'),false);
 await assert.rejects(f.app.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='launchPromotionQuotes'"),error=>error.code==='42501');
 const saved=await f.journal.readOriginal(scope);assert.deepEqual(saved.original,original.original);assert.equal(saved.terminal.outcome,'succeeded');
 await execution.execute(id);await execution.recover(id);assert.deepEqual(await f.rows(),quoteRows);assert.equal(f.http.requests.length,httpRequests);assert.deepEqual(f.counts,{creatorSend:1,vaultSend:1,keyOpen:1});
});
