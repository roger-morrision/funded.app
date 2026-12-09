import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {assertFreshManifest,digest,readFreshFrozenPolicy} from './community-fresh-manifest.mjs';
import {assertFreshGo,assertFreshRevision,defaultDeploymentStatus} from './community-fresh-runner.mjs';
import {verifyFreshOriginalArchivePair} from './community-fresh-proof.mjs';
import {verifyPumpMigrationTransaction} from '../../server/community-snapshot.mjs';
import {releaseCommunityQaArchiveBarrier} from '../../server/community-qa-archive-barrier.mjs';
import {readProgramDataEvidence} from '../../server/automatic-reward-chain.mjs';
// Operator-only. Both original raw archives are authenticated before the durable
// shared barrier can permit a production owner/authority financial signature.
export async function releaseFreshArchivePair({manifest,connection,store,record,independentCapture,serverArchiveDirectory,independentArchiveDirectory,env=process.env,assertRevision=assertFreshRevision,readDeploymentStatus=defaultDeploymentStatus}){
 const m=assertFreshManifest(manifest,{sealed:true});assert(m.completionReadiness);
 assertFreshGo({manifest:m,stage:'release-archive',env});await assertRevision(m);assert.equal((await readDeploymentStatus()).build,m.deployedRevision);
 assert.equal(await connection.getGenesisHash(),m.genesisHash);
 const program=await readProgramDataEvidence(connection,new PublicKey(m.programId));assert(program.account?.executable&&program.sha256===m.programDataSha256);
 const policy=await readFreshFrozenPolicy({connection,mint:m.mint,programId:m.programId});assert.deepEqual(policy,m.frozenPolicy);
 for(const [k,v]of Object.entries({mint:m.mint,creator:m.wallet,authority:m.authority,programId:m.programId,eligibilityMint:m.eligibilityMint,reservedBaseUnits:m.reservedBaseUnits,fundingSignature:m.launch.fundingSignature,snapshotBasis:'pump-migration',automaticDeliveryVersion:2}))assert.deepEqual(record?.[k],v);
 const migration=await connection.getTransaction(record.migrationSignature,{commitment:'finalized',maxSupportedTransactionVersion:1});
 const original=verifyPumpMigrationTransaction({transaction:migration,launchMint:m.mint});assert(original.slot>m.launch.slot&&original.slot===record.snapshot.slot&&migration.blockTime===record.snapshot.blockTime);
 await verifyFreshOriginalArchivePair({manifest:m,record,policy,serverArchiveDirectory,independentCapture,independentArchiveDirectory});
 assert(Math.floor(Date.now()/1000)<record.manifest.expiresAt,'Original archive pair finished after the frozen delivery deadline; do not release new payments.');
 assertFreshGo({manifest:m,stage:'release-archive',env});
 return releaseCommunityQaArchiveBarrier({store,release:{version:1,proposalHash:m.proposalHash,manifestHash:digest(m),mint:m.mint,programId:m.programId,authority:m.authority,approvedHash:m.programDataSha256,root:record.manifest.root,snapshotHash:record.manifest.snapshotHash,migrationSignature:record.migrationSignature,migrationSlot:original.slot,expiresAt:record.manifest.expiresAt,claimWindowSeconds:300,serverArchive:record.snapshotEvidence,independentArchive:independentCapture.pointer}});
}
