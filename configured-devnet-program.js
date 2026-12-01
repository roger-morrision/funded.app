// Public admission identity for the live configurable Devnet release.
// Historical offline fixtures keep their separate, immutable context.
export const CONFIGURED_DEVNET_PROGRAM = Object.freeze({
  cluster:'devnet', programId:'9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',
  programDataSha256:"092a58ef3288dd1294802c496757a794684bc76f5a65d1ad91cd80fee0b08e80",
  upgradeAuthority:'7epA9KQ5wkwo5wZ5kcY8CfVUvpwVJoAMz2RNqt2ZwK5Y',
  bytes:1228984, sha256:"278908d997f4c7ea949ed2e23624175135e712e5fbafd88403e1d84c8f4a03d8",
  // Reviewed source 872d53d3 (7f70cc29 plus PumpSwap custody fixes); 300s is Devnet-only.
  developerLockPeriodsSeconds:Object.freeze([300,21600,43200,86400,172800]),
  communityAccountSetup:'app',
  assetConfiguration:'onchain-v1',
});
export function configuredDevnetProgram(cluster,programId){
  return cluster==='devnet'&&String(programId)===CONFIGURED_DEVNET_PROGRAM.programId?CONFIGURED_DEVNET_PROGRAM:null;
}
