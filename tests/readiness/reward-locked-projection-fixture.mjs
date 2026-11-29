import assert from 'node:assert/strict';
import {REWARD_LEDGER_UNCHANGED} from '../../server/automatic-reward-store.mjs';

// Proposed helper, intentionally test-only and unbound to production callers.
// Synchronous internal selectors must not mutate state. The existing store
// retains its exclusive lock, bootstrap/migration publication and final fence.
export async function readLockedProjectionFixture(store,project){
  assert(typeof store?.transaction==='function'&&typeof project==='function');
  let result;
  await store.transaction(state=>{
    result=structuredClone(project(state));
    return REWARD_LEDGER_UNCHANGED;
  });
  return result;
}
