import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const roles=['controller','operator','price-attestation'];
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

// Byte-copy admission only. The caller must obtain the latest witness digest
// independently of the restored files, then run normal runtime admission.
// A witness copied back together with all three old journals proves no freshness.
export function verifyConversionRestoreWitness({manifestBytes,expectedManifestSha256,expectedContext,journals}){
  assert(/^[a-f0-9]{64}$/.test(expectedManifestSha256),'Externally retained witness digest required.');
  assert(Buffer.isBuffer(manifestBytes)&&sha256(manifestBytes)===expectedManifestSha256,'Restore witness bytes do not match the retained digest.');
  const manifest=JSON.parse(manifestBytes.toString('utf8'));
  assert.equal(manifest.schemaVersion,1,'Unsupported restore witness.');
  const keys=['programId','programDataSha256','policyHash','genesisHash'];
  for(const key of keys){
    assert(typeof expectedContext?.[key]==='string'&&expectedContext[key].length>0,'Explicit reviewed restore context required.');
    assert.equal(manifest.reviewedContext?.[key],expectedContext[key],'Restore witness has a different reviewed context.');
  }
  const hashes={};
  for(const role of roles){
    const bytes=journals?.[role];
    assert(Buffer.isBuffer(bytes),'All three restored journal files are required.');
    hashes[role]=sha256(bytes);
    assert.equal(hashes[role],manifest.journalSha256?.[role],'Restored journal differs from the retained witness.');
    const state=JSON.parse(bytes.toString('utf8')),journal=state.tokenConversionPriceJournalV1;
    assert([1,2].includes(state.version)&&journal?.provisionedRole===role,'Restored journal role or format is invalid.');
    assert(journal.attempts&&typeof journal.attempts==='object'&&!Array.isArray(journal.attempts),'Restored attempts are invalid.');
  }
  return {schemaVersion:1,witnessSha256:expectedManifestSha256,journalSha256:hashes,
    scope:'Exact restored bytes only; runtime context, signatures and finalized reconciliation still required.'};
}
