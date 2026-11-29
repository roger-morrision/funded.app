import test from 'node:test';
import assert from 'node:assert/strict';
import {verifiedNativeVaultFundingDelta} from '../../server/automatic-reward-chain.mjs';

test('safe finalized native vault balances require the exact positive funding delta', () => {
  assert.equal(verifiedNativeVaultFundingDelta({before:0,after:40_000,amount:40_000n}),true);
  assert.equal(verifiedNativeVaultFundingDelta({before:Number.MAX_SAFE_INTEGER-100,
    after:Number.MAX_SAFE_INTEGER,amount:'100'}),true);
  assert.equal(verifiedNativeVaultFundingDelta({before:10,after:11,amount:2n}),false);
  assert.equal(verifiedNativeVaultFundingDelta({before:11,after:10,amount:1n}),false);
  assert.equal(verifiedNativeVaultFundingDelta({before:10,after:10,amount:0n}),false);
});

test('rounded or malformed SDK monetary balances cannot attest a native vault credit', () => {
  const originalBefore=9007199254740993n,originalAfter=9007199254740994n;
  assert.equal(originalAfter-originalBefore,1n);
  const roundedBefore=Number(originalBefore),roundedAfter=Number(originalAfter);
  assert.equal(BigInt(roundedAfter-roundedBefore),2n); // Previous subtraction could verify the wrong amount.
  assert.equal(verifiedNativeVaultFundingDelta({before:roundedBefore,after:roundedAfter,amount:2n}),false);
  for (const before of [null,undefined,-1,1.5,Number.MAX_SAFE_INTEGER+1]) {
    assert.equal(verifiedNativeVaultFundingDelta({before,after:10,amount:1n}),false);
  }
  for (const after of [null,undefined,-1,1.5,Number.MAX_SAFE_INTEGER+1]) {
    assert.equal(verifiedNativeVaultFundingDelta({before:9,after,amount:1n}),false);
  }
});
