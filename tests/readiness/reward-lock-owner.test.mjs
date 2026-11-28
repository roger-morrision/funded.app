import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAutomaticRewardStore } from '../../server/automatic-reward-store.mjs';

const storeUrl = new URL('../../server/automatic-reward-store.mjs', import.meta.url).href;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'reward-lock-owner-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, path: join(dir, 'ledger.json') };
}

test('a held ledger lock records its owner pid and host while the transaction runs', async t => {
  const f = await fixture(t);
  const store = createAutomaticRewardStore(f.path);
  await store.transaction(async () => {
    const owner = await readFile(`${f.path}.lock`, 'utf8');
    assert.match(owner, new RegExp(`^pid=${process.pid} host=`));
  });
  assert.equal(existsSync(`${f.path}.lock`), false, 'completed transaction releases its lock');
});

test('a process that exits mid-transaction does not leave its ledger lock behind', async t => {
  const f = await fixture(t);
  const code = [
    `const { createAutomaticRewardStore } = await import(${JSON.stringify(storeUrl)});`,
    `const store = createAutomaticRewardStore(${JSON.stringify(f.path)});`,
    `await store.transaction(() => { process.exit(0); });`,
  ].join('\n');
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(existsSync(`${f.path}.lock`), false, 'exit cleanup removes the lock this process held');
});
