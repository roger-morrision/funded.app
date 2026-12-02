// Public admission identity for the live configurable Devnet release.
// Historical offline fixtures keep their separate, immutable context.
export const CONFIGURED_DEVNET_PROGRAM = Object.freeze({
  cluster:'devnet', programId:'9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',
  programDataSha256:"1c5c79462c4bca952f4207fbfe6d03cefea56d7f3a31d91ce36b3b8c824c8c9d",
  upgradeAuthority:'7epA9KQ5wkwo5wZ5kcY8CfVUvpwVJoAMz2RNqt2ZwK5Y',
  bytes:1265936, sha256:"bf86cb2ba9e3a8c6f67c40f2446d50dec47b112114990e326754d984de5a14bc",
  // Audit remediation upgrade (slot 528615424): authority-signed protected-mint init,
  // snapshot remainder owner, 30-day community window. Source c279b20e.
  atomicLaunchV1:true,
  // 300s is Devnet-only.
  developerLockPeriodsSeconds:Object.freeze([300,21600,43200,86400,172800]),
  communityAccountSetup:'app',
  assetConfiguration:'onchain-v1',
});
export function configuredDevnetProgram(cluster,programId){
  return cluster==='devnet'&&String(programId)===CONFIGURED_DEVNET_PROGRAM.programId?CONFIGURED_DEVNET_PROGRAM:null;
}
