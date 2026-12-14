import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import bs58 from 'bs58';
import {verifyAppTradeReferralReceipt} from './app-trade-referral-receipt.mjs';
import {verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
import {devnetGenerationDigest,devnetGenerationDigests} from './devnet-generation-policy.mjs';
import {requireDevnetGenerationRegistryContext,requireMutableDevnetGenerationContext,assertDevnetGenerationReleaseCurrent,assertDevnetGenerationStateCurrent} from './devnet-generation-registry.mjs';
import {requireOwnedPostgresGenerationState} from './postgres-store.mjs';
const proofs=new WeakMap(),inspections=new WeakMap(),insertions=new WeakMap();
const fail=message=>{throw Object.assign(new Error(`Devnet trade-fee source ${message}.`),{status:503,code:'DEVNET_GENERATION_TRADE_SOURCE_REQUIRED'});};
const same=(a,b)=>isDeepStrictEqual(a,b);
function frozen(value){if(value&&typeof value==='object'){for(const child of Object.values(value))frozen(child);Object.freeze(value);}return value;}
function signature(value){try{return typeof value==='string'&&bs58.decode(value).length===64&&bs58.encode(bs58.decode(value))===value;}catch{return false;}}
function quoteId(value){return typeof value==='string'&&/^[A-Za-z0-9_-]{1,96}$/.test(value);}
export function requireGenerationTradeFeeInspection(value,context){const saved=inspections.get(value);if(!saved||saved.context!==context)fail('requires actual native inspection');return saved;}
export function requireGenerationTradeSourceInsertion({state,key,row,before}){
 const saved=insertions.get(row);if(!saved||saved.state!==state||saved.key!==key)fail('requires exact private native producer provenance');requireOwnedPostgresGenerationState(state,saved.context.store);
 const id=row.key.quoteId;if(before.get('appTradeReferralReceipts').has(id)||state.appTradeReferralReceipts?.[id]!==saved.receipt||!same(state.appTradeReferralQuotes?.[id],saved.quote)||!same(state.appTradeReferralReceipts[id],saved.receipt)||!same(row,saved.source))fail('requires same-transaction original quote receipt and native source');
}
export function requireGenerationTradeReceiptInsertion({state,key,row,before}){const saved=proofs.get(row);if(!saved||saved.source.key.quoteId!==key)fail('requires private native receipt producer provenance');requireOwnedPostgresGenerationState(state,saved.context.store);requireGenerationTradeSourceInsertion({state,key:'app-trade-fee:'+key,row:state.devnetGenerationSources?.['app-trade-fee:'+key],before});}
export function createGenerationTradeFeeAdmission({context}){
 requireDevnetGenerationRegistryContext(context);const {policy,store,connection}=context,digests=devnetGenerationDigests(policy),binding=frozen({version:1,generationId:policy.generation.generationId,generationIdentityDigest:digests.generationIdentityDigest});
 function savedQuote(state,id){
  if(!quoteId(id)||!Object.hasOwn(state.appTradeReferralQuotes||{},id))fail('saved quote is unavailable');const quote=state.appTradeReferralQuotes[id];
  if(quote?.id!==id||quote.cluster!=='devnet'||!same(quote.generationBinding,binding))fail('quote belongs to a different or unbound generation');
  if(!Number.isSafeInteger(quote.nativePreparationSlot)||quote.nativePreparationSlot<=policy.generation.baseline.slot)fail('original native quote preparation is unavailable');
  const row=assertDevnetGenerationStateCurrent(context,state);
  if(!row.releases.some(release=>release.digest===quote.createdUnderRuntimeReleaseDigest))fail('quote original release is unavailable');return quote;
 }
 async function verify({quoteId:id,signature:sig}){
  if(!signature(sig))fail('native signature is invalid');await assertDevnetGenerationReleaseCurrent(context);
  const state=await store.read(),quote=structuredClone(savedQuote(state,id));
  const receipt=await verifyAppTradeReferralReceipt({connection,quote,signature:sig});
  if(receipt.finalized!==true||receipt.status!=='finalized'||receipt.balanceDeltaVerified!==true||receipt.signature!==sig||!Number.isSafeInteger(receipt.slot)||receipt.slot<=policy.generation.baseline.slot||receipt.slot<=quote.nativePreparationSlot||!same(receipt.quote,quote))fail('receipt is old, missing or not the exact finalized quote event');
  await verifyDevnetGenerationNativeContext({policy,connection,minContextSlot:receipt.slot});await assertDevnetGenerationReleaseCurrent(context);
  const result=frozen(structuredClone(receipt)),row={version:1,key:{kind:'app-trade-fee',quoteId:id,signature:sig},binding,native:{signature:sig,slot:receipt.slot,blockTime:receipt.blockTime},quoteHash:devnetGenerationDigest(quote),receiptHash:devnetGenerationDigest(receipt),createdUnderRuntimeReleaseDigest:quote.createdUnderRuntimeReleaseDigest};row.sourceHash=devnetGenerationDigest(row);
  proofs.set(result,{context,quote,source:frozen(row)});return result;
 }
 function bind(state,{quoteId:id,verifiedReceipt}={}){
  requireMutableDevnetGenerationContext(context);
  const proof=proofs.get(verifiedReceipt);if(!proof||proof.context!==context||proof.source.key.quoteId!==id)fail('requires the actual fixed-verifier receipt');
  requireOwnedPostgresGenerationState(state,store);const quote=savedQuote(state,id);if(!same(quote,proof.quote)||state.appTradeReferralReceipts?.[id]!==verifiedReceipt)fail('quote or actual archived receipt changed before membership commit');
  if(Object.entries(state.appTradeReferralReceipts||{}).some(([key,row])=>key!==id&&row.signature===verifiedReceipt.signature))fail('signature already funds another quote');
  const sources=state.devnetGenerationSources||={},key='app-trade-fee:'+id;
  if(Object.entries(sources).some(([id,row])=>id!==key&&row.key?.kind==='app-trade-fee'&&row.native?.signature===verifiedReceipt.signature))fail('native event is already bound to another source');
  if(sources[key]&&!same(sources[key],proof.source))fail('immutable event binding differs');
  state.devnetGenerationSources||={};const inserted=structuredClone(proof.source);insertions.set(inserted,{context,state,key,receipt:verifiedReceipt,quote:structuredClone(quote),source:structuredClone(proof.source)});state.devnetGenerationSources[key]=inserted;return structuredClone(proof.source);
 }
 async function inspect({source}){
  if(!source||Object.keys(source).sort().join('|')!=='kind|quoteId|signature'||source.kind!=='app-trade-fee'||!quoteId(source.quoteId)||!signature(source.signature))fail('typed event key is invalid');
  const state=await store.read(),stored=state.devnetGenerationSources?.['app-trade-fee:'+source.quoteId];
  if(!stored||!same(stored.key,source))fail('persisted native event membership is unavailable');
  const receipt=await verify(source),proof=proofs.get(receipt);
  if(!same(stored,proof.source)||!same(state.appTradeReferralReceipts?.[source.quoteId],receipt))fail('persisted event evidence differs from the native original');
  const latest=await store.read();savedQuote(latest,source.quoteId);if(!same(latest.devnetGenerationSources?.['app-trade-fee:'+source.quoteId],stored)||!same(latest.appTradeReferralReceipts?.[source.quoteId],receipt))fail('membership changed during native inspection');
  const result=frozen(structuredClone(stored));inspections.set(result,{context,source:result});return result;
 }
 return Object.freeze({verifyTradeFeeSource:verify,bindTradeFeeSource:bind,inspectSource:inspect,async assertQuoteBinding(quote){await assertDevnetGenerationReleaseCurrent(context);const state=await store.read(),row=assertDevnetGenerationStateCurrent(context,state);if(!same(quote?.generationBinding,binding)||!row.releases.some(release=>release.digest===quote.createdUnderRuntimeReleaseDigest))fail('quote generation or original release differs');},async filterTradeQuotes(quotes){await assertDevnetGenerationReleaseCurrent(context);const state=await store.read();return quotes.filter(quote=>{try{return same(savedQuote(state,quote.id),quote);}catch{return false;}});},async tradeQuoteBinding(){await assertDevnetGenerationReleaseCurrent(context);return frozen({generationBinding:structuredClone(binding),createdUnderRuntimeReleaseDigest:digests.runtimeReleaseDigest});}});
}
