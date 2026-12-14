import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MAINNET_REWARD_REVIEW_DELAY_SECONDS, REWARD_REVIEW_MARGIN_SECONDS,
  rewardReviewDelaySeconds, earliestRewardPayoutAt, plannedRewardPayoutAt} from '../protocol-guard.js';

test('owner-selected one-hour review agrees with the contract minimum', () => {
  const source = readFileSync(new URL('../contracts/funded-fee-router/programs/funded-fee-router/src/constants.rs', import.meta.url), 'utf8');
  assert.match(source, /pub const REWARD_CYCLE_MIN_DELAY_SECONDS: i64 = 60 \* 60;/);
  assert.match(source, /pub const AUTOMATION_WITHDRAWAL_REVIEW_DELAY_SECONDS: i64 = 60 \* 60;/);
  assert.equal(MAINNET_REWARD_REVIEW_DELAY_SECONDS, 3600);
});

test('Mainnet reward planning enforces one hour plus its creation margin', () => {
  const now = 2_000_000_000;
  assert.equal(REWARD_REVIEW_MARGIN_SECONDS, 900);
  for (const cluster of ['mainnet', 'mainnet-beta']) {
    assert.equal(rewardReviewDelaySeconds(cluster), 3600);
    assert.equal(earliestRewardPayoutAt(cluster, now), now + 4500);
    assert.equal(plannedRewardPayoutAt(cluster, now + 3599, now), now + 4500);
    assert.equal(plannedRewardPayoutAt(cluster, now + 4500, now), now + 4500);
    assert.equal(plannedRewardPayoutAt(cluster, now + 7200, now), now + 7200);
    assert.equal(plannedRewardPayoutAt(cluster, now + 86400, now), now + 86400);
  }
});

test('Devnet planning keeps its original payout time without a review delay', () => {
  assert.equal(rewardReviewDelaySeconds('devnet'), 0);
  assert.equal(earliestRewardPayoutAt('devnet', 100), 100);
  assert.equal(plannedRewardPayoutAt('devnet', 99, 100), 99);
});
