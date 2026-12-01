// Public admission identity for the live configurable Devnet release.
// Historical offline fixtures keep their separate, immutable context.
export const CONFIGURED_DEVNET_PROGRAM = Object.freeze({
  cluster:'devnet', programId:'9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',
  programDataSha256:"8620382101dbb144a0cc5f3af1ce5c7f861f3766b8a75a127010b6444c3c9fc0",
  upgradeAuthority:'7epA9KQ5wkwo5wZ5kcY8CfVUvpwVJoAMz2RNqt2ZwK5Y',
  bytes:1251280, sha256:"ade10dbf3446fe3ee3713e00b57562a630ec5cf5dffcc2d98495e98b29c4a684",
  // Reviewed deployed base 872d53d3 plus additive atomic entry; source 0f1ca9c3.
  atomicLaunchV1:true,
  // 300s is Devnet-only.
  developerLockPeriodsSeconds:Object.freeze([300,21600,43200,86400,172800]),
  communityAccountSetup:'app',
  assetConfiguration:'onchain-v1',
});
export function configuredDevnetProgram(cluster,programId){
  return cluster==='devnet'&&String(programId)===CONFIGURED_DEVNET_PROGRAM.programId?CONFIGURED_DEVNET_PROGRAM:null;
}
