import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MessageV1, VersionedTransaction } from '@solana/web3.js';

// Devnet already finalizes version 1 transactions on Pump pools. A reader that asks for
// version 0 only fails on them, and the daily bonus index then blocks the whole day.
const files = async dir => (await Promise.all((await readdir(dir, { withFileTypes:true })).map(entry =>
  entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith('.mjs') ? [join(dir, entry.name)] : []))).flat();

test('server transaction reads accept version 1 transactions', async () => {
  const offenders = [];
  for (const file of await files('server')) {
    const source = await readFile(file, 'utf8');
    if (/maxSupportedTransactionVersion\s*:\s*0\b/.test(source)) offenders.push(file);
  }
  assert.deepEqual(offenders, []);
});

test('installed web3.js reads version 1 messages like version 0 for account keys', () => {
  assert.equal(typeof MessageV1, 'function');
  assert.equal(typeof VersionedTransaction.deserialize, 'function');
  const message = new MessageV1({ header:{ numRequiredSignatures:1, numReadonlySignedAccounts:0, numReadonlyUnsignedAccounts:1 },
    staticAccountKeys:[], recentBlockhash:'11111111111111111111111111111111', compiledInstructions:[] });
  assert.equal(message.version, 1);
  assert.deepEqual(message.addressTableLookups, []);
  assert.equal(message.getAccountKeys({ accountKeysFromLookups:{ writable:[], readonly:[] } }).length, 0);
});
