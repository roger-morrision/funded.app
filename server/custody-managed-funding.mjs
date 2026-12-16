// Native evidence in PG; FILE is only an idempotent eventId projection.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {requirePostgresStoreIdentity,requireOwnedCustodyReservationRepository} from './postgres-store.mjs';
import {requireCustodyRepositoryCommit} from './postgres/custody-reservations.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {requireArchivedCustodyOriginal} from './custody-reservation-journal.mjs';
import {requireCustodyNativeTerminal} from './custody-native-proof.mjs';
import {custodyHash} from './custody-native-costs.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
import {isCustodyFundingKind} from './custody-funding-kinds.mjs';
const evidence=new WeakMap(),mutations=new WeakMap();
export function custodyManagedFundingMutationKind(work){return mutations.get(work)||null;}
export function requireCustodyManagedFundingEvidence(value,{store,generation,...pins}={}){
 const saved=evidence.get(value);assert(saved,'Actual private managed funding evidence required.');assert(requirePostgresStoreIdentity(store)===saved.identity&&generation===saved.generation,'Managed funding actual owner differs.');requireDevnetGenerationAdmission(generation);generation.assertStoreBindings({store});
 for(const[k,v]of Object.entries(pins))assert(same(saved.data[k],v),'Managed funding immutable event pins differ.');return structuredClone(saved.data);
}
export function publishCustodyManagedFunding(options){return trackProcessOperation('custody-managed-funding',async()=>{
 assert(options&&Object.keys(options).sort().join('|')==='generation|original|proof|store','Exact managed funding publication required.');const {store,generation}=options,identity=requirePostgresStoreIdentity(store),owned=requireDevnetGenerationAdmission(generation);generation.assertStoreBindings({store});assert.equal(requirePostgresStoreIdentity(owned.store),identity);
 const original=requireArchivedCustodyOriginal(options.original,{store}),proof=requireCustodyNativeTerminal(options.proof,{store,reservationId:original.reservationId,messageHash:original.messageHash,wireHash:original.original.wireHash,signature:original.original.signature});
 assert(original.quote.activeGeneration&&original.request.adapter.kind==='v3-reward-funding-sol'&&proof.outcome==='succeeded','Exact managed V3 funding original and native success required.');const d=original.quote.nativeSource.v3Funding.descriptor,a=d.allocation;
 assert(same(proof.nativeEvidence.allocation,d)&&d.intentHash===original.intentHash&&d.intentId===original.intentId&&d.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest&&isCustodyFundingKind(a.kind)&&a.asset==='11111111111111111111111111111111'&&a.decimals===9&&/^[1-9]\d*$/.test(a.amount),'Native allocation differs from retained original.');
 await generation.assertReleaseCurrent();const source={kind:'protected-v3-launch',mint:d.mint},inspected=await generation.inspectSource({source}),native=requireDevnetGenerationSourceIdentity(inspected);assert(native.generation===generation&&native.sourceHash===d.sourceHash,'Actual managed funding source changed.');
 return retain({store,generation,identity,original,proof,d,a,source});
});}
async function retain({store,generation,identity,original,proof,d,a,source}){
 const data={version:1,eventId:'custody-v3-funded:'+d.intentHash,kind:a.kind,mint:d.mint,source,sourceHash:d.sourceHash,asset:a.asset,decimals:a.decimals,amount:a.amount,recipient:a.recipient,withdrawalId:a.withdrawalId,allocationHash:d.settlement.allocationHash,collectionSignature:d.collection.signature,settlementSignature:d.settlement.signature,reservationId:original.reservationId,signature:original.original.signature,messageHash:original.messageHash,wireHash:original.original.wireHash,transactionSlot:proof.transactionSlot,terminalProofHash:proof.proofHash,generationId:d.generationId,generationIdentityDigest:d.generationIdentityDigest,financialAdmission:false};
 const repository=requireOwnedCustodyReservationRepository(store),work=({row})=>{
  assert(row?.original&&same(row.original,original.original)&&same(row.request,original.request)&&custodyHash(row.quote)===proof.quoteHash&&row.terminal?.outcome==='succeeded'&&row.terminal.proofHash===proof.proofHash,'Managed funding requires its acknowledged published native terminal and full original.');
  if(row.fundingEvent){assert(same(row.fundingEvent,data),'Managed funded event cannot change.');return{row};}row.fundingEvent=data;row.revision++;return{row};
 };mutations.set(work,'managed-funding');const result=await repository.transact({genesisHash:original.genesisHash,authority:original.authority,reservationId:original.reservationId,payerKeys:original.quote.payerLiabilities.map(p=>p.payer)},work),row=requireCustodyRepositoryCommit(result.receipt,repository);assert(same(row.fundingEvent,data),'Managed funded event readback differs.');
 await generation.assertReleaseCurrent();assert.equal(requirePostgresStoreIdentity(store),identity);const capability=Object.freeze({});evidence.set(capability,{identity,generation,data:structuredClone(data)});return{row,evidence:capability};
}
