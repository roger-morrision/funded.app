// Restrictive physical-boundary checks. Native source inspection, flags and
// caller JSON never create a permit; the actual generation owns every grant.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey,VersionedTransaction} from '@solana/web3.js';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {validateDevnetGenerationSelection} from './devnet-generation-policy.mjs';
import {getDevnetGenerationAdmission,requireDevnetGenerationAdmission,assertDevnetGenerationSourcePermit} from './devnet-generation-admission.mjs';

export const generationBoundaryHash=value=>Buffer.isBuffer(value)||value instanceof Uint8Array?createHash('sha256').update(value).digest('hex'):allocationAuditHash(value);
// This predicate only chooses a stricter receipt-only branch. It grants nothing.
export const generationFinancialBoundarySelected=generation=>Boolean(generation||getDevnetGenerationAdmission()||process.env.FUNDED_DEVNET_GENERATION_POLICY_FILE||process.env.FUNDED_DEVNET_GENERATION_POLICY_SHA256);
export function generationBoundaryWirePins(generation,encoded){
 if(!generationFinancialBoundarySelected(generation))return{};
 const wire=Buffer.from(encoded,'base64'),transaction=VersionedTransaction.deserialize(wire);
 assert(wire.toString('base64')===encoded&&Buffer.from(transaction.serialize()).equals(wire),'Canonical retained generation original required.');
 return{messageHash:generationBoundaryHash(transaction.message.serialize()),wireHash:generationBoundaryHash(wire)};
}
export function requireGenerationBoundaryAdmission(generation){
 const active=getDevnetGenerationAdmission();if(generation===undefined)generation=active;
 if(generation===null){assert(!active,'Active generation admission cannot be omitted.');assert(!validateDevnetGenerationSelection(process.env),'Selected generation requires its actual initialized admission.');return null;}
 requireDevnetGenerationAdmission(generation);return generation;
}
export async function requireGenerationFinancialBoundary({generation,store,rewardStore,mint,operation,intentId,intentHash,phase,messageHash,wireHash}){
 generation=requireGenerationBoundaryAdmission(generation);if(generation===null)return null;
 assert(['community','developer-release','agency'].includes(operation)&&['acquire','sign','send','post'].includes(phase));
 assert(typeof mint==='string'&&new PublicKey(mint).toBase58()===mint&&typeof intentId==='string'&&intentId.length>0&&intentId.length<=300&&/^[a-f0-9]{64}$/.test(intentHash));
 if(['sign','send','post'].includes(phase))assert(/^[a-f0-9]{64}$/.test(messageHash||''),'Exact generation message/content hash required.');
 if(phase==='send')assert(/^[a-f0-9]{64}$/.test(wireHash||''),'Exact retained generation original hash required.');else assert(wireHash===undefined);
 const bindings={store,...(rewardStore?{rewardStore}:{})};generation.assertStoreBindings(bindings);await generation.assertReleaseCurrent();
 const request={source:{kind:'protected-v3-launch',mint},operation,intentId,intentHash,phase,...(messageHash?{messageHash}:{}),...(wireHash?{wireHash}:{})};
 const permit=await generation.requireSource(request);await assertDevnetGenerationSourcePermit({generation,permit,...request,...bindings});return permit;
}
