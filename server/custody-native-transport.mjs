// Fixed read-only native preflight. These facts never grant signing/sending.
import assert from 'node:assert/strict';
import {requirePostgresStoreIdentity} from './postgres-store.mjs';
import {requireArchivedCustodyOriginal} from './custody-reservation-journal.mjs';
import {resolveCustodyNativeContext,verifyCustodyNativeQuote,requireCustodyNativeQuote,custodyHash} from './custody-native-costs.mjs';
import {requireCustodyPayerCompatibility} from './custody-budget-policy.mjs';
const proofs=new WeakMap();
export function requireCustodyNativeTransport(value,{store,...pins}={}){
 const saved=proofs.get(value);assert(saved&&saved.identity===requirePostgresStoreIdentity(store),'Actual owned native custody transport preflight required.');
 for(const[k,v]of Object.entries(pins))assert.equal(saved.data[k],v,'Custody transport original differs.');return structuredClone(saved.data);
}
export async function verifyCustodyNativeTransport(options){
 try{
  const original=requireArchivedCustodyOriginal(options.original,{store:options.store}),context=resolveCustodyNativeContext(options);
  if(context.generation)assert(original.quote.activeGeneration&&context.binding.generationIdentityDigest===original.generationIdentityDigest,'Original generation differs.');
  const capability=await verifyCustodyNativeQuote({...options,request:original.request});assert(capability,'Actual current fixed native quote required.');
  const quote=requireCustodyNativeQuote(capability,{store:options.store,requestHash:custodyHash(original.request),messageHash:original.messageHash});
  assert(BigInt(quote.maximumAuthorityDebitLamports)<=BigInt(original.quote.maximumAuthorityDebitLamports)&&BigInt(quote.maximumWalletDebitLamports)<=BigInt(original.quote.maximumWalletDebitLamports),'Current cost exceeds retained original reservation.');
  const [tx,status]=await Promise.all([context.connection.getTransaction(original.original.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),context.connection.getSignatureStatuses([original.original.signature],{searchTransactionHistory:true})]);
  assert(tx===null&&status?.value?.length===1&&status.value[0]===null&&Number.isSafeInteger(status.context?.slot)&&status.context.slot>=Math.max(...quote.payerBalances.map(b=>b.slot)),'Known or uncertain native original is reconciliation-only.');
  requireCustodyPayerCompatibility(original.quote.payerLiabilities,quote.payerLiabilities);
  const data={version:1,reservationId:original.reservationId,generationId:original.generationId,generationIdentityDigest:original.generationIdentityDigest,messageHash:original.messageHash,wireHash:original.original.wireHash,signature:original.original.signature,quoteHash:custodyHash(original.quote),balance:quote.balance,payerBalances:quote.payerBalances,policy:quote.policy,financialAdmission:false};
  const proof=Object.freeze({});proofs.set(proof,{identity:requirePostgresStoreIdentity(options.store),data});return proof;
 }catch{return null;}
}
