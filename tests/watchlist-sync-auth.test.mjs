import assert from 'node:assert/strict';
import test from 'node:test';
import {createWatchlistSync} from '../watchlist-sync.js';

const account = 'wallet:2actLkm7XNzh9d5cEt4VqkbA8Hgmdj6sfsMM8KexKZrP';
const guestStore = {read: () => [], write() {}};

async function statusFor(request) {
  const statuses = [];
  const sync = createWatchlistSync({request, guestStore, onStatus: (kind, message) => statuses.push([kind, message])});
  await sync.setIdentity(account);
  return statuses.at(-1);
}

test('an expired session asks the user to verify instead of reporting an outage', async () => {
  const [kind, message] = await statusFor(async () => { throw Object.assign(new Error('Verify this wallet to sync favorites.'), {status: 401}); });
  assert.equal(kind, 'error');
  assert.match(message, /Verify your wallet or sign in with X/);
});

test('a server failure still reports sync as unavailable', async () => {
  const [kind, message] = await statusFor(async () => { throw Object.assign(new Error('boom'), {status: 503}); });
  assert.equal(kind, 'error');
  assert.match(message, /Favorites sync is unavailable/);
});
