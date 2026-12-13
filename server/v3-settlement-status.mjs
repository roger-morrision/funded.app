import { PublicKey } from '@solana/web3.js';
import { verifyFeeRouterAccount } from '../fee-router.js';
import {readProgramDataEvidence} from './automatic-reward-chain.mjs';
import {assertRpcNetwork,requireSolanaCluster} from '../solana-network.js';
import {financialProgramAllowed,financialRecordNetwork} from './financial-network.mjs';
import {mainnetReleaseVerified} from './mainnet-program.mjs';
import { loadFinalizedV3PumpCollection } from './v3-finalized-collection.mjs';
import { loadFinalizedV3Settlement } from './v3-settlement-proof.mjs';
import { allocationAuditHash } from './allocation-audit-hash.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const HEX_32 = /^[a-f0-9]{64}$/i;
const result = (verified, recorded, checked, reason) => ({
  verified, scope:'all-recorded-v3-collections', recorded, checked,
  ...(!verified ? { reason } : {}),
});

// Terminal no-fee attempts never created a funded claim. Keep every ambiguous
// or contradictory row in the audit, including pending attempts and any row
// with a settlement, so this exception cannot hide an unsettled collection.
export function recordedV3Collections(state, cluster) {
  return Object.fromEntries(Object.entries(state?.collections || {}).filter(([key,row]) => {
    if (row?.scope !== 'per-mint-v3' || row.cluster !== cluster) return false;
    if (row.status !== 'no-fees' || row.collectedLamports !== 0
      || row.onchainVerified !== false || row.attribution !== 'unverified'
      || row.claimId != null || !Number.isSafeInteger(row.slot) || row.slot <= 0
      || key !== row.signature || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(row.signature)
      || Object.hasOwn(state?.v3Settlements || {}, row.signature)) return true;
    try {
      if (!financialRecordNetwork(row,cluster)) return true;
      for (const address of [row.mint,row.router,row.programId])
        if (typeof address !== 'string' || new PublicKey(address).toBase58() !== address) return true;
      const launch = state?.launches?.[row.mint];
      return !(launch?.onchainVerified === true && financialRecordNetwork(launch,cluster)
        && launch.pumpFeeRoute?.scope === 'per-mint-v3'
        && launch.pumpFeeRoute.verified === true
        && launch.pumpFeeRoute.programId === row.programId
        && launch.pumpFeeRoute.router === row.router);
    } catch { return true; }
  }));
}

// A persisted `finalized` label is insufficient. Recheck the approved program,
// source collection, category claim, exact settlement instruction and balances.
export async function verifyRecordedV3Settlements({ state, connection, programId, cluster='devnet',
  approvedHash, maxRecords = 100, readProgram = readProgramDataEvidence,
  verifyGlobal = verifyFeeRouterAccount,
  loadCollection = loadFinalizedV3PumpCollection,
  loadSettlement = loadFinalizedV3Settlement, verifiedProofCache, onProgress, onFailure }) {
  const collections = Object.values(recordedV3Collections(state,cluster));
  const recorded = collections.length;
  if (!recorded) return result(false, 0, 0, 'no-v3-collections');
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || recorded > maxRecords)
    return result(false, recorded, 0, 'verification-budget-exceeded');
  if (!programId || !HEX_32.test(String(approvedHash || '')) || !connection)
    return result(false, recorded, 0, 'approved-program-unavailable');
  try {
    requireSolanaCluster(cluster);
    if(!financialProgramAllowed(cluster,programId,approvedHash))return result(false,recorded,0,'reviewed-program-unavailable');
    await assertRpcNetwork(connection,cluster);
    const program = new PublicKey(programId).toBase58();
    const [evidence, global] = await Promise.all([
      trackProcessOperation('settlement-status-program',()=>readProgram(connection,program,cluster==='devnet'?{}:{cluster,rpcUrl:''})),
      trackProcessOperation('settlement-status-global-router',()=>verifyGlobal({ connection, programId:program, commitment:'finalized' })),
    ]);
    if (!evidence.account?.executable
      || evidence.sha256 !== approvedHash.toLowerCase() || !global.verified
      || cluster==='mainnet-beta'&&!mainnetReleaseVerified(evidence,program,approvedHash.toLowerCase())
      || !global.authority) return result(false, recorded, 0, 'approved-program-unverified');
    const remember = (key,value) => {
      verifiedProofCache.set(key,value);
      while(verifiedProofCache.size>100)verifiedProofCache.delete(verifiedProofCache.keys().next().value);
    };
    const verifyCollection = async collection => {
      const launch = state.launches?.[collection.mint];
      const settlement = state.v3Settlements?.[collection.signature];
      if (!launch?.onchainVerified || !financialRecordNetwork(launch,cluster)
        || launch.pumpFeeRoute?.scope !== 'per-mint-v3'
        || launch.pumpFeeRoute?.verified !== true
        || launch.pumpFeeRoute.programId !== program
        || launch.pumpFeeRoute.initialAuthority !== global.authority.toBase58()
        || collection.programId !== program || collection.status !== 'collected'
        || collection.onchainVerified !== true || collection.attribution !== 'mint-verified'
        || !Number.isSafeInteger(collection.collectedLamports)
        || collection.collectedLamports <= 0 || !HEX_32.test(String(collection.claimId || ''))
        || settlement?.status !== 'finalized' || !financialRecordNetwork(settlement,cluster)
        || settlement.collectionSignature !== collection.signature
        || settlement.mint !== collection.mint || settlement.claimId !== collection.claimId
        || settlement.expectedLamports !== String(collection.collectedLamports)
        || !settlement.settlementSignature)
        return 'record-mismatch-or-pending';
      // Finalized proofs are bound to every stored input and the freshly
      // checked deployment. A complete source may survive an interrupted
      // settlement read, but only a complete pair can certify this record.
      const cacheKey=verifiedProofCache&&allocationAuditHash({collection,settlement,launch,
        cluster,program,approvedHash,authority:global.authority.toBase58()});
      const cachedAt=cacheKey&&verifiedProofCache.get(cacheKey);
      if(Number.isSafeInteger(cachedAt)&&Date.now()-cachedAt>=0&&Date.now()-cachedAt<300000)return null;
      const sourceKey=cacheKey&&`source:${cacheKey}`,checkpoint=sourceKey&&verifiedProofCache.get(sourceKey);
      const sourceAge=Date.now()-checkpoint?.checkedAt;
      const sourceFresh=Number.isSafeInteger(checkpoint?.checkedAt)
        &&sourceAge>=0&&sourceAge<300000;
      const source = sourceFresh ? {signature:checkpoint.signature,router:checkpoint.router,
        claimId:Buffer.from(checkpoint.claimId,'hex'),expectedLamports:BigInt(checkpoint.expectedLamports)}
        : await loadCollection({ connection, signature:collection.signature,cluster,
          programId:program, mint:collection.mint, launch });
      if (!source || source.signature !== collection.signature
        || source.claimId.toString('hex') !== collection.claimId
        || source.expectedLamports !== BigInt(collection.collectedLamports)
        || source.router !== collection.router)
        return 'collection-proof-unavailable';
      const sourceCheckedAt=sourceFresh?checkpoint.checkedAt:Date.now();
      if(sourceKey&&!sourceFresh){
        remember(sourceKey,{checkedAt:sourceCheckedAt,
          signature:source.signature,router:source.router,claimId:source.claimId.toString('hex'),
          expectedLamports:String(source.expectedLamports)});
        onProgress?.();
      }
      const proof = await loadSettlement({ connection,cluster,
        signature:settlement.settlementSignature, programId:program,
        mint:collection.mint, authority:global.authority,
        creator:launch.creatorWallet, claimId:source.claimId,
        expectedLamports:source.expectedLamports, split:launch.pumpFeeRoute.protocolSplit });
      if (!proof || !financialRecordNetwork(proof,cluster,{legacyDevnet:true}) || proof.signature !== settlement.settlementSignature
        || proof.claimId !== collection.claimId
        || proof.expectedLamports !== String(collection.collectedLamports)
        || proof.router !== collection.router
        || JSON.stringify(proof.categoryLamports) !== JSON.stringify(settlement.categoryLamports))
        return 'settlement-proof-unavailable';
      if (proof.authorization !== settlement.authorization)
        return 'settlement-authorization-mismatch';
      if(cacheKey){
        // One entry per record. Do not extend the source's five-minute life
        // when a later scan finally finishes its settlement proof.
        verifiedProofCache.delete(sourceKey);remember(cacheKey,sourceCheckedAt);onProgress?.();
      }
      return null;
    };
    let checked = 0;
    const failures = [];
    // Finalized transaction proofs are immutable. Read a small batch at once so
    // status checks do not time out as the number of verified mints grows.
    for (let offset = 0; offset < collections.length; offset += 4) {
      const batch = collections.slice(offset, offset + 4);
      const outcomes = await Promise.all(batch.map(async collection => {
        try {
          const reason = await verifyCollection(collection);
          if(reason)onFailure?.();
          return reason;
        } catch { onFailure?.(); return 'finalized-evidence-unavailable'; }
      }));
      for (const [index, reason] of outcomes.entries()) {
        if (reason) failures.push({ mint:batch[index].mint,
          collectionSignature:batch[index].signature, reason });
        checked += 1;
      }
    }
    if (failures.length) return { ...result(false, recorded, checked, failures[0].reason),
      verifiedRecords:checked - failures.length, failed:failures.length, failures };
    const recoveredRecords=collections.filter(collection=>state.v3Settlements[collection.signature]
      .authorization==='restricted-devnet-qa-recovery').length;
    return {...result(true,recorded,checked),...(recoveredRecords?{recoveredRecords}:{})};
  } catch {
    return result(false, recorded, 0, 'finalized-evidence-unavailable');
  }
}
