// No caller wallet, amount, duration or payer is accepted by the producer.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';

import {standardDeveloperConfig,finalizedStandardDeveloperLock} from './custody-standard-developer.mjs';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {devnetGenerationDigest} from './devnet-generation-policy.mjs';

export async function inspectStandardDeveloperRelease({store,generation,mint}){
 const {context}=requireDevnetGenerationAdmission(generation);
 assert(context.custodyBootstrap&&context.store===store&&!context.priceBootstrap&&!context.residentBootstrap,
  'Actual primary developer source required.');
 generation.assertStoreBindings({store});
 const {connection,env,policy}=context,{deployment}=policy.generation;
 const config=standardDeveloperConfig(deployment,env);
 assert(config,'Selected developer escrow is unavailable.');
 await generation.assertReleaseCurrent();
 const source=await generation.inspectSource({source:{kind:'protected-v3-launch',mint}});
 const scope=requireDevnetGenerationSourceIdentity(source);
 assert(scope.generation===generation&&source.key.mint===mint&&source.sourceHash===scope.sourceHash);
 const record=(await store.read()).launches?.[mint],terms=canonicalLaunchPolicy(record);
 assert(record?.marketingAgency&&record.developerTokenLock?.verified===true&&record.signature===source.native.signature
  &&record.creatorWallet===source.creator&&devnetGenerationDigest(terms)===source.launchPolicyHash,'Published Standard creator terms differ.');
 const {proof}=await generation.verifyNativeCreation({mint,signature:source.native.signature,expectedKind:'protected-v3-launch'});
 assert(proof.slot===source.native.slot&&proof.blockTime===source.native.blockTime&&proof.feePayer===source.creator);
 const transaction=await connection.getTransaction(proof.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
 const lock=await finalizedStandardDeveloperLock({connection,proof,transaction,terms,config});
 assert(same(record.developerTokenLock,lock),'Published developer escrow differs from the finalized original.');
 await generation.assertReleaseCurrent();
 assert(same(config,standardDeveloperConfig(deployment,env)),'Developer release configuration changed.');
 return {sourceHash:scope.sourceHash,nativeSlot:proof.slot,lock,intent:{cluster:'devnet',programId:deployment.programId,mint,
  creator:source.creator,payer:deployment.authority,amount:lock.amount,unlockAt:lock.unlockAt,approvedHash:deployment.programDataSha256}};
}
