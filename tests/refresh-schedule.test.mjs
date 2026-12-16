import test from 'node:test';
import assert from 'node:assert/strict';
import {createRefreshSchedule} from '../server/refresh-schedule.mjs';

test('a failed read retries after the short interval, a successful one waits the full interval', () => {
  let clock = 1_000_000;
  const schedule = createRefreshSchedule({okMs: 30 * 60_000, retryMs: 2 * 60_000, now: () => clock});
  assert.deepEqual(schedule.due(['a', 'b']), ['a', 'b']);
  for (const mint of ['a', 'b']) schedule.start(mint);
  assert.deepEqual(schedule.due(['a', 'b']), [], 'in-flight mints are not queued twice');
  schedule.done('a', true); schedule.done('b', false);
  clock += 2 * 60_000;
  assert.deepEqual(schedule.due(['a', 'b', 'c']), ['b', 'c'], 'failed and new mints are due after 2 minutes');
  clock += 28 * 60_000;
  assert.deepEqual(schedule.due(['a']), ['a']);
});
