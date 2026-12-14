// Fixed independent price decisions over one actual retained PG reservation.
// Facts never authorize a key, source, signer invocation, or transport alone.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {requireDevnetGenerationPriceResident} from './devnet-generation-price.mjs';
import {requireOwnedCustodyReservationRepository,requirePostgresStoreIdentity} from './postgres-store.mjs';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {custodyHash,decodeCustodyWire,verifyCustodyNativeQuote,requireCustodyNativeQuote} from './custody-native-costs.mjs';
import {requireCustodyAgencyPriceBudget,requireCustodyPayerCompatibility} from './custody-budget-policy.mjs';
const policies=new WeakMap(),windowMs=35000;
const exact=(value,keys)=>{assert(value&&Object.getPrototypeOf(value)===Object.prototype&&same(Reflect.ownKeys(value).sort(),keys.slice().sort()),'Exact independent price data input required.');for(const d of Object.values(Object.getOwnPropertyDescriptors(value)))assert(d.enumerable&&Object.hasOwn(d,'value'),'Exact independent price data fields required.');};
export function requireCustodyPricePolicy(value,pins={}){
 const saved=policies.get(value);assert(saved,'Actual private independent price policy evidence required.');const actual=requireDevnetGenerationPriceResident(saved.resident);assert(actual.store===saved.store&&actual.generation===saved.generation&&requirePostgresStoreIdentity(actual.store)===saved.identity,'Actual price policy owner differs.');
 assert(Date.now()>=saved.startedAt&&Date.now()-saved.startedAt<windowMs,'Independent price review expired.');
 for(const[k,v]of Object.entries(pins))if(k==='store')assert(requirePostgresStoreIdentity(v)===saved.identity,'Price policy actual store differs.');else{assert(['publicKey','reservationId','messageHash','quoteHash'].includes(k),'Unknown price policy pin.');assert.equal(saved.data[k],v,'Price policy original pin differs.');}return structuredClone(saved.data);
}
export function evaluateCustodyPricePolicy(value,{store,publicKey,reservationId,messageHash,quoteHash,metadata,databaseNow}){
 const data=requireCustodyPricePolicy(value,{store,publicKey,reservationId,messageHash,quoteHash});assert(Number.isSafeInteger(databaseNow)&&databaseNow>0&&Array.isArray(metadata),'Actual locked price policy metadata required.');requireCustodyAgencyPriceBudget({budget:data.agencyPriceBudget,metadata,databaseNow,includeNew:false});
 return{policyChecked:true,role:'independent-price',signer:publicKey,at:databaseNow,decision:'signed',messageHash,quoteHash,freshNativeQuoteHash:data.freshNativeQuoteHash,pricePolicyHash:data.agencyPriceBudget.policyHash,principalLamports:data.agencyPriceBudget.principalLamports,outflowLamports:'0'};
}
export async function verifyCustodyPricePolicy(options){
 try{
  exact(options,['resident','genesisHash','authority','reservationId']);const startedAt=Date.now(),{resident,...scope}=options,actual=requireDevnetGenerationPriceResident(resident),{store,generation,policy}=actual;await resident.assertCurrent();
  const row=await requireOwnedCustodyReservationRepository(store).read(scope),g=policy.generation;assert(row?.quote.activeGeneration&&row.request.adapter.kind==='agency-buyback-v1'&&row.request.family==='agency'&&row.request.phase==='buyback'&&row.request.generationId===g.generationId&&row.request.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest,'Actual fixed agency price reservation required.');
  const budget=row.quote.policy.agencyPriceBudget,publicKey=budget?.priceSigner,reviewed=configuredDevnetProgram('devnet',g.deployment.programId);assert(publicKey&&![g.deployment.authority,g.deployment.keeper,g.appTradeFees.referralVault,reviewed?.upgradeAuthority].includes(publicKey),'Price public role must be independent of every ordinary resident role.');
  const wire=decodeCustodyWire(row.request.transactionBase64);assert(same(row.requiredSigners,[row.request.authority,publicKey])&&same(wire.requiredSigners,row.requiredSigners)&&wire.signatures.length===0&&wire.messageHash===row.messageHash&&wire.message.toString('base64')===row.messageBase64,'Wholly unsigned fixed two-signer original required.');
  assert(!row.original&&!row.terminal&&!(row.contributions||[]).length&&!(row.walletContributions||[]).length&&!(row.signerInvocations||[]).some(i=>i.publicKey===publicKey),'Retained custody invocation/original is recovery-only.');
  const quote=await verifyCustodyNativeQuote({store,generation,request:row.request});assert(quote,'Current independent fixed native price review unavailable.');const native=requireCustodyNativeQuote(quote,{store,requestHash:row.requestHash,messageHash:row.messageHash}),fresh=native.policy.agencyPriceBudget;
  assert(fresh?.priceSigner===publicKey&&fresh.principalLamports===budget.principalLamports&&BigInt(native.maximumAuthorityDebitLamports)<=BigInt(row.quote.maximumAuthorityDebitLamports)&&BigInt(native.maximumWalletDebitLamports)<=BigInt(row.quote.maximumWalletDebitLamports),'Price native principal, signer or retained cost maximum differs.');requireCustodyPayerCompatibility(row.quote.payerLiabilities,native.payerLiabilities);
  await resident.assertCurrent();assert(requirePostgresStoreIdentity(store)===requirePostgresStoreIdentity(actual.store));const value=Object.freeze({}),data={version:1,reservationId:row.reservationId,generationId:g.generationId,publicKey,role:'independent-price',messageHash:row.messageHash,quoteHash:custodyHash(row.quote),freshNativeQuoteHash:custodyHash(native),agencyPriceBudget:structuredClone(fresh),financialAdmission:false};policies.set(value,{resident,store,generation,identity:requirePostgresStoreIdentity(store),startedAt,data});requireCustodyPricePolicy(value);return value;
 }catch{return null;}
}
