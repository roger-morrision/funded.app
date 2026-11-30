import assert from 'node:assert/strict';
import {SOLANA_GENESIS} from '../solana-network.js';

// An unsigned quote is not release admission. Bind its public inputs before
// opening its ELF or contacting RPC, so an old handoff cannot quote old bytes.
export function validateLoaderQuoteInputs(handoff,candidate,deployment){
  const artifact=handoff?.productionArtifact,quote=handoff?.productionQuote,keys=handoff?.productionInit?.keys;
  const selected=deployment?.selectedPublicIdentities;
  assert(artifact&&quote&&keys&&selected,'Complete public loader quote inputs required.');
  assert(deployment.deploymentMode==='fresh-isolated-mainnet','Fresh deployment plan required.');
  assert(artifact.sha256===candidate.binary.sha256,'Loader quote ELF is not the current frozen candidate.');
  assert(artifact.bytes===candidate.binary.bytes,'Loader quote ELF length differs from the frozen candidate.');
  assert(artifact.source===candidate.sourceRevision,'Loader quote source differs from the frozen candidate.');
  assert(artifact.contractWorkspaceTree===candidate.contractTree,'Loader quote contract tree differs.');
  assert(quote.elfSha256===artifact.sha256,'Rent quote belongs to different program bytes.');
  assert(quote.genesisHash===SOLANA_GENESIS['mainnet-beta'],'Mainnet quote genesis differs.');
  assert(artifact.programId===candidate.programId,'Artifact program identity differs.');
  for(const [field,role]of [['program','program'],['deploymentPayer','deploymentPayer'],['adminUpgrade','adminUpgrade']]){
    assert(typeof selected[role]==='string'&&selected[role].length>0,'Selected public role required.');
    assert(keys[field]===selected[role],'Loader quote public role differs: '+role);
  }
  assert(keys.program===candidate.programId,'Selected candidate program differs.');
}
