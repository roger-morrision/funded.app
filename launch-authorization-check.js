// Dependency-free so page modules and raw-module browser tests can import it.
export function hasRegisteredLaunchAuthorization(record) {
  return Boolean(record?.policySignature||(record?.cluster==='devnet'&&record?.onchainVerified===true
    &&record?.policyAuthorization?.kind==='atomic-launch-v1'&&record.policyAuthorization.version===1
    &&/^[a-f0-9]{64}$/.test(record.policyAuthorization.intentHash)
    &&/^[a-f0-9]{64}$/.test(record.policyAuthorization.metadataStatementHash)));
}
