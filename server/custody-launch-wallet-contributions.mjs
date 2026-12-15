// Data-only exact message/signature checks. No owner, source, signer or transport
// capability is issued. Choosing a signer inventory here grants no authority.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {launchServiceExact as exact} from './custody-launch-service-quote.mjs';
import {decodeCustodyWire} from './custody-native-costs.mjs';

export function verifyLaunchWalletContributions(pins,walletTransactionBase64){
 return checkContributions(pins,walletTransactionBase64,false);
}
export function verifyPromotionLaunchWalletContributions(pins,walletTransactionBase64){
 return checkContributions(pins,walletTransactionBase64,true);
}
export function checkContributions(pins,walletTransactionBase64,agency){
 const {creator,mint,authority,transactionBase64}=exact(pins,['creator','mint','authority','transactionBase64']);
 const original=decodeCustodyWire(transactionBase64),signed=decodeCustodyWire(walletTransactionBase64);
 assert(!original.signatures.length&&new Set([creator,mint,authority]).size===3&&original.requiredSigners[0]===creator
  &&same([...original.requiredSigners].sort(),[creator,mint,...(agency?[]:[authority])].sort()),'Exact unsigned launch signer inventory required.');
 assert(original.message.equals(signed.message)&&same(original.requiredSigners,signed.requiredSigners),'Launch wallet message differs from the retained original.');
 const signatures=new Map(signed.signatures.map(s=>[s.publicKey,s.signature]));
 assert(signatures.size===2&&signatures.has(creator)&&signatures.has(mint),'Only creator and mint signatures are accepted.');
 return {creatorSignature:signatures.get(creator),mintSignature:signatures.get(mint),messageHash:signed.messageHash,wireHash:signed.wireHash,financialAdmission:false};
}
