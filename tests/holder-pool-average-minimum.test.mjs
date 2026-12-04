import test from 'node:test';
import assert from 'node:assert/strict';
import {holderPoolMinimumLamports} from '../server/reward-scheduler.mjs';

test('a standard holder pool must add US$0.50 per eligible recipient before it pays', () => {
  const quote={solUsd:100};
  const base=holderPoolMinimumLamports({},quote,0,{});
  const withHolders=holderPoolMinimumLamports({},quote,100,{});
  // US$0.50 x 100 holders = US$50 = 0.5 SOL at US$100/SOL.
  assert.equal(withHolders-base,500_000_000n);
});
