// Actual owned disposable PG; native chain is a synthetic finalized bank.
// No SourcePermit, live signer, RPC transport or financial acceptance occurs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {custodyIsolatedCommunityFixture} from '../helpers/custody-isolated-community-fixture.mjs';
import {requireOwnedCustodyReservationRepository} from '../../server/postgres-store.mjs';
import {custodyNativeCommunityFixture} from '../helpers/custody-native-community-fixture.mjs';
import {verifyCustodyNativeQuote,requireCustodyNativeQuote} from '../../server/custody-native-costs.mjs';
import {createCustodyReservationJournal} from '../../server/custody-reservation-journal.mjs';
import {verifyCustodyNativeTerminal} from '../../server/custody-native-proof.mjs';
import {verifyCustodyCommunityQuote,deriveCustodyCommunityIntent} from '../../server/custody-native-community-adapter.mjs';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';

test('actual managed community approval holds exact app-owner floor and retains unsigned intent without accepting unavailable approval signatures',async t=>{
 const f=await custodyIsolatedCommunityFixture(t),bank=f.bank,p=f.preparation('approve'),scope={genesisHash:p.request.genesisHash,authority:p.request.authority};let journal=createCustodyReservationJournal({store:f.store,generation:f.generation});
 assert.equal(bank.appOwner.secretKey,undefined);bank.balances.set(String(bank.appOwner.publicKey),501171474);let quote=await f.quote(p);assert(quote,'Fixed managed community quote required.');assert.equal(requireCustodyNativeQuote(quote,{store:f.store}).payerLiabilities.length,2);await assert.rejects(journal.reserve({request:p.request,quote}),/floor|budget/i);
 bank.balances.set(String(bank.appOwner.publicKey),501171475);quote=await f.quote(p);const saved=await journal.reserve({request:p.request,quote});assert.equal(saved.row.maximumAuthorityDebitLamports,'0');assert.equal(saved.row.quote.additionalCustodyPayers[0].maximumDebitLamports,'1171475');assert.equal(saved.row.quote.requiredSigners[0],String(bank.appOwner.publicKey));await assert.rejects(saved.archiveWriter.archive({transactionBase64:p.request.transactionBase64}),/signature|original/i);
 await f.reopen();journal=createCustodyReservationJournal({store:f.store,generation:f.generation});const row=await requireOwnedCustodyReservationRepository(f.store).read({...scope,reservationId:saved.row.reservationId});assert.equal(row.request.transactionBase64,p.request.transactionBase64);assert.equal(row.original,undefined);assert.equal(row.terminal,undefined);await assert.rejects(journal.recoverOriginal({...scope,reservationId:saved.row.reservationId}),/retained.*original/i);assert.throws(()=>f.generation.requireSource({}),/unsupported/i);
});

test('actual PG community immutable optional mint cap includes all permanently unresolved authority work',async t=>{
 const f=await custodyIsolatedCommunityFixture(t),bank=f.bank;await f.nativeApproved();const p=f.preparation('open'),input=p.request.adapter.input;await f.store.update(s=>{(s.communityExecutions||={}).__mint_budgets_v1={[input.mint]:{version:1,cluster:'devnet',genesisHash:p.request.genesisHash,mint:input.mint,authority:p.request.authority,programId:input.programId,approvedHash:input.programDataSha256,limitLamports:'50000000'}};});
 const quote=await f.quote(p);assert(quote);const facts=requireCustodyNativeQuote(quote,{store:f.store});assert.equal(facts.policy.communityMintBudget.limitLamports,'50000000');assert.equal(facts.policy.communityMintBudget.mint,input.mint);assert.equal(facts.maximumAuthorityDebitLamports,'1990325');const journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),saved=await journal.reserve({request:p.request,quote});assert(saved.reservation);
 const changed=structuredClone(p.request);changed.adapter.input.blockhash=String(bank.recipient);await assert.rejects(journal.reserve({request:changed,quote}),/differ|hash|actual|quote/i);await f.store.update(s=>{s.communityExecutions[`community:${input.mint}:imported`]={signature:'unknown-original',intent:{mint:input.mint}};});assert.equal(await f.quote(p),null,'Imported unresolved liabilities cannot be omitted.');
});

test('actual PG community mint cap counts verified opening expense and exact original across reopen before reserving delivery',async t=>{
 const f=await custodyIsolatedCommunityFixture(t);await f.nativeApproved();const p=f.preparation('open'),input=p.request.adapter.input;await f.store.update(s=>{s.communityExecutions={__mint_budgets_v1:{[input.mint]:{version:1,cluster:'devnet',genesisHash:p.request.genesisHash,mint:input.mint,authority:p.request.authority,programId:input.programId,approvedHash:input.programDataSha256,limitLamports:'3316299'}}};});
 let journal=createCustodyReservationJournal({store:f.store,generation:f.generation});const quote=await f.quote(p);assert(quote);const saved=await journal.reserve({request:p.request,quote});p.transaction.sign(f.bank.authority);const bytes=p.transaction.serialize().toString('base64'),archived=await saved.archiveWriter.archive({transactionBase64:bytes});f.bank.land(bytes,'open');const proof=await verifyCustodyNativeTerminal({store:f.store,generation:f.generation,original:archived.original});assert(proof,'Exact native authority opening proof required.');const terminal=await journal.publishTerminal({original:archived.original,proof});assert.equal(terminal.terminal.actualAuthorityDebitLamports,'1990325');await f.syncRecord();
 await f.reopen();journal=createCustodyReservationJournal({store:f.store,generation:f.generation});const recovered=await journal.recoverOriginal({genesisHash:p.request.genesisHash,authority:p.request.authority,reservationId:saved.row.reservationId});assert.equal(recovered.row.original.transactionBase64,bytes);assert.equal(recovered.row.terminal.outcome,'succeeded');assert.equal(recovered.row.terminal.transactionSlot,terminal.terminal.transactionSlot);
 const delivery=f.preparation('deliver'),next=await f.quote(delivery);assert(next);assert.equal(requireCustodyNativeQuote(next,{store:f.store}).maximumAuthorityDebitLamports,'1325975');await assert.rejects(journal.reserve({request:delivery.request,quote:next}),/mint.*cap|mint.*debit/i);
});

test('actual generation PG and FILE community identity refuses caller records and missing original archive before costing',async t=>{
 const {generationSourceFixture}=await import('../helpers/devnet-generation-source-fixture.mjs'),{launchPreparationRequest,addManagedLaunchEvent}=await import('../helpers/devnet-generation-launch-event.mjs');
 const f=await generationSourceFixture(t),launch=await launchPreparationRequest(f);await f.generation.prepareLaunch(launch.request);const event=await addManagedLaunchEvent(f,launch),creation=await f.generation.verifyNativeCreation({mint:launch.record.mint,signature:event.signature,expectedKind:'protected-v3-launch'});await f.generation.verifyRegistrationPolicy({creation:creation.creation,record:event.record});await f.store.update(s=>{s.launches[event.record.mint]=event.record;f.generation.bindRegisteredSource(s,{creation:creation.creation,record:event.record,kind:'protected-v3-launch'});});
 const deployment=f.policy.generation.deployment,source=await f.generation.inspectSource({source:{kind:'protected-v3-launch',mint:launch.record.mint}}),binding=f.generation.publicDescriptor();
 function preparation(overrides={}){
  const bank=custodyNativeCommunityFixture({authoritySeed:12,creatorSeed:31,programId:deployment.programId,mintAddress:launch.record.mint,...overrides}),p=bank.preparation('approve');
  p.request.generationId=binding.generationId;p.request.generationIdentityDigest=binding.generationIdentityDigest;p.request.sources[0].sourceHash=source.sourceHash;p.request.adapter.input.programDataSha256=deployment.programDataSha256;Object.assign(p.request,deriveCustodyCommunityIntent({request:p.request}));
  return {context:{store:f.store,connection:f.connection,generation:f.generation,binding,policy:f.policy},request:p.request,wire:decodeCustodyWire(p.request.transactionBase64)};
 }
 await assert.rejects(verifyCustodyCommunityQuote(preparation()),/community snapshot predates actual managed launch/i);
 await assert.rejects(verifyCustodyCommunityQuote(preparation({snapshotSlot:source.native.slot+1})),/community snapshot predates actual managed launch/i,'A newer slot cannot disguise a prelaunch timestamp.');
 const options=preparation({snapshotSlot:source.native.slot+1,snapshotBlockTime:source.native.blockTime+1}),record=options.request.adapter.input.record;
 await assert.rejects(verifyCustodyCommunityQuote(options),/actual owned immutable community record/i);
 await f.rewardStore.transaction(s=>{(s.communityDrops||={})[record.mint]={...structuredClone(record),reservedBaseUnits:'101'};});await assert.rejects(verifyCustodyCommunityQuote(options),/actual owned immutable community record/i);
 await f.rewardStore.transaction(s=>{(s.communityDrops||={})[record.mint]=structuredClone(record);});await assert.rejects(verifyCustodyCommunityQuote(options),/actual original community snapshot archive/i);
});

test('actual managed community authority open delivery and close retain full native originals and proofs across reopen',async t=>{
 const f=await custodyIsolatedCommunityFixture(t);await f.nativeApproved();assert.equal(f.bank.appOwner.secretKey,undefined,'Existing synthetic approval account is not a signing-key grant.');
 for(const phase of ['open','deliver','close']){
  if(phase==='close')t.mock.method(Date,'now',()=>1000*(f.bank.record.manifest.expiresAt+2));const p=f.preparation(phase),quote=await f.quote(p);assert(quote,phase+' native quote required');const journal=createCustodyReservationJournal({store:f.store,generation:f.generation}),saved=await journal.reserve({request:p.request,quote});p.transaction.sign(f.bank.authority);const bytes=p.transaction.serialize().toString('base64'),archived=await saved.archiveWriter.archive({transactionBase64:bytes});f.bank.land(bytes,phase);const proof=await verifyCustodyNativeTerminal({store:f.store,generation:f.generation,original:archived.original});assert(proof,phase+' exact native original proof required');const row=await journal.publishTerminal({original:archived.original,proof});assert.equal(row.terminal.outcome,'succeeded');assert.equal(row.terminal.actualAuthorityDebitLamports,requireCustodyNativeQuote(quote,{store:f.store}).maximumAuthorityDebitLamports);await f.syncRecord();await f.reopen();const recovered=await createCustodyReservationJournal({store:f.store,generation:f.generation}).recoverOriginal({genesisHash:p.request.genesisHash,authority:p.request.authority,reservationId:saved.row.reservationId});assert.equal(recovered.row.original.transactionBase64,bytes);assert.equal(recovered.row.original.signature,archived.row.original.signature);assert.equal(recovered.row.terminal.proofHash,row.terminal.proofHash);assert.throws(()=>f.generation.requireSource({}),/unsupported/i);t.mock.restoreAll();
 }
});
