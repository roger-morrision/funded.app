import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {SOLANA_GENESIS} from '../solana-network.js';
import {validateProductionConversionConfig} from '../server/production-conversion-runtime.mjs';
import {verifyConversionRestoreWitness} from '../server/token-conversion-restore-witness.mjs';

// Only the explicit recovery launcher uses this closed-copy preflight. Writers
// must remain quiescent through runtime admission; these reads are not a lock.
export async function preflightProductionConversionRestore({deployment,bindings,sourceRevision,
  manifestBytes,expectedManifestSha256}){
  validateProductionConversionConfig({deployment,bindings,sourceRevision});
  const {spec}=deployment;
  assert(spec.role==='controller'&&spec.mode==='recovery-only'&&deployment.activation.status==='disabled',
    'Restore preflight requires a disabled-signing recovery controller.');
  const roles=['controller','operator','price-attestation'];
  const journals=Object.fromEntries(await Promise.all(roles.map(async role=>[
    role,await readFile(bindings.journalFiles[spec.journalReferences[role]])])));
  return verifyConversionRestoreWitness({manifestBytes,expectedManifestSha256,journals,
    expectedContext:{programId:spec.programId,programDataSha256:spec.programDataSha256,
      policyHash:spec.policyHash,genesisHash:SOLANA_GENESIS['mainnet-beta']}});
}
