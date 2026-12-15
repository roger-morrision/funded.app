import {SharedRpcConnection} from './rpc-connection.mjs';
import {communityProgramForLaunch} from './community-program-config.mjs';
import {createCommunityClaimService} from './community-claim-service.mjs';

import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {SOLANA_GENESIS} from '../solana-network.js';
import {generationHttpBoundarySelected} from './devnet-generation-http.mjs';
import {getDevnetGenerationAdmission,requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {validateDevnetGenerationCustodyAPISelection} from './devnet-generation-policy.mjs';
import {createCommunitySnapshotArchive} from './community-snapshot-archive.mjs';

// The selected app has no authority key. Both read surfaces use the current
// managed launch and its atomic receipt. Neither surface can capture a bank,
// replace a receipt, queue a delivery, or acquire a signer.
export async function selectedCommunityRead({generation,store,automaticRewardStore,mint,expectedLaunch}){
  if(!generationHttpBoundarySelected(generation))return null;
  const active=getDevnetGenerationAdmission();
  if(generation===undefined)generation=active;
  const {context,policy,rewardStore}=requireDevnetGenerationAdmission(generation);
  assert(generation===active&&validateDevnetGenerationCustodyAPISelection(context.env),'Selected app admission required.');
  const {deployment,genesisHash}=policy.generation;
  const {programId,authority,programDataSha256:expectedHash}=deployment;
  assert.equal(genesisHash,SOLANA_GENESIS.devnet);
  const current=async()=>{
    assert(generation===getDevnetGenerationAdmission());
    generation.assertStoreBindings({store,rewardStore:automaticRewardStore});
    await generation.assertReleaseCurrent();
  };
  await current();
  const source={kind:'protected-v3-launch',mint};
  const managed=await generation.inspectSource({source}),scope=requireDevnetGenerationSourceIdentity(managed);
  assert(scope.generation===generation&&isDeepStrictEqual(scope.source,source));
  const state=await store.read(),launch=state.launches?.[mint],receipt=state.communityReserveReceipts?.[mint];
  const fundingSignature=managed.native.signature;
  assert(launch?.mint===mint&&launch.signature===fundingSignature&&launch.creatorWallet===managed.creator
    &&launch.communityReserve?.verified===true&&launch.communityReserve.atomicWithPumpLaunch===true
    &&launch.communityReserve.fundingSignature===fundingSignature&&receipt?.signature===fundingSignature
    &&receipt.creatorWallet===managed.creator&&(!expectedLaunch||isDeepStrictEqual(expectedLaunch,launch)));
  const ledger=await rewardStore.read(),saved=ledger.communityDrops?.[mint];
  assert.equal(ledger.devnetGeneration?.generationIdentityDigest,scope.generationIdentityDigest);
  const config={programId,authority,expectedHash,accountSetup:'app',scope:'per-mint-v3'};
  let proofReader,record=null;
  if(saved){
    assert(saved.mint===mint&&saved.cluster==='devnet'&&(!Object.hasOwn(saved,'genesisHash')||saved.genesisHash===genesisHash)
      &&saved.creator===managed.creator&&saved.fundingSignature===fundingSignature&&saved.programId===programId
      &&saved.authority===authority&&saved.tokenProgram===managed.native.tokenProgram
      &&saved.reservedTokens===launch.communityAirdrop?.reservedTokens&&saved.snapshot?.slot>=scope.nativeSlot
      &&saved.snapshot.blockTime>=managed.native.blockTime&&saved.snapshotEvidence?.expectedProgramDataSha256===expectedHash);
    // Pin the exact FILE view across archive verification and recipient reads.
    const snapshot=structuredClone(saved);
    const view={read:async()=>({communityDrops:{[mint]:snapshot}}),transaction:()=>assert.fail('Read-only community view.')};
    proofReader=createCommunityClaimService({store:view,connection:context.connection,generation,
      programId,authority,eligibilityMint:saved.eligibilityMint,cluster:'devnet',accountSetup:'app',
      expectedCommunityProgramDataSha256:expectedHash,
      snapshotArchive:createCommunitySnapshotArchive({directory:context.env.FUNDED_COMMUNITY_SNAPSHOT_ARCHIVE_DIR})});
    record=await proofReader.prepared(mint);
  }
  await current();
  const service=Object.freeze({
    async prepared(requested){assert.equal(requested,mint);return structuredClone(record);},
    async recipientProof({mint:requested,wallet}){
      assert.equal(requested,mint);
      if(!record)return {status:'unavailable',reason:'No verified CommunityDrop opening receipt.'};
      await current();
      const proof=await proofReader.recipientProof({mint,wallet,forAutomaticDelivery:true,allowRecentProgramProof:false});
      await current();
      return proof;
    },
  });
  return {config,fundingSignature,record:structuredClone(record),service};
}

export function createCommunityClaimRuntime({store,automaticRewardStore,solanaCluster,solanaRpcUrl,
  getPrimaryRich,v3AuthorityKeypair,env=process.env,generation}) {
  return async function communityClaimService(mint) {
    if (solanaCluster !== 'devnet') throw new Error('Solana community claim configuration is unavailable.');
    const selected=await selectedCommunityRead({generation,store,automaticRewardStore,mint});
    if(selected)return selected.service;
    const saved=(await automaticRewardStore.read()).communityDrops?.[mint];
    const eligibilityMint=saved?.eligibilityMint||(await getPrimaryRich()).fundedMint;
    const config=communityProgramForLaunch(await store.readLaunch(mint),env,v3AuthorityKeypair);
    return createCommunityClaimService({connection:new SharedRpcConnection(solanaRpcUrl,'finalized'),store:automaticRewardStore,
      programId:config.programId,authority:config.authority,eligibilityMint,cluster:solanaCluster,
      expectedCommunityProgramDataSha256:config.expectedHash,accountSetup:config.accountSetup,
      qaCutoffMint:env.FUNDED_QA_COMMUNITY_CUTOFF_ENABLED==='true'
        ?[env.FUNDED_QA_COMMUNITY_MINT,env.FUNDED_QA_COMMUNITY_MINTS].filter(Boolean).join(','):'',
      qaCutoffAuthority:env.FUNDED_QA_COMMUNITY_CUTOFF_AUTHORITY||''});
  };
}
