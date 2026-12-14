import assert from 'node:assert/strict';
import test from 'node:test';
import { Keypair, Message, MessageV0, SystemProgram, TransactionMessage } from '@solana/web3.js';
import bs58 from 'bs58';

import { createXFinalizedTransactionMemo } from '../server/x-finalized-transaction-memo.mjs';

const finalized = {commitment: 'finalized', maxSupportedTransactionVersion: 1};
const signature = n => bs58.encode(new Uint8Array(64).fill(n));
const key = n => Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;

function receipt(id, {version = 'legacy', slot = 600} = {}) {
  const input = new TransactionMessage({
    payerKey: key(1),
    recentBlockhash: String(key(3)),
    instructions: [SystemProgram.transfer({fromPubkey: key(1), toPubkey: key(2), lamports: 1})],
  });
  const message = version === 'legacy' ? input.compileToLegacyMessage() : input.compileToV0Message();
  return {
    slot,
    blockTime: 120,
    version,
    transaction: {message, signatures: [id]},
    meta: {err: null, fee: 5000, preBalances: [5001, 0, 0], postBalances: [0, 1, 0], logMessages: ['success']},
  };
}

test('matching finalized reads coalesce while consumer and provider payload mutations stay isolated', async () => {
  const id = signature(1);
  const provider = receipt(id);
  const originalMessage = Buffer.from(provider.transaction.message.serialize());
  const originalPayer = String(provider.transaction.message.accountKeys[0]);
  const pending = Promise.withResolvers();
  let reads = 0;
  const memo = createXFinalizedTransactionMemo({
    getTransaction() { reads++; return pending.promise; },
  });

  const first = memo.getTransaction(id, finalized);
  const second = memo.getTransaction(id, {...finalized});
  pending.resolve(provider);
  const [left, right] = await Promise.all([first, second]);
  left.meta.preBalances[0] = 0;
  left.meta.logMessages.push('changed');
  left.transaction.signatures[0] = signature(2);
  left.transaction.message.header.numRequiredSignatures = 0;
  left.transaction.message.instructions[0].accounts.reverse();
  left.transaction.message.accountKeys[0] = key(4);
  provider.meta.postBalances[1] = 0;
  provider.transaction.message.recentBlockhash = String(key(5));
  const later = await memo.getTransaction(id, finalized);

  assert.equal(reads, 1);
  for (const result of [right, later]) {
    assert(result.transaction.message instanceof Message);
    assert.deepEqual(Buffer.from(result.transaction.message.serialize()), originalMessage);
    assert.equal(String(result.transaction.message.accountKeys[0]), originalPayer);
    assert.deepEqual(result.transaction.signatures, [id]);
    assert.deepEqual(result.meta.preBalances, [5001, 0, 0]);
    assert.deepEqual(result.meta.postBalances, [0, 1, 0]);
    assert.deepEqual(result.meta.logMessages, ['success']);
  }
});

test('version zero snapshots preserve SDK methods, public keys, and independent instruction bytes', async () => {
  const id = signature(3);
  const provider = receipt(id, {version: 0});
  provider.meta.loadedAddresses = {readonly: [key(7)], writable: [key(8)]};
  const originalMessage = Buffer.from(provider.transaction.message.serialize());
  let reads = 0;
  const memo = createXFinalizedTransactionMemo({getTransaction: async () => { reads++; return provider; }});
  const first = await memo.getTransaction(id, finalized);
  first.transaction.message.compiledInstructions[0].data.fill(0);
  first.transaction.message.staticAccountKeys[0] = key(9);
  first.meta.loadedAddresses.writable[0] = key(10);

  const next = await memo.getTransaction(id, finalized);
  assert.equal(reads, 1);
  assert(next.transaction.message instanceof MessageV0);
  assert.equal(next.version, 0);
  assert.deepEqual(Buffer.from(next.transaction.message.serialize()), originalMessage);
  assert.equal(next.transaction.message.getAccountKeys().get(0).toBase58(), String(key(1)));
  assert.equal(next.meta.loadedAddresses.writable[0].toBase58(), String(key(8)));
});

test('the full explicit finalized configuration and signature determine reuse', async () => {
  const seen = [];
  const memo = createXFinalizedTransactionMemo({
    async getTransaction(...args) {
      seen.push(args);
      return receipt(args[0], {slot: 599 + seen.length});
    },
  });
  const id = signature(4);
  const lookup = async (...args) => (await memo.getTransaction(...args)).slot;
  assert.equal(await lookup(id, finalized), 600);
  assert.equal(await lookup(id, {maxSupportedTransactionVersion: 1, commitment: 'finalized'}), 600);
  assert.equal(await lookup(id, {...finalized, maxSupportedTransactionVersion: 0}), 601);
  assert.equal(await lookup(id, {...finalized, extra: {limit: 0}}), 602);
  assert.equal(await lookup(id, {...finalized, extra: {limit: 1}}), 603);
  assert.equal(await lookup(id, {...finalized, extra: {limit: 0}}), 602);
  assert.equal(await lookup(id, {...finalized, extra: undefined}), 604);
  assert.equal(await lookup(id, 'finalized'), 605);
  assert.equal(await lookup(id, 'finalized'), 605);
  assert.equal(await lookup(signature(5), finalized), 606);
  assert.equal(await lookup(id), 607);
  assert.equal(await lookup(id), 608);
  assert.equal(await lookup(id, {commitment: 'confirmed'}), 609);
  assert.equal(await lookup(id, {commitment: 'confirmed'}), 610);
  const extended = Object.create({commitment: 'finalized'});
  assert.equal(await lookup(id, extended), 611);
  assert.equal(await lookup(id, extended), 612);
  assert.equal(seen[0][1], finalized);
  assert.equal(seen[7].length, 1);
  assert.equal(seen[12][1], extended);
});

test('null, failed, mismatched, malformed, and unsupported receipts retry with the original RPC behavior', async () => {
  const id = signature(6);
  const good = receipt(id);
  const failed = {...good, meta: {...good.meta, err: {InstructionError: [0, {Custom: 1}]}}};
  const malformed = {...good, transaction: {...good.transaction, message: {serialize: () => new Uint8Array()}}};
  const unsupported = {...good, extra: new Map()};
  const getUnsupported = {...good, get extra() { throw Error('unsupported accessor'); }};
  for (const invalid of [
    null, undefined, failed, receipt(signature(7)), {...good, slot: -1},
    {...good, meta: {err: null}}, {...good, meta: {...good.meta, preBalances: [5001, , 0]}},
    {...good, meta: {...good.meta, postBalances: [0, -1, 0]}}, malformed, unsupported, getUnsupported,
  ]) {
    let reads = 0;
    const memo = createXFinalizedTransactionMemo({getTransaction: async () => ++reads === 1 ? invalid : good});
    assert.equal(await memo.getTransaction(id, finalized), invalid);
    assert.equal((await memo.getTransaction(id, finalized)).slot, 600);
    assert.equal((await memo.getTransaction(id, finalized)).slot, 600);
    assert.equal(reads, 2);
  }
});

test('unrecognized SDK-instance overrides are forwarded without invoking them', async () => {
  const id = signature(15);
  const provider = {...receipt(id), extra: key(11)};
  let conversionCalls = 0;
  provider.extra.toBytes = () => {
    conversionCalls++;
    return new Uint8Array(32);
  };
  const memo = createXFinalizedTransactionMemo({getTransaction: async () => provider});
  assert.equal(await memo.getTransaction(id, finalized), provider);
  assert.equal(conversionCalls, 0);
});

test('pooled and standalone byte fields stay independent of consumer buffer writes', async () => {
  const id = signature(16);
  const provider = {...receipt(id), bytes: Buffer.from([1, 2, 3])};
  const memo = createXFinalizedTransactionMemo({getTransaction: async () => provider});
  const first = await memo.getTransaction(id, finalized);
  new Uint8Array(first.bytes.buffer).fill(0);
  const second = await memo.getTransaction(id, finalized);
  assert(Buffer.isBuffer(second.bytes));
  assert.deepEqual([...second.bytes], [1, 2, 3]);
  assert.deepEqual([...provider.bytes], [1, 2, 3]);
});

test('synchronous and asynchronous RPC rejections are evicted and surfaced unchanged', async () => {
  const id = signature(8);
  const error = Error('offline RPC error');
  for (const fail of [() => {throw error;}, () => Promise.reject(error)]) {
    let reads = 0;
    const memo = createXFinalizedTransactionMemo({
      getTransaction() { return ++reads === 1 ? fail() : Promise.resolve(receipt(id)); },
    });
    await assert.rejects(memo.getTransaction(id, finalized), actual => actual === error);
    assert.equal((await memo.getTransaction(id, finalized)).slot, 600);
    assert.equal((await memo.getTransaction(id, finalized)).slot, 600);
    assert.equal(reads, 2);
  }
});

test('concurrent rejected reads share the original rejection and allow a fresh retry', async () => {
  const id = signature(17);
  const error = Error('offline RPC unavailable');
  const pending = Promise.withResolvers();
  let reads = 0;
  const memo = createXFinalizedTransactionMemo({
    getTransaction() { return ++reads === 1 ? pending.promise : Promise.resolve(receipt(id)); },
  });
  const first = memo.getTransaction(id, finalized);
  const second = memo.getTransaction(id, finalized);
  const check = Promise.all([
    assert.rejects(first, actual => actual === error),
    assert.rejects(second, actual => actual === error),
  ]);
  pending.reject(error);
  await check;
  assert.equal(reads, 1);
  assert.equal((await memo.getTransaction(id, finalized)).slot, 600);
  assert.equal(reads, 2);
});

test('a concurrent unsupported response triggers a separate fetch for the waiting consumer', async () => {
  const id = signature(9);
  const pending = Promise.withResolvers();
  const raw = {...receipt(id), extra: new Map()};
  let reads = 0;
  const memo = createXFinalizedTransactionMemo({
    getTransaction() { return ++reads === 1 ? pending.promise : Promise.resolve(receipt(id, {slot: 601})); },
  });
  const first = memo.getTransaction(id, finalized);
  const second = memo.getTransaction(id, finalized);
  pending.resolve(raw);
  assert.equal(await first, raw);
  assert.equal((await second).slot, 601);
  assert.equal(reads, 2);
});

test('the bounded memo evicts completed entries and preserves matching in-flight reads at capacity', async () => {
  const ids = [10, 11, 12].map(signature);
  const pending = Promise.withResolvers();
  const reads = [];
  const memo = createXFinalizedTransactionMemo({
    async getTransaction(id) {
      reads.push(id);
      if (reads.length === 1) await pending.promise;
      return receipt(id);
    },
  }, {maxEntries: 1});

  const first = memo.getTransaction(ids[0], finalized);
  await memo.getTransaction(ids[1], finalized);
  const joined = memo.getTransaction(ids[0], finalized);
  pending.resolve();
  await Promise.all([first, joined]);
  await memo.getTransaction(ids[0], finalized);
  await memo.getTransaction(ids[2], finalized);
  await memo.getTransaction(ids[0], finalized);

  assert.deepEqual(reads, [ids[0], ids[1], ids[2], ids[0]]);
});

test('each facade owns its own transaction payloads even for the same connection and signature', async () => {
  const id = signature(13);
  let reads = 0;
  const first = {getTransaction: async () => receipt(id, {slot: 600 + reads++})};
  const second = {getTransaction: async () => receipt(id, {slot: 800})};
  const one = createXFinalizedTransactionMemo(first);
  const anotherOperation = createXFinalizedTransactionMemo(first);
  const anotherConnection = createXFinalizedTransactionMemo(second);
  assert.equal((await one.getTransaction(id, finalized)).slot, 600);
  assert.equal((await anotherOperation.getTransaction(id, finalized)).slot, 601);
  assert.equal((await anotherConnection.getTransaction(id, finalized)).slot, 800);
  assert.equal((await one.getTransaction(id, finalized)).slot, 600);
});

test('other RPC calls run against the original receiver and read fresh data', async () => {
  const id = signature(14);
  class Connection {
    #slot = 600;
    get slot() { return this.#slot; }
    async getTransaction() { return receipt(id, {slot: this.#slot}); }
    async getSignatureStatuses() { return {context: {slot: this.#slot++}, value: []}; }
    async getAccountInfo() { return {lamports: this.#slot++}; }
    async inspectTransaction() { return this.getTransaction(id, finalized); }
  }
  const connection = Object.freeze(new Connection());
  const memo = createXFinalizedTransactionMemo(connection);
  assert.equal((await memo.getTransaction(id, finalized)).slot, 600);
  const getStatuses = memo.getSignatureStatuses;
  assert.equal((await getStatuses([id])).context.slot, 600);
  assert.equal((await getStatuses([id])).context.slot, 601);
  const getAccount = memo.getAccountInfo;
  assert.equal((await getAccount(key(1))).lamports, 602);
  assert.equal((await getAccount(key(1))).lamports, 603);
  assert.equal(memo.slot, 604);
  assert.equal((await memo.inspectTransaction()).slot, 604);
  assert.equal((await memo.getTransaction(id, finalized)).slot, 600);
});
