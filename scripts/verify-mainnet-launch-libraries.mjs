// Actual local PG transaction tests with no external network or production DB.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, rmSync, existsSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, join, sep} from 'node:path';
import {randomUUID} from 'node:crypto';

const root = resolve('.'), scratch = mkdtempSync(join(tmpdir(), 'funded-launch-libraries-'));
const run = (args, options = {}) => execFileSync('docker', args, {encoding: 'utf8', windowsHide: true, timeout: 30000, ...options});
const name = 'funded-transport-' + randomUUID();
const image = process.env.FUNDED_LAUNCH_TEST_NODE_IMAGE || (process.platform === 'win32'
  ? 'funded-node24-dev@sha256:21ccf451ac269f14859897ec49ebadca097683852dbf6944ba4f9d34f9730457'
  : 'node:24-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6');
const postgresImage = 'postgres@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73';
const deps = 'funded-reward-scale-deps-20261209';
const dependencyMount = process.platform === 'win32'
  ? 'type=volume,source=' + deps + ',target=/app/node_modules,readonly'
  : 'type=bind,source=' + realpathSync(join(root, 'node_modules')) + ',target=/app/node_modules,readonly';
const files = process.argv.slice(2);
if (!files.length) files.push('tests/native-linux/mainnet-launch-transport.test.mjs');
for (const file of files) assert(/^tests\/native-linux\/[a-z0-9-]+\.test\.mjs$/.test(file) && existsSync(resolve(file)), 'Explicit maintained native test file required.');
let database, socketCreated = false;
try {
  for (const selected of [image, postgresImage]) {
    assert(/@sha256:[a-f0-9]{64}$/.test(selected), 'An immutable test image is required.');
    try {run(['image', 'inspect', selected]);} catch {run(['pull', selected], {timeout: 120000});}
  }
  if (process.platform === 'win32') run(['volume', 'inspect', deps]);
  const names = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {encoding: 'utf8', windowsHide: true}).split('\0').filter(Boolean);
  for (const file of names) assert(!/[\r\n]/.test(file) && !file.startsWith('-') && !file.split('/').includes('..'));
  const list = join(scratch, 'files.txt'), archive = join(scratch, 'source.tar');
  writeFileSync(list, names.join('\n') + '\n');
  execFileSync('tar', ['-cf', archive, '-T', list], {cwd: root, windowsHide: true, timeout: 60000});
  run(['volume', 'create', '--label', 'funded.qa=mainnet-launch-libraries', name]); socketCreated = true;
  database = run(['run', '-d', '--network', 'none', '--name', name + '-pg', '--label', 'funded.qa=mainnet-launch-libraries', '--tmpfs', '/var/lib/postgresql/data', '--mount', 'type=volume,source=' + name + ',target=/var/run/postgresql', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_DB=funded_launch_test', postgresImage]).trim();
  assert(/^[a-f0-9]{64}$/.test(database));
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {run(['exec', database, 'pg_isready', '-U', 'postgres', '-d', 'funded_launch_test']); ready = true; break;}
    catch {await new Promise(resolve => setTimeout(resolve, 250));}
  }
  assert(ready, 'Disposable PostgreSQL did not become ready.');
  run(['run', '--rm', '--network', 'none', '--read-only', '--name', name + '-node', '--label', 'funded.qa=mainnet-launch-libraries', '--tmpfs', '/work:rw,nosuid,nodev,size=512m', '--tmpfs', '/tmp:rw,nosuid,nodev,size=256m', '--mount', 'type=bind,source=' + archive + ',target=/source.tar,readonly', '--mount', dependencyMount, '--mount', 'type=bind,source=' + join(root, 'vendor') + ',target=/app/vendor,readonly', '--mount', 'type=volume,source=' + name + ',target=/tmp/pgsocket', '-e', 'MAINNET_LAUNCH_TEST_DB_GO=disposable-network-none-unix', '--entrypoint', 'sh', image, '-c', 'tar -xf /source.tar -C /work && ln -s /app/node_modules /work/node_modules && cd /work && exec node --test --test-concurrency=1 "$@"', 'native-launch-tests', ...files], {stdio: 'inherit', timeout: 180000});
} finally {
  // A killed Docker client can leave its test container alive; remove only our
  // UUID-named, QA-labelled container, never any production service.
  try {
    const label = run(['inspect', '--format', '{{index .Config.Labels "funded.qa"}}', name + '-node'], {stdio: ['ignore', 'pipe', 'ignore']}).trim();
    if (label === 'mainnet-launch-libraries') run(['rm', '-f', name + '-node']);
  } catch {}
  if (database && /^[a-f0-9]{64}$/.test(database)) run(['rm', '-f', database]);
  if (socketCreated) run(['volume', 'rm', name]);
  const temporaryRoot = resolve(tmpdir()) + sep;
  assert(resolve(scratch).startsWith(temporaryRoot) && scratch.includes('funded-launch-libraries-'));
  rmSync(scratch, {recursive: true});
}
