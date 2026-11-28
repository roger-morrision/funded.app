// Public admission identity for the live configurable Devnet release.
// Historical offline fixtures keep their separate, immutable context.
export const CONFIGURED_DEVNET_PROGRAM = Object.freeze({
  cluster:'devnet', programId:'9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',
  programDataSha256:"436b4933996475f28d053324cba5e39b603d6446cc22cc5bfd7a8c9d925d5248",
  upgradeAuthority:'7epA9KQ5wkwo5wZ5kcY8CfVUvpwVJoAMz2RNqt2ZwK5Y',
  bytes:1206161, sha256:"547d26a8bf9ca1bedc071b095601b5a85c907f9de4b474194dbf7c78c44a34eb",
  assetConfiguration:'onchain-v1',
});
export function configuredDevnetProgram(cluster,programId){
  return cluster==='devnet'&&String(programId)===CONFIGURED_DEVNET_PROGRAM.programId?CONFIGURED_DEVNET_PROGRAM:null;
}
