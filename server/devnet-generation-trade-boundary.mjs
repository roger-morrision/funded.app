import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {VersionedTransaction} from '@solana/web3.js';
import {devnetGenerationDigest} from './devnet-generation-policy.mjs';
import {selectDevnetGenerationAdmission,assertDevnetGenerationSourcePermit} from './devnet-generation-admission.mjs';

// Trade membership is the native fee event. The traded/quote assets may predate
// the generation; neither asset is authority over an old managed V3 vault.
export async function requireGenerationTradeBoundary({generation,store,quote,signature,level,wallet,phase,transaction,wire}={}){
 generation=selectDevnetGenerationAdmission(generation);if(!generation)return null;
 generation.assertStoreBindings({store});await generation.assertReleaseCurrent();
 assert(quote?.id&&signature&&Number.isInteger(level)&&typeof wallet==='string');
 const source={kind:'app-trade-fee',quoteId:quote.id,signature},request={source,operation:'referral-claim',intentId:`${quote.id}:${level}`,intentHash:devnetGenerationDigest({quote,signature,level,wallet}),phase};
 if(transaction||wire){const tx=transaction||VersionedTransaction.deserialize(Buffer.from(wire,'base64'));request.messageHash=createHash('sha256').update(tx.message?.serialize?tx.message.serialize():tx.serializeMessage()).digest('hex');}
 if(wire){const bytes=Buffer.from(wire,'base64');assert.equal(bytes.toString('base64'),wire);request.wireHash=createHash('sha256').update(bytes).digest('hex');}
 const permit=await generation.requireSource(request);await assertDevnetGenerationSourcePermit({generation,permit,...request,store});return permit;
}
