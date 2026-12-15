// Public message facts only. This projection cannot grant reservation or signing.
import assert from 'node:assert/strict';
import {buildCustodyRewardTransaction,deriveCustodyRewardIntent} from './custody-native-reward-builders.mjs';
import {decodeCustodyWire} from './custody-native-costs.mjs';
import {buildManagedAutomation} from './custody-standard-funding.mjs';
import {buildManagedFundingMessage} from './custody-native-v3-funding-adapter.mjs';
import {buildDirectMessage,directAdapter} from './custody-standard-disbursement.mjs';
import {buildCustodyPumpCollection} from './custody-native-pump-collection-adapter.mjs';
import {buildCustodyV3Settlement} from './custody-native-v3-settlement-adapter.mjs';
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function data(value,keys){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact public preparation data required.');
 const d=Object.getOwnPropertyDescriptors(value);assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&'value' in d[k]),'Exact public preparation fields required.');return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
export function custodyPreparationPublicData(value,expected){
 const collection=Object.hasOwn(expected,'settledLamports'),settlement=Object.hasOwn(expected,'collectionSignature');
 const pins=data(expected,['generationId','authority','programId','programDataSha256','mint',...(collection?['keeper','settledLamports']:[]),...(settlement?['creator','collectionSignature','collectedLamports']:[]),
  ...(settlement&&Object.hasOwn(expected,'agencyRevision')?['agencyRevision']:[])]);
 assert(Object.values(pins).every(v=>typeof v==='string')&&pins.generationId.length>0&&hex(pins.programDataSha256),'Fixed public preparation pins required.');
 const descriptors=Object.getOwnPropertyDescriptors(value||{}),recovery=descriptors.status?.value==='recovery-only';
 const common=['schemaVersion','preparationId','kind','intentId','intentHash','phase','messageHash','walletSigners','financialAdmission'];
 const result=data(value,[...common,...(recovery?['status','originalOnly']:['unsignedTransactionBase64'])]);
 assert(result.schemaVersion===1&&result.kind===(collection?'pump-curve-sol-collection':settlement?'v3-settlement-sol':'reward-vault')&&result.phase===(collection?'collection':settlement?'settlement':'vault')&&hex(result.preparationId)&&hex(result.intentHash)&&hex(result.messageHash)&&result.intentId===`reward:${result.phase}:${result.intentHash}`&&result.financialAdmission===false,'Fixed public preparation identity required.');
 const signers=result.walletSigners;assert(Array.isArray(signers)&&Object.getPrototypeOf(signers)===Array.prototype&&Reflect.ownKeys(signers).length===1&&signers.length===0,'This fixed preparation has no wallet signer.');
 const wire=recovery?null:decodeCustodyWire(result.unsignedTransactionBase64);
 if(wire)assert(wire.signatures.length===0&&wire.messageHash===result.messageHash&&wire.requiredSigners.length===1&&wire.requiredSigners[0]===(collection?pins.keeper:pins.authority),'Unsigned exact authority message required.');
 if(collection){
  assert(!settlement);
  return buildCustodyPumpCollection(pins,wire?.transaction.message.recentBlockhash||pins.keeper).then(built=>{
   assert(built.intentId===result.intentId&&built.intentHash===result.intentHash,'Exact Pump collection intent required.');
   if(wire)assert(built.transaction.serializeMessage().equals(wire.message),'Canonical Pump collection message required.');
   if(recovery)assert(result.originalOnly===true);
   return{...result,walletSigners:[]};
  });
 }
 if(settlement){
  const built=buildCustodyV3Settlement(pins,wire?.transaction.message.recentBlockhash||pins.authority);
  assert(built.intentId===result.intentId&&built.intentHash===result.intentHash,'Exact settlement intent required.');
  if(wire)assert(built.transaction.serializeMessage().equals(wire.message),'Canonical V3 settlement message required.');
  if(recovery)assert(result.originalOnly===true);return{...result,walletSigners:[]};
 }
 const input={cluster:'devnet',programId:pins.programId,programDataSha256:pins.programDataSha256,mint:pins.mint,blockhash:wire?.transaction.message.recentBlockhash||pins.authority,lastValidBlockHeight:1};
 const canonical=buildCustodyRewardTransaction({kind:'reward-vault-v1',input,authority:pins.authority});if(wire)assert(canonical.serializeMessage().equals(wire.message),'Canonical reward vault message required.');
 const intent=deriveCustodyRewardIntent({request:{generationId:pins.generationId,authority:pins.authority,adapter:{kind:'reward-vault-v1',input}}});assert(intent.intentId===result.intentId&&intent.intentHash===result.intentHash,'Exact fixed preparation intent required.');
 if(recovery)assert(result.originalOnly===true);return{...result,walletSigners:[]};
}

export function custodyFundingPublicData(value,kind,{descriptor,terms}){
 const direct=kind===directAdapter,wallet=direct&&descriptor.allocation.kind!=='operations'?descriptor.allocation.recipient:null;
 const recovery=Object.getOwnPropertyDescriptor(value||{},'status')?.value==='recovery-only';
 const result=data(value,['schemaVersion','preparationId','kind','intentId','intentHash','phase','messageHash','walletSigners','financialAdmission',
  ...(recovery?['status','originalOnly']:['unsignedTransactionBase64']),...(wallet?['lastValidBlockHeight']:[])]);
 const automation=kind==='v3-mint-automation';
 assert((direct||automation||kind==='v3-reward-funding-sol')&&descriptor.standard&&result.kind===kind&&result.schemaVersion===1
   &&result.phase===(direct?'disbursement':automation?'automation':'funding')&&result.financialAdmission===false&&hex(result.preparationId)&&hex(result.messageHash)
   &&Array.isArray(result.walletSigners)&&Object.getPrototypeOf(result.walletSigners)===Array.prototype
   &&Reflect.ownKeys(result.walletSigners).length===(wallet?2:1)&&result.walletSigners.length===(wallet?1:0)
   &&(!wallet||Object.getOwnPropertyDescriptor(result.walletSigners,'0')?.value===wallet&&Number.isSafeInteger(result.lastValidBlockHeight)&&result.lastValidBlockHeight>0));
 const wire=recovery?null:decodeCustodyWire(result.unsignedTransactionBase64),blockhash=wire?.transaction.message.recentBlockhash||descriptor.authority;
 const built=direct?buildDirectMessage(descriptor,terms,blockhash):automation?buildManagedAutomation(descriptor,terms,blockhash):buildManagedFundingMessage(descriptor,terms,{blockhash});
 const identity=automation?built:descriptor;
 assert(result.intentId===identity.intentId&&result.intentHash===identity.intentHash);
 if(recovery)assert.equal(result.originalOnly,true);
 else assert(!wire.signatures.length&&wire.requiredSigners.length===(wallet?2:1)&&wire.requiredSigners.at(-1)===descriptor.authority
   &&(!wallet||wire.requiredSigners[0]===wallet)&&wire.messageHash===result.messageHash&&wire.message.equals(built.transaction.serializeMessage()),'Canonical fixed funding message required.');
 return{...result,walletSigners:wallet?[wallet]:[]};
}
