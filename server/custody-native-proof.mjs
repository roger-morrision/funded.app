// Only actual fixed native verification can mint terminal custody evidence.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {requirePostgresStoreIdentity} from './postgres-store.mjs';
import {requireArchivedCustodyOriginal} from './custody-reservation-journal.mjs';
import {resolveCustodyNativeContext,decodeCustodyWire,custodyHash,observeCustodyAuthorityBalance,requireCustodyNativeBalance} from './custody-native-costs.mjs';
import {verifyPairedClaimPhase,requireVerifiedPairedPhase} from './paired-claim-native-proof.mjs';
import {finalizedRewardProgramContext} from './reward-expiry-attempt.mjs';
import {verifyTradeClaimTerminal} from './custody-native-trade-referral.mjs';
import {verifyCustodyRewardTerminal} from './custody-native-reward-adapter.mjs';
import {verifyCustodyDeveloperTerminal} from './custody-native-developer-adapter.mjs';
import {verifyCustodyDirectTerminal} from './custody-native-v3-direct-adapter.mjs';
import {verifyCustodyV3FundingTerminal} from './custody-native-v3-funding-adapter.mjs';
import {verifyCustodyMintAutomationTerminal} from './custody-native-mint-automation.mjs';
import {verifyCustodyPumpCollectionTerminal} from './custody-native-pump-collection-adapter.mjs';
import {verifyCustodyV3SettlementTerminal} from './custody-native-v3-settlement-adapter.mjs';
import {verifyCustodyCommunityTerminal} from './custody-native-community-adapter.mjs';
import {verifyCustodyAgencyTerminal} from './custody-native-agency-adapter.mjs';

const proofs=new WeakMap(),terminalContexts=new WeakMap(),safe=n=>{assert(Number.isSafeInteger(n)&&n>=0);return BigInt(n);};
// Readonly identity bridge for fixed adapters sharing the one verified native
// transaction snapshot. No public constructor or caller proxy can register it.
export function requireCustodyNativeTerminalConnection(context){const saved=terminalContexts.get(context);assert(saved&&context.store===saved.store&&context.generation===saved.generation&&requirePostgresStoreIdentity(context.store)===saved.identity,'Actual private native terminal snapshot context required.');return saved.connection;}
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).filter(([k])=>!['programDataContextSlot','accountContextSlot','authorityBalance','payerBalances'].includes(k)).map(([k,value])=>[k,stable(value)])):v;
export function requireCustodyNativeTerminal(value,{store,...pins}={}){
 const saved=proofs.get(value);assert(saved&&(!store||saved.identity===requirePostgresStoreIdentity(store)),'Actual owned native custody terminal proof required.');for(const[k,v]of Object.entries(pins))assert.equal(saved.data[k],v,'Custody terminal original differs.');return structuredClone(saved.data);
}
async function exactNative(context,descriptor){
 const o=descriptor.original,wire=decodeCustodyWire(o.transactionBase64),c=context.connection;
 assert(await c.getGenesisHash()===descriptor.request.genesisHash);const[tx,statuses]=await Promise.all([c.getTransaction(o.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),c.getSignatureStatuses([o.signature],{searchTransactionHistory:true})]);
 const s=statuses?.value?.[0];assert(tx&&tx.meta&&s&&s.confirmationStatus==='finalized'&&same(s.err,tx.meta.err)&&Number.isSafeInteger(tx.slot)&&tx.slot>=Math.max(...descriptor.quote.payerBalances.map(b=>b.slot))&&s.slot===tx.slot&&Number.isSafeInteger(statuses.context?.slot)&&statuses.context.slot>=tx.slot);
 assert(Buffer.from(tx.transaction.message.serialize()).equals(wire.message)&&same(tx.transaction.signatures,wire.signatures.map(s=>s.signature)),'Terminal transaction differs from the retained exact original.');
 const keys=[...(tx.transaction.message.accountKeys||tx.transaction.message.staticAccountKeys||[]),...(tx.meta.loadedAddresses?.writable||[]),...(tx.meta.loadedAddresses?.readonly||[])].map(String),expected=descriptor.quote.resolvedAccountKeys||wire.transaction.message.staticAccountKeys?.map(String)||wire.transaction.message.accountKeys.map(String);
 assert(same(keys,expected),'Terminal account/LUT resolution differs.');assert(tx.meta.preBalances?.length===keys.length&&tx.meta.postBalances?.length===keys.length);tx.meta.preBalances.forEach(safe);tx.meta.postBalances.forEach(safe);assert.equal(String(safe(tx.meta.fee)),descriptor.quote.quote.networkFeeLamports);
 const meta={...structuredClone(tx.meta),...(tx.meta.loadedAddresses?{loadedAddresses:{writable:(tx.meta.loadedAddresses.writable||[]).map(String),readonly:(tx.meta.loadedAddresses.readonly||[]).map(String)}}:{})};return{tx:{...tx,transaction:{...tx.transaction,message:wire.transaction.message,signatures:[...tx.transaction.signatures]},meta},keys,wire};
}
async function failed(context,d,{tx,keys}){
 assert(tx.meta.err!==null);const q=d.quote.quote,payer=keys.indexOf(q.feePayer);assert(payer>=0);
 for(let n=0;n<keys.length;n++)assert(safe(tx.meta.postBalances[n])-safe(tx.meta.preBalances[n])===(n===payer?-safe(tx.meta.fee):0n),'A failed transaction cannot release a hold with unrelated native movement.');
 assert(same(tx.meta.preTokenBalances||[],tx.meta.postTokenBalances||[]),'Failed terminal token movement differs.');
 const input=d.request.adapter.input,i=input.intent||input;assert(i,'Fixed failed code adapter required.');const code=await finalizedRewardProgramContext({connection:context.connection,cluster:'devnet',programId:i.programId,expectedProgramDataSha256:i.programDataSha256||i.approvedHash,transactionSlot:tx.slot});
 const additional=d.quote.payerLiabilities.find(p=>p.payer===q.feePayer&&p.payer!==d.authority);
 return{outcome:'failed',transactionSlot:tx.slot,programDataContextSlot:code.programDataContextSlot,accountContextSlot:tx.slot,actualAuthorityDebitLamports:q.feePayer===d.authority?String(tx.meta.fee):'0',actualWalletDebitLamports:q.feePayer===d.authority||additional?'0':String(tx.meta.fee),...(d.request.adapter.kind==='trade-referral-claim-v1'?{actualCustodyPayerDebits:[{payer:d.quote.policy.vault,lamports:'0'}]}:additional?{actualCustodyPayerDebits:[{payer:additional.payer,lamports:String(tx.meta.fee)}]}:{}),nativeEvidence:{kind:'exact-finalized-failure-v1',error:tx.meta.err,feeLamports:String(tx.meta.fee)}};
}
async function succeeded(context,d){
 if(d.request.adapter.kind==='v3-direct-disbursement-sol')return verifyCustodyDirectTerminal({context,descriptor:d});
 if(d.request.adapter.kind==='trade-referral-claim-v1')return verifyTradeClaimTerminal({context,descriptor:d});
 if(d.request.adapter.kind==='v3-mint-automation')return verifyCustodyMintAutomationTerminal({context,descriptor:d});
 if(d.request.adapter.kind==='pump-curve-sol-collection')return verifyCustodyPumpCollectionTerminal({context,descriptor:d});
 if(d.request.adapter.kind==='v3-settlement-sol')return verifyCustodyV3SettlementTerminal({context,descriptor:d});
 if(d.request.adapter.kind==='agency-buyback-v1')return verifyCustodyAgencyTerminal({context,descriptor:d});
 if(['community-approval-v1','community-open-v1','community-delivery-v1','community-close-v1'].includes(d.request.adapter.kind)){const result=await verifyCustodyCommunityTerminal({context,descriptor:d});assert(result,'Exact fixed community terminal unavailable.');return result;}
 if(d.request.adapter.kind==='developer-release-v1')return verifyCustodyDeveloperTerminal({context,descriptor:d});
 if(d.request.adapter.kind==='v3-reward-funding-sol'){const result=await verifyCustodyV3FundingTerminal({context,descriptor:d});assert(result,'Exact fixed V3 funding terminal unavailable.');return result;}
 if(d.request.adapter.kind!=='paired-phase-v1'){const result=await verifyCustodyRewardTerminal({context,descriptor:d});assert(result,'Exact fixed reward terminal unavailable.');return result;}
 assert.equal(d.request.adapter.kind,'paired-phase-v1','Unsupported fixed native custody terminal adapter.');const{intent,phase,before}=d.request.adapter.input;
 const proof=await verifyPairedClaimPhase({connection:context.connection,intent,phase,before,original:{transactionBase64:d.original.transactionBase64},expectedContext:Object.fromEntries(['cluster','genesisHash','programId','programDataSha256','authority'].map(k=>[k,intent[k]]))});assert(proof,'Exact native paired terminal unavailable.');
 const p=requireVerifiedPairedPhase(proof,{generationId:d.generationId,intentHash:d.intentHash,phase:d.phase,messageHash:d.messageHash,wireHash:d.original.wireHash,signature:d.original.signature}),q=p.costs;
 return{outcome:'succeeded',transactionSlot:p.transactionSlot,programDataContextSlot:p.programDataContextSlot,accountContextSlot:p.accountContextSlot,actualAuthorityDebitLamports:String(BigInt(q.authorityRentLamports)+(q.feePayer===d.authority?BigInt(q.networkFeeLamports):0n)),actualWalletDebitLamports:String(BigInt(q.walletRentLamports)+(q.feePayer===intent.wallet?BigInt(q.networkFeeLamports):0n)),nativeEvidence:p};
}
export async function verifyCustodyNativeTerminal(options){
 try{
  const descriptor=requireArchivedCustodyOriginal(options.original,{store:options.store}),context=resolveCustodyNativeContext(options);if(context.generation)assert(descriptor.quote.activeGeneration&&context.binding.generationIdentityDigest===descriptor.generationIdentityDigest);
  const native=await exactNative(context,descriptor),connection=new Proxy(context.connection,{get(target,name){if(name==='getTransaction')return async(signature,...args)=>signature===descriptor.original.signature?native.tx:target.getTransaction(signature,...args);const value=Reflect.get(target,name,target);return typeof value==='function'?value.bind(target):value;}}),snapshot={...context,connection};terminalContexts.set(snapshot,{store:context.store,generation:context.generation,identity:context.identity,connection:context.connection});const result=native.tx.meta.err===null?await succeeded(snapshot,descriptor):await failed(snapshot,descriptor,native);
  assert(result.transactionSlot===native.tx.slot&&BigInt(result.actualAuthorityDebitLamports)>=0n&&BigInt(result.actualWalletDebitLamports)>=0n&&BigInt(result.actualAuthorityDebitLamports)<=BigInt(descriptor.quote.maximumAuthorityDebitLamports)&&BigInt(result.actualWalletDebitLamports)<=BigInt(descriptor.quote.maximumWalletDebitLamports));
  const extras=descriptor.quote.payerLiabilities.filter(p=>p.payer!==descriptor.authority),debits=result.actualCustodyPayerDebits||[];assert(debits.length===extras.length&&new Set(debits.map(d=>d.payer)).size===debits.length);for(const p of extras){const debit=debits.find(d=>d.payer===p.payer);assert(debit&&/^(0|[1-9]\d*)$/.test(debit.lamports)&&BigInt(debit.lamports)<=BigInt(p.maximumDebitLamports),'Actual additional custody payer debit differs.');}
  const payerBalances=await Promise.all(descriptor.quote.payerLiabilities.map(async p=>{const balance=await observeCustodyAuthorityBalance({...context,authority:p.payer,minContextSlot:Math.max(result.transactionSlot,options.minContextSlot||0)});return requireCustodyNativeBalance(balance,{store:options.store,authority:p.payer});})),authorityBalance=payerBalances.find(p=>p.authority===descriptor.authority)
    ??requireCustodyNativeBalance(await observeCustodyAuthorityBalance({...context,authority:descriptor.authority,minContextSlot:Math.max(result.transactionSlot,options.minContextSlot||0)}),{store:options.store,authority:descriptor.authority});
  const data={version:1,reservationId:descriptor.reservationId,generationId:descriptor.generationId,intentHash:descriptor.intentHash,phase:descriptor.phase,messageHash:descriptor.messageHash,wireHash:descriptor.original.wireHash,signature:descriptor.original.signature,quoteHash:custodyHash(descriptor.quote),...result,authorityBalance,payerBalances,financialAdmission:false};data.proofHash=custodyHash(stable(data));
  const cap=Object.freeze({});proofs.set(cap,{identity:requirePostgresStoreIdentity(options.store),data});return cap;
 }catch{return null;}
}
