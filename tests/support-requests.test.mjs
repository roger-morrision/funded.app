import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupportRequest, lookupSupportRequests, addUserMessage, replySupportRequest, listSupportRequests } from '../server/support-requests.mjs';

function memoryStore() {
  let state = {};
  return {
    async read() { return structuredClone(state); },
    async update(fn) { const next = structuredClone(state); const out = await fn(next); state = next; return out; },
  };
}
const valid = { category:'rewards', subject:'Missing payout', message:'My daily bonus did not arrive yesterday.', contact:'me@example.test' };

test('a visitor sends a request and reads it back only with its token', async () => {
  const store = memoryStore();
  const created = await createSupportRequest({ store, input:valid, cluster:'devnet' });
  assert.equal(created.status, 201);
  const { id, token } = created.data;
  assert.equal(created.data.request.status, 'open');
  assert.equal(created.data.request.contact, undefined, 'contact details stay admin-only');
  const own = await lookupSupportRequests({ store, items:[{ id, token }] });
  assert.equal(own.data.requests.length, 1);
  assert.equal(own.data.requests[0].messages[0].text, valid.message);
  const wrong = await lookupSupportRequests({ store, items:[{ id, token:'0'.repeat(48) }] });
  assert.equal(wrong.data.requests.length, 0);
});

test('invalid requests are refused with a readable reason', async () => {
  const store = memoryStore();
  assert.equal((await createSupportRequest({ store, input:{ ...valid, message:'short' } })).status, 400);
  assert.equal((await createSupportRequest({ store, input:{ ...valid, category:'nope' } })).status, 400);
});

test('admin reply is visible to the visitor, and a visitor follow-up reopens it', async () => {
  const store = memoryStore();
  const { data:{ id, token } } = await createSupportRequest({ store, input:valid, cluster:'devnet' });
  const listed = listSupportRequests(await store.read(), 'open');
  assert.equal(listed.counts.open, 1);
  assert.equal(listed.requests[0].tokenHash, undefined, 'token hash never leaves the server');
  const replied = await replySupportRequest({ store, id, admin:'Admin111', input:{ text:'We are checking it.', status:'answered', expectedUpdatedAt:listed.requests[0].updatedAt } });
  assert.equal(replied.status, 200);
  const seen = (await lookupSupportRequests({ store, items:[{ id, token }] })).data.requests[0];
  assert.equal(seen.status, 'answered');
  assert.equal(seen.messages.at(-1).from, 'support');
  assert.equal(seen.messages.at(-1).admin, undefined, 'admin wallet is not shown to visitors');
  assert.ok(seen.lastSupportAt);
  // A stale admin view cannot overwrite a newer one.
  const stale = await replySupportRequest({ store, id, input:{ text:'Duplicate', status:'answered', expectedUpdatedAt:listed.requests[0].updatedAt } });
  assert.equal(stale.status, 409);
  const follow = await addUserMessage({ store, id, token, input:{ text:'Thanks, here is the transaction.' } });
  assert.equal(follow.status, 200);
  assert.equal(follow.data.request.status, 'open');
  assert.equal((await addUserMessage({ store, id, token:'f'.repeat(48), input:{ text:'Not mine' } })).status, 404);
});
