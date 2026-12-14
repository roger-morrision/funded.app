import{createAutomaticRewardFileRepository}from'./automatic-reward-file-repository.mjs';
import{installConfiguredQaRewardFileGuard}from'./devnet-qa-reward-file-guard-v4.mjs';
export{REWARD_LEDGER_UNCHANGED,drainAutomaticRewardTransactions,requireAutomaticRewardStoreIdentity,inspectAutomaticRewardStoreIdentity}from'./automatic-reward-file-repository.mjs';

// Preserve the actual FILE object/API. Every enabled writer uses the same guard;
// the default disabled path performs no PG work or additional filesystem I/O.
export function createAutomaticRewardStore(path){
 const store=createAutomaticRewardFileRepository(path);
 installConfiguredQaRewardFileGuard({rewardStore:store});return store;
}
