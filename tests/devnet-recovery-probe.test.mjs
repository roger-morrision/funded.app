import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, link, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = args => spawnSync(process.execPath, ['scripts/devnet-e2e/recovery-probe.mjs', ...args], { encoding: 'utf8', timeout: 5000 });

test('probe rejects journal/output collisions with input credentials before RPC access', () => {
  for (const key of ['--rpc-file', '--funder-file']) {
    const result = run(['--live', '--journal', 'tmp/probe-journal.json', '--output', 'tmp/credential-file', key, 'tmp/credential-file',
      ...(key === '--funder-file' ? ['--funder-wallet', 'expected-wallet'] : [])]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /must be separate/);
  }
});

test('probe requires explicit live mode and a paired expected QA funder identity', () => {
  const missingLive = run(['--journal', 'tmp/journal', '--output', 'tmp/report']);
  assert.equal(missingLive.status, 1); assert.match(missingLive.stderr, /Requires --live/);
  const missingIdentity = run(['--live', '--journal', 'tmp/journal', '--output', 'tmp/report', '--funder-file', 'tmp/key']);
  assert.equal(missingIdentity.status, 1); assert.match(missingIdentity.stderr, /requires its expected public wallet/);
});

test('broadcast worker cannot be invoked without its parent IPC channel', () => {
  const result = run(['--live', '--broadcast', '--journal', 'tmp/journal', '--output', 'tmp/report']);
  assert.equal(result.status, 1); assert.match(result.stderr, /requires its parent process/);
});

test('existing hardlink aliases cannot overwrite input credentials or the signed journal', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'probe-paths-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, 'key'), alias = join(dir, 'output');
  await writeFile(input, 'original-credential'); await link(input, alias);
  const result = run(['--live', '--journal', join(dir, 'journal'), '--output', alias,
    '--funder-file', input, '--funder-wallet', 'expected-wallet']);
  assert.equal(result.status, 1); assert.match(result.stderr, /must be separate/);
  assert.equal(await readFile(input, 'utf8'), 'original-credential');
});

test('Windows case aliases cannot replace credentials or the signed journal', { skip: process.platform !== 'win32' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'probe-case-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, 'key'); await writeFile(input, 'original');
  for (const args of [
    ['--journal', join(dir, 'journal'), '--output', join(dir, 'KEY'), '--funder-file', input, '--funder-wallet', 'expected-wallet'],
    ['--journal', join(dir, 'attempt.json'), '--output', join(dir, 'ATTEMPT.JSON')],
  ]) {
    const result = run(['--live', ...args]);
    assert.equal(result.status, 1); assert.match(result.stderr, /must be separate/);
  }
  assert.equal(await readFile(input, 'utf8'), 'original');
});
