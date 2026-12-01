import {metadataStatement} from './devnet-metadata.js';
import {canonicalLaunchPolicy} from './launch-policy-auth.js';

async function sha256(value) {
  const bytes=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
}
export function metadataStatementHash(record) { return sha256(metadataStatement(record)); }
export function canonicalLaunchIntent(policy,metadataHash) {
  if(!/^[a-f0-9]{64}$/.test(metadataHash))throw Error('A metadata statement hash is required.');
  const {transaction,...terms}=canonicalLaunchPolicy(policy);
  return {domain:'funded.app atomic launch',version:1,metadataStatementHash:metadataHash,...terms};
}
export function launchIntentHash(policy,metadataHash) { return sha256(JSON.stringify(canonicalLaunchIntent(policy,metadataHash))); }
export function hasRegisteredLaunchAuthorization(record) {
  return Boolean(record?.policySignature||(record?.cluster==='devnet'&&record?.onchainVerified===true
    &&record?.policyAuthorization?.kind==='atomic-launch-v1'&&record.policyAuthorization.version===1
    &&/^[a-f0-9]{64}$/.test(record.policyAuthorization.intentHash)
    &&/^[a-f0-9]{64}$/.test(record.policyAuthorization.metadataStatementHash)));
}
