// Public message facts only. This projection cannot grant reservation or signing.
import assert from 'node:assert/strict';
import {buildCustodyRewardTransaction,deriveCustodyRewardIntent} from './custody-native-reward-builders.mjs';
import {decodeCustodyWire} from './custody-native-costs.mjs';
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function data(value,keys){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact public preparation data required.');
 const d=Object.getOwnPropertyDescriptors(value);assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&'value' in d[k]),'Exact public preparation fields required.');return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
export function custodyPreparationPublicData(value,expected){
 const pins=data(expected,['generationId','authority','programId','programDataSha256','mint']);
 assert(Object.values(pins).every(v=>typeof v==='string')&&pins.generationId.length>0&&hex(pins.programDataSha256),'Fixed public preparation pins required.');
 const descriptors=Object.getOwnPropertyDescriptors(value||{}),recovery=descriptors.status?.value==='recovery-only';
 const common=['schemaVersion','preparationId','kind','intentId','intentHash','phase','messageHash','walletSigners','financialAdmission'];
 const result=data(value,[...common,...(recovery?['status','originalOnly']:['unsignedTransactionBase64'])]);
 assert(result.schemaVersion===1&&result.kind==='reward-vault'&&result.phase==='vault'&&hex(result.preparationId)&&hex(result.intentHash)&&hex(result.messageHash)&&result.intentId===`reward:vault:${result.intentHash}`&&result.financialAdmission===false,'Fixed public preparation identity required.');
 const signers=result.walletSigners;assert(Array.isArray(signers)&&Object.getPrototypeOf(signers)===Array.prototype&&Reflect.ownKeys(signers).length===1&&signers.length===0,'This fixed preparation has no wallet signer.');
 const wire=recovery?null:decodeCustodyWire(result.unsignedTransactionBase64);
 if(wire)assert(wire.signatures.length===0&&wire.messageHash===result.messageHash&&wire.requiredSigners.length===1&&wire.requiredSigners[0]===pins.authority,'Unsigned exact authority message required.');
 const input={cluster:'devnet',programId:pins.programId,programDataSha256:pins.programDataSha256,mint:pins.mint,blockhash:wire?.transaction.message.recentBlockhash||pins.authority,lastValidBlockHeight:1};
 const canonical=buildCustodyRewardTransaction({kind:'reward-vault-v1',input,authority:pins.authority});if(wire)assert(canonical.serializeMessage().equals(wire.message),'Canonical reward vault message required.');
 const intent=deriveCustodyRewardIntent({request:{generationId:pins.generationId,authority:pins.authority,adapter:{kind:'reward-vault-v1',input}}});assert(intent.intentId===result.intentId&&intent.intentHash===result.intentHash,'Exact fixed preparation intent required.');
 if(recovery)assert(result.originalOnly===true);return{...result,walletSigners:[]};
}
