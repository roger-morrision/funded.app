// Offline public synthetic identities only. Never valid live admission evidence.
import assert from'node:assert/strict';import{mkdtemp,realpath,rm}from'node:fs/promises';import{tmpdir}from'node:os';import{join,dirname}from'node:path';import{PublicKey}from'@solana/web3.js';import bs58 from'bs58';
import{createFreshManifest,sealFreshManifest,digest,FRESH_BOOTSTRAP_RISK_TEXT}from'../../scripts/devnet-e2e/community-fresh-manifest.mjs';
import{deriveAgencyPolicyV3}from'../../agency-mint-router-v3.js';
const key=n=>String(new PublicKey(new Uint8Array(32).fill(n))),testSignature=bs58.encode(new Uint8Array(64).fill(2));
export function forensicManifest({mint=key(101),wallet=key(102),signature=testSignature,launchSlot=900,frozenPolicy}={}){
 const proposal=createFreshManifest({version:1,scope:'fresh-archived-community-devnet',cluster:'devnet',phase:'proposal',runtimeRevision:'a'.repeat(40),deployedRevision:'b'.repeat(40),runDirectoryHash:'e'.repeat(64),mint,wallet,identity:{source:'private-qa-keygen-v1',mintAbsent:true,walletBalanceLamports:'0'},deposit:{signature:testSignature,slot:10,afterSlot:9,amountLamports:'5000000000'},claimWindowSeconds:300,completionReadiness:{mode:'devnet-single-lifecycle-bootstrap-v1',supersedesProposalHash:'c'.repeat(64),priorDeliveryMeasured:false,priorMigrationCaptureMeasured:false,maximumCompletionBuys:1,maximumMigrations:1,riskTextSha256:digest(FRESH_BOOTSTRAP_RISK_TEXT)}});
 const policy=frozenPolicy||{mint,address:String(deriveAgencyPolicyV3(proposal.programId,mint).address),sha256:'d'.repeat(64),creator:wallet,authority:proposal.authority,claimWindowSeconds:300,rules:{marketCapUsd:[1,2],communityWindowSeconds:300,promotionIntervalSeconds:300,source:'on-chain-snapshot'}};
 return sealFreshManifest({proposal,launchProof:{launch:{mint,creator:wallet,signature,slot:launchSlot,fundingSignature:signature},frozenPolicy:policy},archiveReadinessHash:'d'.repeat(64)});
}
export async function forensicDirectory(t){const parent=await realpath(tmpdir()),path=await mkdtemp(join(parent,'funded-capture-forensic-test-'));t.after(async()=>{const actual=await realpath(path);assert.equal(dirname(actual),parent);await rm(actual,{recursive:true,force:true});});return path;}
export const syntheticMigration=()=>({signature:testSignature,slot:1000,blockTime:1795000000});
