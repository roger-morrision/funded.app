import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateLoaderQuoteInputs} from '../../scripts/loader-quote-inputs.mjs';
import {SOLANA_GENESIS} from '../../solana-network.js';

const read=name=>JSON.parse(readFileSync(new URL('../../config/'+name,import.meta.url)));
function fixture(){
  const candidate=read('mainnet-review-candidate.json'),deployment=read('mainnet-deployment-plan.json'),selected=deployment.selectedPublicIdentities;
  return {candidate,deployment,handoff:{productionArtifact:{programId:candidate.programId,sha256:candidate.binary.sha256,
    bytes:candidate.binary.bytes,source:candidate.sourceRevision,contractWorkspaceTree:candidate.contractTree},
    productionQuote:{elfSha256:candidate.binary.sha256,genesisHash:SOLANA_GENESIS['mainnet-beta']},
    productionInit:{keys:{program:selected.program,deploymentPayer:selected.deploymentPayer,adminUpgrade:selected.adminUpgrade}}}};
}
test('loader quote accepts matching current public preparation without changing admission',()=>{
  const f=fixture(),before=structuredClone(f);validateLoaderQuoteInputs(f.handoff,f.candidate,f.deployment);
  assert.deepEqual(f,before);assert.equal(f.candidate.deployEligible,false);assert.equal(f.deployment.mainnetActivationAuthorized,false);
});
test('loader quote refuses the retained historical handoff before ELF or RPC work',()=>{
  const f=fixture(),old=JSON.parse(readFileSync(new URL('../../docs/evidence/production-contract-handoff-2026-11-22.json',import.meta.url)));
  assert.throws(()=>validateLoaderQuoteInputs(old,f.candidate,f.deployment),/not the current frozen candidate/);
});
test('loader quote refuses mismatched artifact hash length source and contract tree',()=>{
  for(const [field,value]of [['sha256','0'.repeat(64)],['bytes',1],['source','0'.repeat(40)],['contractWorkspaceTree','0'.repeat(40)]]){
    const f=fixture();f.handoff.productionArtifact[field]=value;assert.throws(()=>validateLoaderQuoteInputs(f.handoff,f.candidate,f.deployment));
  }
});
test('loader quote refuses mismatched rent-quote bytes or genesis',()=>{
  for(const field of ['elfSha256','genesisHash']){const f=fixture();f.handoff.productionQuote[field]='different';assert.throws(()=>validateLoaderQuoteInputs(f.handoff,f.candidate,f.deployment));}
});
test('loader quote refuses payer admin or program substitution',()=>{
  for(const field of ['deploymentPayer','adminUpgrade','program']){const f=fixture();f.handoff.productionInit.keys[field]='different';assert.throws(()=>validateLoaderQuoteInputs(f.handoff,f.candidate,f.deployment));}
  const f=fixture();f.handoff.productionArtifact.programId='different';assert.throws(()=>validateLoaderQuoteInputs(f.handoff,f.candidate,f.deployment));
  const malformed=fixture();malformed.handoff.productionInit.keys.deploymentPayer={unexpected:'PRIVATE_SYNTHETIC_MARKER'};
  assert.throws(()=>validateLoaderQuoteInputs(malformed.handoff,malformed.candidate,malformed.deployment),
    error=>error.actual===false&&!error.message.includes('PRIVATE_SYNTHETIC_MARKER'));
});
test('loader quote refuses missing public roles and non-fresh deployment modes',()=>{
  const f=fixture();delete f.deployment.selectedPublicIdentities;assert.throws(()=>validateLoaderQuoteInputs(f.handoff,f.candidate,f.deployment));
  const other=fixture();other.deployment.deploymentMode='upgrade';assert.throws(()=>validateLoaderQuoteInputs(other.handoff,other.candidate,other.deployment));
});
