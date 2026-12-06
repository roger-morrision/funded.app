import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicReadFetch } from '../src/lib/public-read-fetch.js';

// A cold live snapshot answers 503 with retry-after 2; shared feeds are read again once.
const coldThenWarm = () => {
  const calls = [];
  const transport = async (input) => {
    calls.push(String(input));
    return calls.length === 1
      ? new Response('{"error":"Live snapshot is temporarily unavailable."}', { status: 503, headers: { 'retry-after': '0' } })
      : new Response('{"messages":[]}', { status: 200 });
  };
  return { calls, read: createPublicReadFetch(transport, { retryDelayMs: 1 }) };
};

test('the shared chat and call feeds retry once after a cold 503', async () => {
  for (const path of ['/api/token-chat/feed', '/api/callouts']) {
    const { calls, read } = coldThenWarm();
    const response = await read(`https://app.test${path}`);
    assert.equal(response.status, 200, path);
    assert.equal(calls.length, 2, path);
  }
});

test('personal or unlisted reads are not retried', async () => {
  const { calls, read } = coldThenWarm();
  assert.equal((await read('https://app.test/api/token-chat/feed?wallet=abc')).status, 503);
  assert.equal((await read('https://app.test/api/tokens/x/chat')).status, 200);
  assert.equal(calls.length, 2);
});
