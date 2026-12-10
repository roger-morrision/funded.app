// Public synthetic root configuration. Real owned-PG constructors still gate it.
import{resolve}from'node:path';
import{Keypair}from'@solana/web3.js';
import{qaSourceDigest,qaSourceFenceConfiguration}from'../../server/devnet-qa-source-fence.mjs';
export const at=Date.parse('2026-12-10T12:00:00.000Z');
export function qaXConfiguration(native,{filePath='/tmp/synthetic-qa-reward-fixture.json'}={}){
 const deployment={cluster:'devnet',genesisHash:native.context.genesisHash,programId:native.context.programId,programDataSha256:native.context.programDataSha256,authority:native.context.authority,keeper:String(Keypair.fromSeed(new Uint8Array(32).fill(45)).publicKey),rewardFilePathSha256:qaSourceDigest(resolve(filePath))};
 const descriptor={version:1,cluster:'devnet',caseId:'1'.repeat(16),mint:native.context.intent?.mint||native.plan.mint,build:'2'.repeat(40),image:'sha256:'+'3'.repeat(64),appId:'4'.repeat(64),leaseId:'5'.repeat(32),leaseDigest:'6'.repeat(64),issuedAt:new Date(at).toISOString(),deadlineAt:new Date(at+285000).toISOString(),caps:{buyLamports:'120000000',authorityLamports:'5000000',keeperLamports:'5000',authorityFloorLamports:'3000000000',holdSeconds:285},roles:[{service:'buyback-worker',id:'7'.repeat(64),image:'sha256:'+'3'.repeat(64),command:['node','scripts/run-v3-buyback-worker.mjs']},{service:'fee-collector',id:'8'.repeat(64),image:'sha256:'+'3'.repeat(64),command:['node','scripts/run-fee-collector.mjs']}],deployment};
 const manifest={descriptor,capabilityHash:qaSourceDigest('a'.repeat(64))},env={SOLANA_CLUSTER:'devnet',FUNDED_BUILD_ID:descriptor.build,FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED:'true',FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_SHA256:qaSourceDigest(manifest),FUNDED_V3_FEE_ROUTER_PROGRAM_ID:deployment.programId,FUNDED_V3_PROGRAM_DATA_SHA256:deployment.programDataSha256,FUNDED_DEVNET_QA_SOURCE_AUTHORITY:deployment.authority,FUNDED_DEVNET_QA_SOURCE_KEEPER:deployment.keeper,FUNDED_DEVNET_QA_REWARD_FILE_PATH_SHA256:deployment.rewardFilePathSha256};
 return{manifest,descriptor,env,configuration:qaSourceFenceConfiguration({manifest,env})};
}
