import {REWARD_LEDGER_UNCHANGED} from './automatic-reward-store.mjs';

// Internal synchronous, pure selectors only. Keep selection under the store's
// exclusive lock and detach results before returning the no-change hint. The
// store still owns bootstrap/migration publication and all durability fences.
export async function readLockedRewardProjection(store, select) {
  if (typeof store?.transaction !== 'function' || typeof select !== 'function')
    throw new TypeError('A reward store and synchronous selector are required.');
  let result;
  await store.transaction(state => {
    result = structuredClone(select(state));
    return REWARD_LEDGER_UNCHANGED;
  });
  return result;
}
