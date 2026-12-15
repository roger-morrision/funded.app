// Actual isolated owned PG/RO policies and generated QA signatures. Native
// accounts, simulation, acceptance and fixed price HTTP remain synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {VersionedTransaction,TransactionMessage,SystemProgram} from '@solana/web3.js';
import {decodeBurnCheckedInstruction} from '@solana/spl-token';
import {custodyPromotionLaunchNativeFixture} from '../helpers/custody-promotion-launch-native-fixture.mjs';
import {launchPolicyStatement} from '../../launch-policy-auth.js';
import {launchServiceMemo} from '../../launch-service-fee.js';
import {DEFAULT_SERVICE_FEES} from '../../service-fees.js';
import {devnetGenerationDigest as hash} from '../../server/devnet-generation-policy.mjs';

test('actual private zero SOL paid promotion lifecycle retains a memo-only service receipt and original-only recovery over synthetic RPC',async t=>{
 const f=await custodyPromotionLaunchNativeFixture(t,{launchServiceLamports:'0'}),mint=f.generated.record.mint;let intake=f.newIntake();
 assert.deepEqual(f.base.serviceFees.policy,{...DEFAULT_SERVICE_FEES,launchLamports:'0'});
 assert.equal(f.pin.baseLaunchServicePolicySha256,f.base.servicePolicySha256,'Actual RO promotion policy must bind the zero base policy bytes.');
 const metadata=await intake.request('metadata',f.generated.request);await f.store.writeMetadata({...f.generated.record,metadataOrigin:'https://funded.vip'},null,null);
 const lease=await intake.request('metadata-lease',{mint,preparationId:metadata.preparationId});assert.equal(lease.retired,false);assert(lease.expiresAt>Date.now());
 const quotes=await intake.request('quote',{mint,tier:'pro'}),quoteRows=await f.rows();assert.equal(quoteRows.length,1);
 assert.equal(quotes.serviceQuote.amountLamports,'0');assert(BigInt(quotes.nativeQuote.burnBaseUnits)>0n);assert.equal(quotes.promotionQuote.tier,'pro');
 const serviceRows=(await f.control.query("SELECT entity_key,payload FROM funded_private.sealed_entities WHERE bucket='launchSetupServiceQuotes' ORDER BY entity_key")).rows;
 assert.equal(serviceRows.length,1);assert.equal(serviceRows[0].payload.amountLamports,'0');assert.equal(serviceRows[0].payload.servicePolicySha256,f.base.servicePolicySha256);
 const built=await intake.request('construct',{mint,serviceQuoteId:quotes.serviceQuote.id,promotionQuoteId:quotes.promotionQuote.id,input:f.input,
  reviewedCost:{buyMaximum:String(BigInt(f.solAmount)+(BigInt(f.solAmount)+99n)/100n),promotionBurnBaseUnits:quotes.nativeQuote.burnBaseUnits,serviceLamports:'0'}});
 const tx=VersionedTransaction.deserialize(Buffer.from(built.unsignedTransactionBase64,'base64')),instructions=TransactionMessage.decompile(tx.message,{addressLookupTableAccounts:[f.table]}).instructions,
  loaded=tx.message.resolveAddressTableLookups([f.table]),keys=[...tx.message.staticAccountKeys,...loaded.writable,...loaded.readonly].map(String),burn=decodeBurnCheckedInstruction(instructions[0]);
 assert.equal(tx.message.version,0);assert.equal(tx.message.header.numRequiredSignatures,2);assert.deepEqual(tx.message.staticAccountKeys.slice(0,2).map(String),[String(f.generated.creator.publicKey),mint]);
 assert(tx.serialize().length<=1232);assert.equal(instructions.length,8);assert.equal(String(burn.data.amount),quotes.nativeQuote.burnBaseUnits);assert(burn.data.amount>0n);assert.equal(instructions[1].data[20],7);
 const memos=instructions.filter(ix=>String(ix.programId)==='MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
 assert.equal(memos.length,1);assert.equal(memos[0],instructions[7]);assert.deepEqual(memos[0].keys,[]);assert.equal(Buffer.from(memos[0].data).toString(),launchServiceMemo(mint,quotes.serviceQuote.id));
 assert(!instructions.some(ix=>ix.programId.equals(SystemProgram.programId)&&ix.data.length===12&&ix.data.readUInt32LE(0)===2));
 assert(!keys.includes(f.base.recipient),'A distinct zero service treasury is not part of the signed message.');
 const treasuryBefore=f.accounts.get(f.base.recipient).lamports,richBefore=f.accounts.get(String(f.richMint)).data.readBigUInt64LE(36),ataBefore=f.accounts.get(String(f.payerAta)).data.readBigUInt64LE(64);
 tx.sign([f.generated.creator,f.generated.mint]);const wire=Buffer.from(tx.serialize()).toString('base64'),signature=bs58.encode(tx.signatures[0]),registration=structuredClone(built.registration);
 registration.signature=registration.pumpFeeRoute.transaction=signature;const policySignature=bs58.encode(nacl.sign.detached(new TextEncoder().encode(launchPolicyStatement(registration)),f.generated.creator.secretKey));
 await intake.request('archive',{mint,preparationId:built.preparationId,walletTransactionBase64:wire});await assert.rejects(intake.request('submit',{mint,preparationId:built.preparationId}));
 assert.deepEqual(f.counts,{creatorSend:0,vaultSend:0,keyOpen:0});const consent=await intake.request('consent',{mint,preparationId:built.preparationId,policySignature});
 assert.equal(consent.messageHash,built.messageHash);assert.equal(consent.originalOnly,true);assert.equal(consent.financialAdmission,false);
 const walletBefore=Object.values((await f.store.read()).custodyPreparations).find(row=>row.preparationId===built.preparationId);
 assert(walletBefore);assert.equal(walletBefore.economics.treasuryCreditLamports,'0');const httpRequests=f.http.requests.length;
 assert.equal((await intake.request('submit',{mint,preparationId:built.preparationId})).status,'uncertain');intake.stop();await intake.drain();intake=f.newIntake();
 const recovered=await intake.request('recover',{mint,preparationId:built.preparationId});assert.equal(recovered.status,'finalized');assert.equal(recovered.signature,signature);
 assert.equal(f.accounts.get(f.base.recipient).lamports,treasuryBefore);assert.equal(f.accounts.get(String(f.richMint)).data.readBigUInt64LE(36),richBefore-burn.data.amount);assert.equal(f.accounts.get(String(f.payerAta)).data.readBigUInt64LE(64),ataBefore-burn.data.amount);
 assert.equal((await intake.request('setup',{mint,preparationId:built.preparationId})).stage,'native-created-setup-pending');
 const prepared=await f.preparations.prepare({kind:'reward-vault',inputs:{mint}}),resolved=await f.preparations.resolveForReservation({preparationId:prepared.preparationId}),reserved=await f.journal.reserve(resolved),id={schemaVersion:1,reservationId:reserved.row.reservationId};
 assert.equal(reserved.row.quote.nativeSource.setup.promotionAgency,true);let execution=await f.newExecution();await execution.execute(id);
 const scope={genesisHash:f.policy.generation.genesisHash,authority:f.policy.generation.deployment.authority,reservationId:id.reservationId},original=await f.journal.readOriginal(scope);
 assert(original.original&&original.transport.status==='uncertain');execution.stop();await execution.drain();execution=await f.newExecution();
 assert.equal((await execution.recover(id)).terminalOutcome,'succeeded');const state=await f.store.read(),launch=state.launches[mint],source=await f.generation.inspectSource({source:{kind:'protected-v3-launch',mint}}),appSource=await f.appGeneration.inspectSource({source:{kind:'protected-v3-launch',mint}});
 assert.equal(launch.creatorLaunchBurn.receipt.signature,signature);assert.equal(launch.creatorLaunchBurn.receipt.amountBaseUnits,quotes.nativeQuote.burnBaseUnits);assert.equal(source.promotionReceiptHash,hash(launch.creatorLaunchBurn.receipt));assert.equal(appSource.promotionReceiptHash,source.promotionReceiptHash);
 const saved=await f.journal.readOriginal(scope);assert.deepEqual(saved.original,original.original);assert.equal(saved.terminal.outcome,'succeeded');
 assert.deepEqual(state.custodyPreparations[built.preparationId],walletBefore);assert.equal(Object.values(state.custodyPreparations).filter(row=>row.kind==='promotion-v3-launch-consent').length,1);assert.equal(Object.values(state.custodyPreparations).filter(row=>row.kind==='promotion-v3-launch-send').length,1);
 await intake.request('recover',{mint,preparationId:built.preparationId});await execution.execute(id);await execution.recover(id);
 assert.deepEqual(await f.rows(),quoteRows);assert.deepEqual((await f.control.query("SELECT entity_key,payload FROM funded_private.sealed_entities WHERE bucket='launchSetupServiceQuotes' ORDER BY entity_key")).rows,serviceRows);
 assert.equal(f.http.requests.length,httpRequests);assert.equal(Object.hasOwn(await f.appStore.read(),'launchPromotionQuotes'),false);assert.deepEqual(f.counts,{creatorSend:1,vaultSend:1,keyOpen:1});
});
